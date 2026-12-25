import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { after, before, test } from 'node:test';
import { app, Client, close, newClient, newFirm, owner, toApproved, tx, type Firm } from './helpers.ts';
import { totp } from '../server/crypto.ts';
import { config } from '../server/config.ts';
import { checkStrength } from '../server/passwords.ts';

/** What stands between a stolen password, cookie, phone or link and the firm's data. */
let F: Firm, c: Awaited<ReturnType<typeof newClient>>;
const PASS = 'correct horse battery';
before(async () => { F = await newFirm('safe'); c = await newClient(F); });
after(close);
const step = () => Math.floor(Date.now() / 30000);
/** Signs in and sets up an authenticator. Codes work once, so each further code comes from the step after the last one. */
async function person(name: string) {
  const s = new Client();
  await tx({ firmId: F.firmId, system: true }, (t) => t.q('update firms set mfa_required=true'));
  assert.equal((await s.post('/api/login', { email: `${name}@safe.test`, password: PASS })).next, 'enrol');
  const { secret } = await s.post('/api/mfa/enrol');
  await s.post('/api/mfa/verify', { code: totp(secret, step()) });
  await tx({ firmId: F.firmId, system: true }, (t) => t.q('update firms set mfa_required=false'));
  const next = async () => { await owner.query('update users set totp_last_step = 0 where id=$1', [F.ids[name]]); return totp(secret, step()); };
  const age = (min: number) => owner.query(`update sessions set confirmed_at = now() - make_interval(mins => $2) where user_id=$1`, [F.ids[name], min]);
  return { s, secret, next, age };
}
const alerts = async (name: string) => (await owner.query(`select detail ->> 'what' w from notifications where user_id=$1 and kind='security' order by created_at`, [F.ids[name]])).rows.map((r) => r.w);

test('a session left open or stolen cannot take data out or change who gets in without a new code', async () => {
  const p = await person('principal');
  await p.s.get(`/api/audit.csv`);
  await p.age(11);
  const person1 = { name: 'New One', email: 'new1@safe.test', roles: ['article'] };
  for (const [m, u, b] of [['GET', '/api/audit.csv'], ['GET', `/api/clients/${c.id}/export`], ['GET', '/api/export/invoices.csv?from=2026-04-01&to=2026-12-31'], ['POST', '/api/users', person1], ['PATCH', `/api/users/${F.ids.article}`, { roles: ['principal'] }],
    ['POST', `/api/users/${F.ids.article}/reset`, {}], ['POST', '/api/recovery-codes', {}], ['POST', '/api/authenticator', {}], ['PATCH', '/api/security', { networks: [] }], ['PATCH', '/api/firm', { restrict_partners: false }],
    ['PATCH', '/api/firm', { settings: { bank_details: 'Pay the thief' } }]] as [string, string, unknown?][]) {
    const r = await p.s.call(m, u, b);
    assert.equal(r.status, 403, `${m} ${u}`);
    assert.deepEqual(r.body.detail, { confirm: true }, `${m} ${u}`);
  }
  // Everyday work, and saving the firm page without touching those parts, go on as before.
  await p.s.get('/api/morning');
  await p.s.patch('/api/firm', { restrict_partners: true, lead_days: 4 });
  assert.equal((await p.s.call('POST', '/api/confirm', { code: '000000' })).status, 401);
  await p.s.post('/api/confirm', { code: await p.next() });
  await p.s.post('/api/users', person1);
});

test('the session token changes when the code is given, so one copied before is worthless', async () => {
  await tx({ firmId: F.firmId, system: true }, (t) => t.q('update firms set mfa_required=true'));
  const s = new Client();
  await s.post('/api/login', { email: 'desk@safe.test', password: PASS });
  const thief = new Client(); thief.cookie = s.cookie;
  const { secret } = await s.post('/api/mfa/enrol');
  await s.post('/api/mfa/verify', { code: totp(secret, step()) });
  await tx({ firmId: F.firmId, system: true }, (t) => t.q('update firms set mfa_required=false'));
  assert.notEqual(s.cookie, thief.cookie);
  await s.get('/api/me');
  assert.equal((await thief.call('GET', '/api/me')).status, 401);
});

test('a lost phone: a recovery code works once, only to set up a new authenticator, and the person is told', async () => {
  const p = await person('manager');
  const { codes } = await p.s.post('/api/recovery-codes');
  assert.equal(new Set(codes).size, 10);
  const stored = (await owner.query('select code_hash from recovery_codes where user_id=$1', [F.ids.manager])).rows;
  assert.ok(!stored.some((r) => codes.some((x: string) => r.code_hash.toString().includes(x))));

  const lost = new Client();
  assert.equal((await lost.post('/api/login', { email: 'manager@safe.test', password: PASS })).next, 'code');
  assert.equal((await lost.call('POST', '/api/mfa/enrol')).status, 409); // the password alone does not replace the phone
  assert.equal((await lost.call('POST', '/api/mfa/recover', { code: 'AAAA-BBBB-CCCC' })).status, 401);
  assert.equal((await lost.post('/api/mfa/recover', { code: codes[3].toLowerCase().replaceAll('-', ' ') })).next, 'enrol');
  assert.equal((await lost.call('GET', '/api/clients')).status, 401); // not in yet
  assert.equal((await p.s.call('GET', '/api/me')).status, 200); // and the old phone still works until the new one has
  const { secret } = await lost.post('/api/mfa/enrol');
  await lost.post('/api/mfa/verify', { code: totp(secret, step()) });
  await lost.get('/api/clients');
  assert.equal((await p.s.call('GET', '/api/me')).status, 401); // every other device is out
  assert.deepEqual((await alerts('manager')).filter((w) => w !== 'new_device').slice(0, 3), ['recovery_made', 'recovery', 'authenticator']);

  const again = new Client();
  await again.post('/api/login', { email: 'manager@safe.test', password: PASS });
  assert.equal((await again.call('POST', '/api/mfa/recover', { code: codes[3] })).status, 401);
  // Someone else's code is no use either.
  const o = new Client();
  await person('manager2');
  await o.post('/api/login', { email: 'manager2@safe.test', password: PASS });
  assert.equal((await o.call('POST', '/api/mfa/recover', { code: codes[4] })).status, 401);
});

test('signing in with a browser never used before raises an alert; the usual one does not', async () => {
  const jar = async (device?: string) => app.inject({ method: 'POST', url: '/api/login', headers: { 'x-ca': '1', 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/140 Safari/537.36', ...(device ? { cookie: `ca_device=${device}` } : {}) }, payload: { email: 'partner2@safe.test', password: PASS } });
  const first = (await jar()).cookies.find((x) => x.name === 'ca_device')!;
  assert.ok(first.httpOnly);
  assert.equal(first.sameSite, 'Strict');
  const before = (await alerts('partner2')).length;
  await jar(first.value);
  assert.equal((await alerts('partner2')).length, before);
  await jar();
  assert.equal((await alerts('partner2')).length, before + 1);
  const list = await F.as.partner2!.get('/api/notifications');
  assert.match(list.rows[0].detail.says, /Chrome on Windows/);
  assert.equal((await F.as.partner!.get('/api/notifications')).rows.filter((r: any) => /Chrome on Windows/.test(r.detail.says)).length, 0);
});

test('a stranger guessing from many places cannot shut out someone using their own browser', async () => {
  const go = (password: string, remoteAddress: string, cookie = '') => app.inject({ method: 'POST', url: '/api/login', headers: { 'x-ca': '1', cookie }, payload: { email: 'article2@safe.test', password }, remoteAddress });
  const mark = (await go(PASS, '10.2.0.1')).cookies.find((x) => x.name === 'ca_device')!.value;
  await Promise.all(Array.from({ length: 60 }, (_, i) => go('wrong', `10.3.0.${i}`)));
  assert.equal((await go(PASS, '10.4.0.1')).statusCode, 429); // an unknown browser waits, and learns nothing
  assert.equal((await go(PASS, '10.4.0.1', `ca_device=${mark}`)).statusCode, 200);
  // The mark is no use for anyone else's account, and does not buy endless guesses.
  assert.equal((await go('wrong', '10.5.0.1', `ca_device=${'x'.repeat(43)}`)).statusCode, 429);
  assert.equal((await Promise.all(Array.from({ length: 20 }, () => go('wrong', '10.6.0.1', `ca_device=${mark}`)))).filter((r) => r.statusCode === 401).length, 8);
});

test('a firm can allow sign-in only from its own addresses, except for the people it names', async () => {
  const from = (who: Client, ip: string, method = 'GET', url = '/api/me', payload?: any) => app.inject({ method: method as any, url, payload, remoteAddress: ip, headers: { 'x-ca': '1', cookie: who.cookie } });
  const P = F.as.principal!;
  await owner.query('update users set mfa_enrolled=false where id=$1', [F.ids.principal]);
  assert.equal((await P.call('PATCH', '/api/security', { networks: ['203.0.113.0/24'] })).status, 409); // it would lock out the one asking
  assert.equal((await P.call('PATCH', '/api/security', { networks: ['everywhere'] })).status, 422);
  assert.equal((await P.call('PATCH', '/api/security', { networks: ['10.0.0.0/99'] })).status, 422);
  await P.patch('/api/security', { networks: ['203.0.113.7/24', '127.0.0.1'] });
  assert.deepEqual((await P.get('/api/security')).networks, ['203.0.113.0/24', '127.0.0.1/32']);

  assert.equal((await from(F.as.partner!, '203.0.113.200')).statusCode, 200);
  assert.equal((await from(F.as.partner!, '::ffff:203.0.113.200')).statusCode, 200);
  assert.equal((await from(F.as.partner!, '198.51.100.1')).statusCode, 401); // a stolen cookie used from elsewhere
  const login = await from(new Client(), '198.51.100.1', 'POST', '/api/login', { email: 'partner@safe.test', password: PASS });
  assert.equal(login.statusCode, 403);
  assert.ok(!login.cookies.length);
  await P.patch(`/api/users/${F.ids.partner}`, { any_network: true });
  assert.equal((await from(F.as.partner!, '198.51.100.1')).statusCode, 200);
  // Only an administrator can open that door, whatever the application asks the database for.
  await assert.rejects(tx({ firmId: F.firmId, userId: F.ids.partner2 }, (t) => t.q('update users set any_network=true where id=$1', [F.ids.partner2])), /administrator/);
  await assert.rejects(tx({ firmId: F.firmId, userId: F.ids.partner2 }, (t) => t.q(`update firms set networks='{}'`)), /administrator/);
  await P.patch('/api/security', { networks: [] });
});

test('one person cannot empty the cabinet: opening documents stops at a daily limit and admins hear before that', async () => {
  const start = await F.as.partner!.post('/api/uploads', { filename: 'a.txt', size: 5, client_group_id: c.id });
  const { document_id } = await F.as.partner!.ok('PUT', `/api/uploads/${start.id}?offset=0`, Buffer.from('hello'), { 'content-type': 'application/octet-stream' });
  await F.as.principal!.patch('/api/security', { documents_a_day: 20 });
  const open = () => F.as.partner!.call('GET', `/api/documents/${document_id}/file`);
  for (let i = 0; i < 20; i++) assert.equal((await open()).status, 200);
  assert.equal((await open()).status, 429);
  assert.equal((await F.as.principal!.call('GET', `/api/documents/${document_id}/file`)).status, 200);
  const heard = (await F.as.principal!.get('/api/notifications')).rows.filter((r: any) => r.detail.what === 'many_documents');
  assert.equal(heard.length, 2);
  await F.as.principal!.patch('/api/security', { documents_a_day: 40 });
  assert.equal((await open()).status, 200);
});

test('easy passwords are refused, sentences and random ones are not', () => {
  const about = ['Meera Deshpande', 'meera@kulkarni.example', 'Deshpande & Kulkarni'];
  for (const bad of ['Password@1234', 'Welcome@Firm2026', '123456789012', 'aaaaaaaaaaaaaa', 'qwertyuiop12', 'Deshpande@2026!', 'meeraKulkarni99', 'P@ssw0rd2026!!', 'India@1947@1947', 'Accountant#2026']) assert.throws(() => checkStrength(bad, about), /too easy/, bad);
  for (const good of ['correct horse battery', 'river tablet orange 7', 'x7#Kq9!mZ2$vTr', 'mango-train-window', 'demo practice 2026']) assert.doesNotThrow(() => checkStrength(good, about), good);
});

test('with a virus scanner set up, an infected file is refused and reported, and nothing is kept while the scanner is down', async () => {
  let answer = 'stream: OK\0';
  let got = 0;
  const clamd = createServer((s) => { let b = Buffer.alloc(0); s.on('data', (d: Buffer) => { b = Buffer.concat([b, d]); if (b.subarray(-4).equals(Buffer.alloc(4))) { got = b.length; s.end(answer); } }); });
  await new Promise<void>((r) => clamd.listen(0, '127.0.0.1', r));
  config.clamav = `127.0.0.1:${(clamd.address() as any).port}`;
  const send = async (text: string) => {
    const { id } = await F.as.article!.post('/api/uploads', { filename: 'b.txt', size: text.length, client_group_id: c.id });
    return F.as.article!.call('PUT', `/api/uploads/${id}?offset=0`, Buffer.from(text), { 'content-type': 'application/octet-stream' });
  };
  const files = async () => (await owner.query('select count(*)::int n from documents')).rows[0].n;
  const n = await files();
  assert.equal((await send('clean words')).status, 200);
  assert.equal(got, 'zINSTREAM\0'.length + 4 + 11 + 4);
  answer = 'stream: Eicar-Signature FOUND\0';
  const r = await send('bad words 1');
  assert.equal(r.status, 422);
  assert.match(r.body.error, /has a virus \(Eicar-Signature\)/);
  answer = 'INSTREAM size limit exceeded. ERROR\0';
  assert.equal((await send('odd words 2')).status, 503);
  clamd.close();
  assert.equal((await send('any words 3')).status, 503);
  config.clamav = '';
  assert.equal(await files(), n + 1);
  assert.equal((await owner.query(`select count(*)::int n from audit_log where action='virus'`)).rows[0].n, 1);
  assert.ok((await F.as.principal!.get('/api/notifications')).rows.some((x: any) => x.detail.what === 'virus'));
});

test('the security page shows who is weak, to admins only', async () => {
  const s = await F.as.principal!.get('/api/security');
  assert.ok(s.people.some((p: any) => p.name === 'article2' && !p.mfa_enrolled));
  assert.ok(s.events.some((e: any) => e.action === 'recovery_code_used'));
  assert.ok(!JSON.stringify(s).includes('hash'));
  for (const who of ['partner', 'manager2', 'article', 'desk']) assert.equal((await F.as[who]!.call('GET', '/api/security')).status, 403, who);
});

test('every answer carries the headers that keep a browser on our side', async () => {
  const r = await app.inject({ method: 'GET', url: '/api/public' });
  assert.equal(r.headers['cross-origin-opener-policy'], 'same-origin');
  assert.equal(r.headers['cross-origin-resource-policy'], 'same-origin');
  assert.match(String(r.headers['content-security-policy']), /default-src 'none'/);
  assert.equal(r.headers['x-frame-options'], 'DENY');
  assert.ok(app.server.requestTimeout > 0 && app.server.headersTimeout > 0 && app.server.headersTimeout <= 20_000);
  config.securityContact = 'security@example.test';
  assert.match((await app.inject({ method: 'GET', url: '/.well-known/security.txt' })).body, /^Contact: mailto:security@example\.test\nExpires: /);
});
void toApproved;
