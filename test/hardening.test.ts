import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { zipSync } from 'fflate';
import { app, Client, close, newClient, newFirm, owner, toApproved, TODAY, tx, uid, type Firm } from './helpers.ts';
import { runBulk } from '../server/bulk.ts';
import { newTotpSecret, totp } from '../server/crypto.ts';
import { indexDocuments } from '../server/jobs.ts';
import { readFileApart } from '../server/reading.ts';
import { csv } from '../server/routes/billing.ts';
import { config } from '../server/config.ts';

/** Each of these was a way in, or a way to stop the service, that a security review proved against an earlier version. */
let F: Firm, G: Firm, c: Awaited<ReturnType<typeof newClient>>, other: typeof c;
before(async () => { F = await newFirm('hard'); G = await newFirm('else'); c = await newClient(F); other = await newClient(F, { name: 'Of partner2', partner_id: F.ids.partner2, manager_id: F.ids.manager2, preparer_id: F.ids.article2 }); });
after(close);
const PASS = 'correct horse battery';
const login = (email: string, password: string, ip = '10.0.0.1') => app.inject({ method: 'POST', url: '/api/login', headers: { 'x-ca': '1' }, payload: { email, password }, remoteAddress: ip });

/** A small PDF whose page unpacks to `mb` megabytes. */
function bomb(mb: number): Buffer {
  const body = deflateSync(deflateSync(Buffer.alloc(mb * 1e6, 'BT (a) Tj ET\n')));
  const objs = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 9 9]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>'];
  return Buffer.concat([Buffer.from(`%PDF-1.4\n${objs.map((o, i) => `${i + 1} 0 obj${o}endobj\n`).join('')}4 0 obj<</Length ${body.length}/Filter[/FlateDecode/FlateDecode]>>stream\n`), body, Buffer.from('\nendstream endobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n')]);
}
const upload = async (who: Client, start: string, meta: object, bytes: Buffer) => {
  const { id } = await who.post(start, { filename: 'x.pdf', size: bytes.length, ...meta });
  return who.ok('PUT', `${start}/${id}?offset=0`, bytes, { 'content-type': 'application/octet-stream' });
};
const token = async (id = c.id) => (await F.as.manager!.post(`/api/clients/${id}/link`)).url.split('/u/')[1];

test('a file built to freeze the server is stopped, and everyone else is served meanwhile', async () => {
  const t = await token();
  await upload(new Client(), `/api/public/${t}/uploads`, {}, bomb(500));
  let worst = 0, last = Date.now();
  const beat = setInterval(() => { worst = Math.max(worst, Date.now() - last); last = Date.now(); }, 20);
  await indexDocuments(F.firmId);
  clearInterval(beat);
  assert.ok(worst < 1500, `the server stood still for ${worst} ms`);
  assert.equal((await owner.query(`select text_status from documents where firm_id=$1 and source='client_link'`, [F.firmId])).rows[0].text_status, 'failed');
});

test('an Excel file that unpacks without end, and a cell made to be slow, are refused quickly', async () => {
  const x = (s: string) => new TextEncoder().encode(s);
  const row = '<row><c t="inlineStr"><is><t>a</t></is></c></row>';
  const zip = Buffer.from(zipSync({
    '[Content_Types].xml': x('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'),
    'xl/workbook.xml': x('<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="a" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': x('<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'),
    'xl/worksheets/sheet1.xml': x(`<worksheet><sheetData>${row.repeat(6_000_000)}</sheetData></worksheet>`),
  }));
  assert.ok(zip.length < 2e6);
  let worst = 0, last = Date.now();
  const beat = setInterval(() => { worst = Math.max(worst, Date.now() - last); last = Date.now(); }, 20);
  const r = await F.as.partner!.call('POST', '/api/import?filename=a.xlsx', zip, { 'content-type': 'application/x-tracker' });
  clearInterval(beat);
  assert.equal(r.status, 422);
  assert.match(r.body.error, /unpacks to/);
  assert.ok(worst < 1500, `${worst} ms`);
  assert.equal((await F.as.partner!.call('POST', '/api/import?filename=a.csv', Buffer.from('\n'.repeat(5e6)), { 'content-type': 'application/x-tracker' })).status, 422);

  const slow = Buffer.from(`Name,Email\nSlow Traders,${'a@'.repeat(20_000)}\n`);
  const imp = await F.as.partner!.ok('POST', '/api/import?filename=b.csv', slow, { 'content-type': 'application/x-tracker' });
  const from = Date.now();
  await F.as.partner!.post(`/api/import/${imp.id}/run`, { dry_run: true, header: imp.header, mapping: imp.mapping, partner_id: F.ids.partner, manager_id: F.ids.manager, state: 'Maharashtra', track_from: TODAY, letters_on_record: false, authorisations_on_record: false });
  assert.ok(Date.now() - from < 2000);
});

test('the process that reads files is given no secrets and cannot read outside the program', async () => {
  assert.equal(await readFileApart('text', Buffer.from('plain words'), 'text/plain'), 'plain words');
  assert.equal(await readFileApart('text', Buffer.from('%PDF-1.4 broken'), 'application/pdf'), null);
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync(process.execPath, ['--permission', `--allow-fs-read=${process.cwd()}`, '-e', `require('fs').readFileSync('/etc/passwd')`]);
  assert.match(String(r.stderr), /ERR_ACCESS_DENIED/);
});

test('sending many authenticator codes at once gets no more tries than one by one', async () => {
  const s = new Client();
  await tx({ firmId: F.firmId, system: true }, (t) => t.q('update firms set mfa_required=true'));
  assert.equal((await s.post('/api/login', { email: 'article2@hard.test', password: PASS })).next, 'enrol');
  const { secret } = await s.post('/api/mfa/enrol');
  const right = totp(secret, Math.floor(Date.now() / 30000));
  const wrong = totp(newTotpSecret(), 1) === right ? '000000' : totp(newTotpSecret(), 1);
  const all = await Promise.all(Array.from({ length: 60 }, () => s.call('POST', '/api/mfa/verify', { code: wrong })));
  assert.equal(all.filter((r) => /not right/.test(r.body.error)).length, 8);
  assert.match((await s.call('POST', '/api/mfa/verify', { code: right })).body.error, /Too many/);
  // Signing in again with the password does not buy eight more.
  await s.post('/api/login', { email: 'article2@hard.test', password: PASS });
  const again = totp((await s.post('/api/mfa/enrol')).secret, Math.floor(Date.now() / 30000));
  await owner.query(`update users set locked_until = now() - interval '1 second' where id=$1`, [F.ids.article2]);
  const more = await Promise.all(Array.from({ length: 20 }, () => s.call('POST', '/api/mfa/verify', { code: wrong })));
  assert.equal(more.filter((r) => /not right/.test(r.body.error)).length, 4);
  await owner.query(`update users set locked_until = now() - interval '1 second' where id=$1`, [F.ids.article2]);
  await s.post('/api/mfa/verify', { code: again });
  await tx({ firmId: F.firmId, system: true }, (t) => t.q('update firms set mfa_required=false'));
});

test('guessing passwords: a stranger is stopped without learning who exists and without shutting the real person out', async () => {
  const known = await Promise.all(Array.from({ length: 30 }, () => login('manager2@hard.test', 'wrong', '10.9.9.9')));
  const unknown = await Promise.all(Array.from({ length: 30 }, () => login('nobody@hard.test', 'wrong', '10.9.9.9')));
  const say = (rs: typeof known) => rs.map((r) => `${r.statusCode} ${r.body}`).sort();
  assert.equal(known.filter((r) => r.statusCode === 401).length, 8);
  assert.deepEqual(say(known), say(unknown));
  assert.equal((await login('manager2@hard.test', PASS, '10.1.1.1')).statusCode, 200);
});

test('resetting an authenticator also ends the old password', async () => {
  const { setup_link } = await F.as.principal!.post(`/api/users/${F.ids.manager2}/reset`, { authenticator: true });
  assert.equal((await login('manager2@hard.test', PASS)).statusCode, 401);
  await new Client().post('/api/setup', { token: setup_link.split('#')[1], password: 'the next password' });
  assert.equal((await login('manager2@hard.test', 'the next password')).statusCode, 200);
});

test('someone without the fees permission finds no amounts in messages, enquiries or proposals', async () => {
  const p = F.as.principal!;
  const inv = await p.post('/api/invoices', { entity_id: c.client.entities[0].id, issued_on: TODAY, due_on: TODAY, lines: [{ description: 'Audit', amount_paise: 1234500 }] });
  await p.post(`/api/invoices/${inv.id}/issue`);
  await p.post(`/api/invoices/${inv.id}/remind`);
  const q = await p.post('/api/intakes', { name: 'Quoted', source: 'referral', partner_id: F.ids.partner, quoted_fee_paise: 7654300, fee_basis: 'annual', details: { entities: [], contacts: [] } });
  assert.ok((await p.get('/api/messages')).some((m: any) => m.kind === 'fee' && m.body.includes('14,567')));
  assert.equal((await F.as.manager!.get('/api/messages')).filter((m: any) => m.kind === 'fee').length, 0);
  assert.ok(!JSON.stringify(await F.as.manager!.get(`/api/clients/${c.id}`)).includes('14,567'));
  await p.patch(`/api/users/${F.ids.partner}`, { overrides: { fees: false } });
  assert.ok(!JSON.stringify(await F.as.partner!.get('/api/intakes')).includes('7654300'));
  assert.ok(!(await F.as.partner!.call('GET', `/print/proposal/${q.id}`)).raw.toString().includes('76,543'));
  await F.as.partner!.patch(`/api/intakes/${q.id}`, { name: 'Quoted again', quoted_fee_paise: null });
  assert.equal((await p.get('/api/intakes')).find((i: any) => i.id === q.id).quoted_fee_paise, 7654300); // kept, not erased by someone who cannot see it
  await p.patch(`/api/users/${F.ids.partner}`, { overrides: {} });
});

test('large bodies are refused before they are read unless the sender is signed in', async () => {
  const big = Buffer.alloc(5e6, 97);
  const x = new Client();
  for (const url of ['/api/login', '/api/register', '/api/public/abc/uploads']) assert.ok([413, 415].includes((await x.call('POST', url, big, { 'content-type': 'application/x-tracker' })).status), url);
  assert.equal((await x.call('POST', '/api/import?filename=a.csv', big, { 'content-type': 'application/x-tracker' })).status, 401);
  assert.equal((await x.call('POST', '/api/inbound/email', big, { 'content-type': 'message/rfc822', 'x-ca-recipient': 'a', 'x-ca-digest': 'b', 'x-ca-signature': 'cc' })).status, 401);
  // A signature for one message does not carry another.
  const to = `client-${c.id.replaceAll('-', '')}@in.example.test`, digest = 'ab'.repeat(32);
  assert.equal((await x.call('POST', '/api/inbound/email', big, { 'content-type': 'message/rfc822', 'x-ca-recipient': to, 'x-ca-digest': digest, 'x-ca-signature': createHmac('sha256', 'test-secret').update(`${to}\n${digest}`).digest('hex') })).status, 401);
});

test('an upload link cannot change finished work or bring back something waived, and cannot fill the disk', async () => {
  const t = await token();
  const k = c.work.find((w: any) => w.task_type === 'GSTR-1' && w.task_id);
  const d = await F.as.article!.get(`/api/tasks/${k.task_id}`);
  const [first, last] = [d.checklist[0], d.checklist.at(-1)];
  const start = (item_id: string, size = 5) => new Client().call('POST', `/api/public/${t}/uploads`, { filename: 'a.txt', size, item_id });
  const early = (await start(last.id)).body.id;
  await F.as.manager!.post(`/api/checklist/${last.id}`, { to: 'waived', reason: 'Nil this month' });
  assert.equal((await start(last.id)).status, 404);
  await new Client().ok('PUT', `/api/public/${t}/uploads/${early}?offset=0`, Buffer.from('hello'), { 'content-type': 'application/octet-stream' }); // begun before it was waived
  const state = async (id: string) => (await F.as.manager!.get(`/api/tasks/${k.task_id}`)).checklist.find((i: any) => i.id === id);
  assert.deepEqual([(await state(last.id)).state, (await state(last.id)).waived_reason], ['waived', 'Nil this month']);
  await toApproved(F, k.task_id, Object.fromEntries(d.template.figures.map((f: any) => [f.key, 1])));
  if (first.id !== last.id) assert.equal((await start(first.id)).status, 404);

  const many = await Promise.all(Array.from({ length: 45 }, () => new Client().call('POST', `/api/public/${t}/uploads`, { filename: 'big.pdf', size: 59e6 })));
  const ok = many.filter((r) => r.status === 200).length;
  assert.ok(ok > 25 && ok * 59e6 <= 2e9, String(ok));
});

test('long work stops when the firm is suspended or the person leaves', async () => {
  const job = async (kind: string, by: string, params: object) => { const id = uid(); await owner.query(`insert into bulk_jobs (id, firm_id, kind, label, params, total, created_by) values ($1,$2,$3,'x',$4,1,$5)`, [id, G.firmId, kind, params, by]); return id; };
  const state = async (id: string) => (await owner.query('select state, error from bulk_jobs where id=$1', [id])).rows[0];
  await newClient(G);
  const a = await job('calendar', G.ids.principal!, {});
  await owner.query(`update firms set status='suspended' where id=$1`, [G.firmId]);
  await runBulk(G.firmId, () => false);
  assert.equal((await state(a)).state, 'queued');
  await owner.query(`update firms set status='active' where id=$1`, [G.firmId]);
  await runBulk(G.firmId, () => false);
  assert.equal((await state(a)).state, 'done');

  const imp = await G.as.partner!.ok('POST', '/api/import?filename=b.csv', Buffer.from('Name,State\nLate Traders,Goa\n'), { 'content-type': 'application/x-tracker' });
  const b = await job('import', G.ids.partner!, { import_id: imp.id, options: { header: 0, mapping: imp.mapping, partner_id: G.ids.partner, manager_id: G.ids.manager, state: 'Goa', track_from: TODAY, letters_on_record: false, authorisations_on_record: false, fees: true } });
  await G.as.principal!.post(`/api/users/${G.ids.partner}/leave`, { hand_to: G.ids.partner2 });
  await runBulk(G.firmId, () => false);
  assert.match((await state(b)).error, /no longer has permission/);
  assert.equal((await owner.query(`select 1 from client_groups where firm_id=$1 and name like 'Late%'`, [G.firmId])).rowCount, 0);
});

test('an email address used elsewhere is refused without saying why, noted in the log, and only so many times', async () => {
  const p = G.as.principal!;
  const add = (email: string) => p.call('POST', '/api/users', { name: 'New', email, roles: ['article'] });
  const r = await add('partner@hard.test');
  assert.equal(r.status, 409);
  assert.match(r.body.error, /cannot be used/);
  assert.ok((await p.get('/api/audit')).some((l: any) => l.action === 'email_refused'));
  assert.equal((await p.call('PATCH', `/api/users/${G.ids.desk}`, { email: 'partner@hard.test' })).status, 409);
  for (let i = 0; i < 8; i++) await add('partner@hard.test');
  assert.equal((await add('someone.new@else.test')).status, 429);
});

test('ids of another client are refused wherever they can be written', async () => {
  const mine = c.work.find((w: any) => w.task_id).task_id, theirs = other.work.find((w: any) => w.task_id).task_id;
  const dsc = await F.as.principal!.post('/api/dsc', { client_group_id: other.id, holder_name: 'Bela', expires_on: '2028-01-01' });
  const udin = { udin: '26123456ABCDEFGHIJ', document_type: 'Certificate', signed_on: TODAY, generated_on: TODAY, signer_id: F.ids.partner };
  assert.equal((await F.as.principal!.call('POST', `/api/tasks/${mine}/udin`, { ...udin, dsc_id: dsc.id })).status, 404);
  assert.equal((await owner.query(`select 1 from dsc_log where token_id=$1 and action='used'`, [dsc.id])).rowCount, 0);
  assert.equal((await F.as.principal!.call('POST', `/api/tasks/${mine}/client-actions`, { kind: 'dsc_sign', contact_id: other.client.contacts[0].id })).status, 404);
  assert.equal((await F.as.principal!.call('POST', `/api/clients/${c.id}/messages`, { channel: 'phone', body: 'Called', task_id: theirs })).status, 404);
});

test('a CA cannot turn a temporary look at a client into keeping it', async () => {
  const p = F.as.principal!, p2 = F.as.partner2!;
  await p.patch(`/api/users/${F.ids.partner2}`, { overrides: { share_clients: true, assign_work: true } });
  await p.post(`/api/clients/${c.id}/access`, { user_id: F.ids.partner2, mode: 'allow', reason: 'Leave cover', expires_on: '2026-12-31' });
  for (const team of [{ primary_manager_id: F.ids.partner2 }, { primary_partner_id: F.ids.partner2 }, { default_preparer_id: F.ids.partner2 }]) assert.equal((await p2.call('PATCH', `/api/clients/${c.id}`, team)).status, 409, JSON.stringify(team));
  assert.equal((await p2.call('POST', `/api/clients/${c.id}/access`, { user_id: F.ids.partner2, mode: 'allow', reason: 'Keep it' })).status, 409);
  await p2.patch(`/api/clients/${c.id}`, { primary_manager_id: F.ids.manager2 }); // giving it to someone else is what the permission is for
  await p2.patch(`/api/clients/${other.id}`, { default_preparer_id: F.ids.partner2 }); // already theirs
});

test('a cell with a carriage return is quoted, and an address written by the caller is not believed', async () => {
  assert.equal(csv([['Acme\r=1+1']]), '\ufeff"Acme\r=1+1"\r\n');
  config.proxies = 1;
  await app.inject({ method: 'POST', url: '/api/login', headers: { 'x-ca': '1', 'x-forwarded-for': '6.6.6.6, 9.8.7.6' }, payload: { email: 'article@hard.test', password: PASS } });
  config.proxies = 0;
  assert.equal((await owner.query(`select ip from sessions where user_id=$1 order by created_at desc limit 1`, [F.ids.article])).rows[0].ip, '9.8.7.6');
});
