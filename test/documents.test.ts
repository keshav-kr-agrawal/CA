import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { unzipSync } from 'fflate';
import { Client, close, entity, newClient, newFirm, owner, TODAY, tx, type Firm } from './helpers.ts';
import { chase } from '../server/domain/messages.ts';
import { indexDocuments, purgeExpired, scheduledChase } from '../server/jobs.ts';

let F: Firm, c: Awaited<ReturnType<typeof newClient>>;
before(async () => { F = await newFirm('docs'); c = await newClient(F, {}, { trackFrom: '2026-12-01' }); });
after(close);

/** A one-page PDF with a real text layer. */
export function pdf(text: string, pad = 0): Buffer {
  const stream = `BT /F1 12 Tf 50 700 Td (${text}) Tj ET\n%${'x'.repeat(pad)}`;
  const objs = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>', `<</Length ${stream.length}>>stream\n${stream}\nendstream`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'];
  let s = '%PDF-1.4\n';
  const at = objs.map((o, i) => { const p = s.length; s += `${i + 1} 0 obj${o}endobj\n`; return p; });
  const x = s.length;
  return Buffer.from(`${s}xref\n0 6\n0000000000 65535 f \n${at.map((p) => `${String(p).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${x}\n%%EOF`);
}
const OCTET = { 'content-type': 'application/octet-stream' };
async function upload(who: Client, base: string, meta: object, bytes: Buffer): Promise<any> {
  const u = await who.post(base, { filename: 'bank.pdf', size: bytes.length, ...meta });
  let r: any = { received: 0 };
  while (r.received < bytes.length) r = await who.ok('PUT', `${base}/${u.id}?offset=${r.received}`, bytes.subarray(r.received, r.received + u.chunk), OCTET);
  return r;
}
const task = (type: string) => c.work.find((w) => w.task_type === type);

test('a client opens the link on a phone, sees only what is asked, and uploads with no login', async () => {
  const [r] = await F.as.manager!.post('/api/chase', { group_ids: [c.id] });
  assert.deepEqual([r.result, r.channel], ['queued', 'whatsapp']);
  const [m] = await F.as.manager!.get('/api/messages?status=to_send');
  assert.match(m.body, /Sales register, GSTR-1 and GSTR-3B Nov 2026/); // one line for one document, whatever it is used for
  assert.ok(!m.body.includes('Dec 2026')); // the month is not over, so there is nothing to send yet
  assert.ok(!m.body.includes(c.client.entities[0].pan)); // nothing a lock screen should not show
  const token = m.body.match(/\/u\/([\w-]+)/)[1];
  await F.as.desk!.post(`/api/messages/${m.id}`, { status: 'sent_by_hand' });

  const phone = new Client();
  const page = await phone.get(`/api/public/${token}`);
  assert.deepEqual(Object.keys(page).sort(), ['client', 'firm', 'items', 'logo', 'phone']);
  assert.deepEqual(Object.keys(page.items[0]).sort(), ['entity', 'id', 'label', 'needed_by', 'period', 'registration', 'rejected_reason', 'state', 'work']);
  assert.ok((await F.as.manager!.get(`/api/clients/${c.id}`)).messages[0].read_at); // opening the link counts as read

  const item = page.items.find((i: any) => i.label === 'Purchase register');
  const bytes = pdf('Purchases', 1_300_000);
  const start = await phone.post(`/api/public/${token}/uploads`, { filename: '../../etc/reg.pdf', size: bytes.length, item_id: item.id });
  const put = (o: number, b: Buffer) => phone.ok('PUT', `/api/public/${token}/uploads/${start.id}?offset=${o}`, b, OCTET);
  assert.equal((await put(0, bytes.subarray(0, start.chunk))).received, start.chunk);
  // The connection drops and the phone does not know whether the part arrived: sending it again is harmless and says where to resume.
  assert.equal((await put(0, bytes.subarray(0, start.chunk))).received, start.chunk);
  assert.equal((await put(start.chunk * 2, bytes.subarray(0, 10))).received, start.chunk);
  await put(start.chunk, bytes.subarray(start.chunk, start.chunk * 2));
  const done = await put(start.chunk * 2, bytes.subarray(start.chunk * 2));
  const file = await F.as.article!.call('GET', `/api/documents/${done.document_id}/file`);
  assert.ok(file.raw.equals(bytes));
  assert.match(file.headers['content-disposition'], /^inline; filename\*=UTF-8''_/);
  const d = await F.as.article!.get(`/api/tasks/${task('GSTR-3B').task_id}`);
  assert.equal(d.checklist.find((x: any) => x.label === 'Purchase register').state, 'received');
});

test('one upload answers every return that needs the same document for the same period, and no other period', async () => {
  const x = await newClient(F, { name: 'Shared register' }, { trackFrom: '2026-12-01' });
  const at = (type: string, period: string) => x.work.find((w) => w.task_type === type && w.period_key === period).task_id;
  const item = async (id: string) => (await F.as.article!.get(`/api/tasks/${id}`)).checklist.find((i: any) => i.label === 'Sales register');
  const r = await upload(F.as.article!, '/api/uploads', { filename: 'sales.pdf', item_id: (await item(at('GSTR-1', '2026-11'))).id }, pdf('Shared', 3000));
  const other = await F.as.article!.get(`/api/tasks/${at('GSTR-3B', '2026-11')}`);
  assert.equal(other.checklist.find((i: any) => i.label === 'Sales register').received_document_id, r.document_id);
  assert.ok(other.documents.some((d: any) => d.id === r.document_id)); // the reviewer of the other return can open it
  assert.equal((await item(at('GSTR-3B', '2026-12'))).state, 'not_asked');
});

test('a link from one client cannot touch another, and a forged or revoked link is dead', async () => {
  const other = await newClient(F, { name: 'Other' });
  const url = (await F.as.manager!.post(`/api/clients/${c.id}/link`)).url as string;
  assert.equal((await F.as.manager!.post(`/api/clients/${c.id}/link`)).url, url); // the same link is reused
  const token = url.split('/u/')[1]!;
  const item = (await F.as.article!.get(`/api/tasks/${other.work.find((w) => w.task_type === 'GSTR-3B').task_id}`)).checklist[0].id;
  const x = new Client();
  assert.equal((await x.call('POST', `/api/public/${token}/uploads`, { filename: 'a.pdf', size: 10, item_id: item })).status, 404);
  const forged = (token[0] === 'A' ? 'B' : 'A') + token.slice(1);
  assert.equal((await x.call('GET', `/api/public/${forged}`)).status, 410);
  await F.as.manager!.post(`/api/clients/${c.id}/link/revoke`);
  assert.equal((await x.call('GET', `/api/public/${token}`)).status, 410);
});

test('the same file sent twice is stored once; a disguised file is refused', async () => {
  const t = task('GSTR-3B').task_id;
  const one = await upload(F.as.article!, '/api/uploads', { task_id: t }, pdf('Same'));
  const two = await upload(F.as.article!, '/api/uploads', { task_id: t, filename: 'renamed.pdf' }, pdf('Same'));
  assert.equal(two.document_id, one.document_id);
  assert.equal(two.duplicate, true);
  const u = await F.as.article!.post('/api/uploads', { filename: 'invoice.pdf', size: 40, task_id: t });
  const html = Buffer.from('<html><script>alert(1)</script></html>    ').subarray(0, 40);
  assert.equal((await F.as.article!.call('PUT', `/api/uploads/${u.id}?offset=0`, html, OCTET)).status, 415);
  assert.equal((await F.as.article!.call('POST', '/api/uploads', { filename: 'big.pdf', size: 61 * 1024 * 1024, task_id: t })).status, 422);
});

test('files are encrypted on disk and cannot be altered', async () => {
  const r = await upload(F.as.article!, '/api/uploads', { task_id: task('GSTR-3B').task_id }, pdf('Secret balance'));
  const row = (await owner.query('select storage_key from documents where id=$1', [r.document_id])).rows[0];
  assert.ok(!(await readFile(join(process.env.DATA_DIR!, row.storage_key))).includes('Secret'));
  await assert.rejects(tx({ firmId: F.firmId, userId: F.ids.principal }, (t) => t.q(`update documents set sha256='x' where id=$1`, [r.document_id])), { code: 'CA409' });
});

test('PDF text becomes searchable, within what each person may see', async () => {
  await upload(F.as.article!, '/api/uploads', { task_id: task('GSTR-3B').task_id }, pdf('Kaveri Cooperative Bank statement'));
  await indexDocuments(F.firmId);
  const hits = await F.as.manager!.get('/api/documents?q=kaveri');
  assert.equal(hits.length, 1);
  assert.match(hits[0].excerpt, /«Kaveri»/);
  assert.equal((await F.as.partner2!.get('/api/documents?q=kaveri')).length, 0);
});

test('an imported tracker is not indexed and does not hold up documents behind it', async () => {
  await F.as.desk!.ok('POST', '/api/import?filename=old-tracker.csv', Buffer.from('Name,PAN\nUnclaimed Traders,ABCPK1234L\n'), { 'content-type': 'application/x-tracker' });
  await upload(F.as.article!, '/api/uploads', { task_id: task('GSTR-3B').task_id }, pdf('Godavari ledger'));
  await indexDocuments(F.firmId);
  assert.equal((await F.as.manager!.get('/api/documents?q=godavari')).length, 1);
  const r = await owner.query("select text_status from documents where firm_id=$1 and source='import'", [F.firmId]);
  assert.deepEqual(r.rows.map((x) => x.text_status), ['none']);
});

test('mail to the client address is filed under the client once, attachments and all', async () => {
  const to = (await F.as.manager!.get(`/api/clients/${c.id}/address`)).address;
  const raw = Buffer.from(['From: Asha <asha@example.test>', `To: ${to}`, 'Subject: Statement', 'Message-ID: <m1@example.test>', 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary=b', '', '--b', 'Content-Type: text/plain', '', 'Please find attached', '--b', 'Content-Type: application/pdf; name="s.pdf"', 'Content-Disposition: attachment; filename="s.pdf"', 'Content-Transfer-Encoding: base64', '', pdf('Mailed').toString('base64'), '--b--', ''].join('\r\n'));
  const digest = createHash('sha256').update(raw).digest('hex');
  const send = (sig?: string) => new Client().call('POST', '/api/inbound/email', raw, { 'content-type': 'message/rfc822', 'x-ca-recipient': to, 'x-ca-digest': digest, 'x-ca-signature': sig ?? createHmac('sha256', 'test-secret').update(`${to}\n${digest}`).digest('hex') });
  assert.equal((await send('00')).status, 401);
  assert.equal((await send()).status, 200);
  assert.equal((await send()).status, 200);
  const g = await F.as.manager!.get(`/api/clients/${c.id}`);
  const mails = g.messages.filter((m: any) => m.channel === 'email' && m.direction === 'in');
  assert.equal(mails.length, 1);
  assert.equal(mails[0].body.trim(), 'Please find attached');
  const inbox = await F.as.manager!.get('/api/documents?unfiled=1');
  const doc = inbox.find((d: any) => d.filename === 's.pdf');
  const k = await F.as.manager!.get(`/api/tasks/${task('GSTR-1').task_id}`);
  await F.as.manager!.post(`/api/documents/${doc.id}/file-to`, { task_id: k.item.task_id, item_id: k.checklist[0].id });
  assert.equal((await F.as.manager!.get(`/api/tasks/${k.item.task_id}`)).checklist[0].received_document_id, doc.id);
  assert.ok(!(await F.as.manager!.get('/api/documents?unfiled=1')).some((d: any) => d.id === doc.id));
});

test('no one is written to without recorded consent', async () => {
  const q = await newClient(F, { name: 'Quiet' }, { trackFrom: '2026-12-01' });
  for (const k of q.client.contacts) await F.as.manager!.patch(`/api/contacts/${k.id}`, { name: k.name, whatsapp: k.whatsapp, email: k.email, consent_email: false, consent_whatsapp: false });
  assert.equal((await F.as.manager!.post('/api/chase', { group_ids: [q.id] }))[0].result, 'no_contact');
  assert.match((await F.as.manager!.call('POST', `/api/clients/${q.id}/messages`, { channel: 'email', contact_id: q.client.contacts[0].id, body: 'hi' })).body.error, /has not agreed/);
});

test('scheduled reminders wait their turn and stop at the limit', async () => {
  const q = await newClient(F, { name: 'Sched' }, { trackFrom: '2026-12-01' });
  const count = async () => (await owner.query(`select count(*)::int n from messages where client_group_id=$1 and kind='chase'`, [q.id])).rows[0].n;
  assert.equal(await scheduledChase(F.firmId), 0); // off by default
  await F.as.principal!.patch('/api/firm', { settings: { chase: { enabled: true, every_days: 3, max_reminders: 2 } } });
  await scheduledChase(F.firmId);
  assert.equal(await count(), 0); // nothing goes out until a person has asked once
  const age = () => owner.query(`update messages set created_at = created_at - interval '4 days', sent_at=now(), status='sent_by_hand' where client_group_id=$1`, [q.id]);
  const ageItems = () => owner.query(`update checklist_items set asked_at = asked_at - interval '4 days' where client_group_id=$1`, [q.id]);
  await tx({ firmId: F.firmId, userId: F.ids.manager }, (t) => chase(t, [q.id]));
  await scheduledChase(F.firmId);
  assert.equal(await count(), 1);
  await age(); await ageItems();
  await scheduledChase(F.firmId);
  assert.equal(await count(), 2);
  await age(); await ageItems();
  await scheduledChase(F.firmId);
  assert.equal(await count(), 2);
});

test('documents are kept until the last clock runs out, then deleted by a logged job', async () => {
  const x = await newClient(F, { name: 'Leaving' }, { entities: [await entity()] });
  const w = x.work.find((k) => k.task_type === 'GSTR-3B' && k.period_key === '2026-12');
  const r = await upload(F.as.article!, '/api/uploads', { task_id: w.task_id }, pdf('Old papers'));
  const row = async () => (await owner.query('select retention_until, retention_basis, purged_at, storage_key from documents where id=$1', [r.document_id])).rows[0];
  assert.deepEqual([(await row()).retention_until, (await row()).retention_basis], ['2034-12-31', 'Income tax records']); // 8 years from period end beats GST's 72 months from 31 December 2027
  await assert.rejects(tx({ firmId: F.firmId, system: true }, (t) => t.q('update documents set purged_at=now() where id=$1', [r.document_id])), { code: 'CA409' });
  await F.as.principal!.post(`/api/clients/${x.id}/exit`, { reason: 'Moved city' });
  assert.equal(await purgeExpired(F.firmId), 0);
  process.env.APP_TODAY = '2035-01-01';
  await F.as.principal!.post(`/api/clients/${x.id}/hold`, { reason: 'Dispute' });
  assert.equal(await purgeExpired(F.firmId), 0); // a legal hold stops it
  await F.as.principal!.post(`/api/clients/${x.id}/hold`, { reason: null });
  assert.equal(await purgeExpired(F.firmId), 1);
  process.env.APP_TODAY = TODAY;
  assert.ok((await row()).purged_at);
  await assert.rejects(readFile(join(process.env.DATA_DIR!, (await row()).storage_key)));
  assert.equal((await owner.query('select count(*)::int n from deletion_log where document_id=$1', [r.document_id])).rows[0].n, 1);
  assert.equal((await F.as.principal!.call('GET', `/api/documents/${r.document_id}/file`)).status, 410);
});

test('a client can be exported whole', async () => {
  const z = unzipSync((await F.as.partner!.call('GET', `/api/clients/${c.id}/export`)).raw);
  const data = JSON.parse(Buffer.from(z['client.json']!).toString());
  assert.ok(data.obligations.length && data.tasks.length && data.messages.length);
  assert.equal(Object.keys(z).length - 1, data.documents.length);
  assert.ok(Buffer.from(z[data.documents[0].file]!).includes('%PDF'));
});
