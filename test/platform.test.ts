import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer, type Server } from 'node:net';
import { app, Client, close, newClient, newFirm, owner, tx, type Firm } from './helpers.ts';
import { config } from '../server/config.ts';
import { createFirm } from '../server/create-firm.ts';
import { newToken, sha256, totp } from '../server/crypto.ts';

/** Just enough of a mail server to see what was sent. */
const mails: string[] = [];
let smtp: Server;
let F: Firm;
before(async () => {
  F = await newFirm('existing');
  await newClient(F, { name: 'Secret client name' });
  smtp = createServer((s) => {
    let data = false, buf = '';
    s.write('220 test\r\n');
    s.on('data', (d) => {
      buf += d;
      for (;;) {
        if (data) { const i = buf.indexOf('\r\n.\r\n'); if (i < 0) return; mails.push(buf.slice(0, i).replace(/=\r\n/g, '').replace(/=3D/g, '=')); buf = buf.slice(i + 5); data = false; s.write('250 ok\r\n'); continue; }
        const i = buf.indexOf('\r\n'); if (i < 0) return;
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (/^DATA/i.test(line)) { data = true; s.write('354 go\r\n'); } else if (/^QUIT/i.test(line)) s.end('221 bye\r\n'); else s.write('250 ok\r\n');
      }
    });
  });
  await new Promise<void>((r) => smtp.listen(0, '127.0.0.1', r));
});
after(async () => { smtp.close(); await close(); });
const mailOn = () => { config.smtpUrl = `smtp://127.0.0.1:${(smtp.address() as any).port}`; config.mailFrom = 'office@platform.test'; };
const mailOff = () => { config.smtpUrl = ''; };
const mail = async (n: number) => { for (let i = 0; i < 100 && mails.length < n; i++) await new Promise((r) => setTimeout(r, 20)); return mails[n - 1]; };

const PASS = 'operator horse battery';
/** Remembers the operator's cookie, which is a different one from a firm's. */
class Operator extends Client {
  override async call(method: string, url: string, body?: unknown) {
    const r = await app.inject({ method: method as any, url, payload: body as any, headers: { 'x-ca': '1', ...(this.cookie ? { cookie: this.cookie } : {}) } });
    const set = r.cookies.find((c) => c.name === 'ca_operator');
    if (set?.value) { this.cookie = `ca_operator=${set.value}`; assert.equal(set.path, '/api/platform'); assert.equal(set.sameSite, 'Strict'); assert.equal(set.httpOnly, true); }
    return { status: r.statusCode, body: JSON.parse(r.body), headers: r.headers as any, raw: r.rawPayload };
  }
}
async function operator(email: string): Promise<Operator> {
  const token = newToken();
  await owner.query(`insert into operators (name, email, setup_hash, setup_expires_at) values ('Op', $1, $2, now() + interval '1 hour')`, [email, sha256(token)]);
  const o = new Operator();
  await o.post('/api/platform/setup', { token, password: PASS });
  assert.equal((await o.call('POST', '/api/platform/setup', { token, password: PASS })).status, 410);
  assert.equal((await o.post('/api/platform/login', { email, password: PASS })).next, 'enrol');
  assert.equal((await o.call('GET', '/api/platform/firms')).status, 401); // the password alone shows nothing
  const { secret } = await o.post('/api/platform/mfa/enrol');
  const code = totp(secret, Math.floor(Date.now() / 30000));
  await o.post('/api/platform/mfa/verify', { code });
  assert.equal((await o.call('POST', '/api/platform/mfa/verify', { code })).status, 401); // used once
  return o;
}

let one: Promise<Operator> | undefined;
const shared = () => (one ??= operator('op1@platform.test'));

const ask = (over = {}) => ({ firm_name: 'Nair & Associates', state: 'Kerala', admin_name: 'Leela Nair', admin_email: 'leela@nair.test', phone: '', frn: '123456S', note: '', ...over });

test('a firm asks to join, an operator approves it, and its administrator can start', async () => {
  const visitor = new Client();
  const about = await visitor.get('/api/public');
  assert.deepEqual([about.signup, about.reset], [true, false]);
  await visitor.post('/api/register', ask());
  await visitor.post('/api/register', ask()); // twice is still one request
  assert.equal((await visitor.call('POST', '/api/register', ask({ admin_email: 'nope' }))).status, 422);
  assert.equal((await owner.query(`select 1 from firms where legal_name like 'Nair%'`)).rowCount, 0); // nothing exists yet

  const op = await shared();
  const [r, ...rest] = await op.get('/api/platform/requests');
  assert.equal(rest.length, 0);
  assert.equal(r.firm_name, 'Nair & Associates');
  const body = { request_id: r.id, name: r.firm_name, state: r.state, admin_name: r.admin_name, admin_email: r.admin_email };
  assert.equal((await op.call('POST', '/api/platform/firms', { ...body, admin_email: 'principal@existing.test' })).status, 409); // an email in use leaves no half-made firm behind
  assert.equal((await owner.query(`select 1 from firms where legal_name like 'Nair%'`)).rowCount, 0);
  const made = await op.post('/api/platform/firms', body);
  assert.equal(made.sent, false);
  assert.equal((await op.call('POST', '/api/platform/firms', { ...body, admin_email: 'other@nair.test' })).status, 409); // approved once

  const admin = new Client();
  await admin.post('/api/setup', { token: made.setup_link.split('#')[1], password: PASS });
  assert.equal((await admin.post('/api/login', { email: 'leela@nair.test', password: PASS })).next, 'enrol'); // two steps from the first day
  const { secret } = await admin.post('/api/mfa/enrol');
  await admin.post('/api/mfa/verify', { code: totp(secret, Math.floor(Date.now() / 30000)) });
  const me = await admin.get('/api/me');
  assert.deepEqual([me.firm.legal_name, me.people.length, me.user.perms.length], ['Nair & Associates', 1, 10]);
  assert.equal((await admin.get('/api/work')).total, 0);
  assert.ok((await admin.get('/api/rules')).rules.length > 30);
  // Once someone there has a password, no new first link can be made: an operator cannot let themselves in.
  assert.equal((await op.call('POST', `/api/platform/firms/${made.id}/link`)).status, 409);
});

test('an operator sees how big a firm is and nothing else; a firm and the platform cannot use each other\'s sign-in', async () => {
  const op = await operator('op2@platform.test');
  const firms = await op.get('/api/platform/firms');
  const f = firms.find((x: any) => x.id === F.firmId);
  assert.deepEqual([f.people, f.admins, f.clients], [8, 1, 1]);
  for (const url of ['firms', 'requests', 'log', 'me']) assert.ok(!JSON.stringify(await op.get(`/api/platform/${url}`)).includes('Secret client'));
  for (const url of ['/api/clients', '/api/me', '/api/audit', '/api/documents']) assert.equal((await op.call('GET', url)).status, 401, url);
  for (const url of ['firms', 'requests', 'log', 'me']) assert.equal((await F.as.principal!.call('GET', `/api/platform/${url}`)).status, 401, url);
  const token = F.as.principal!.cookie.split('=')[1]!;
  const forged = new Client();
  forged.cookie = `ca_operator=${token}`;
  assert.equal((await forged.call('GET', '/api/platform/firms')).status, 401);
  // Even inside the database, the app's own role cannot read these tables or act without a live operator session.
  await tx({ firmId: F.firmId, userId: F.ids.principal }, async (t) => {
    for (const sql of ['select * from operators', 'select * from operator_sessions', 'select * from firm_requests', 'select * from operator_log']) {
      await t.q('savepoint s');
      await assert.rejects(t.q(sql), { code: '42501' }, sql);
      await t.q('rollback to savepoint s');
    }
    await assert.rejects(t.q('select op_set_status($1,$2,$3,$4,$5)', [sha256('guess'), F.firmId, 'suspended', 'x', null]), { code: 'CA403' });
  });
  await op.post('/api/platform/logout');
  assert.equal((await op.call('GET', '/api/platform/firms')).status, 401);
});

test('suspending a firm shuts everyone out at once and is written in both logs', async () => {
  const op = await shared();
  const G = await newFirm('stopped');
  await op.post(`/api/platform/firms/${G.firmId}/status`, { status: 'suspended', reason: 'Fees unpaid' });
  assert.equal((await G.as.principal!.call('GET', '/api/me')).status, 401);
  assert.equal((await new Client().call('POST', '/api/login', { email: 'principal@stopped.test', password: 'correct horse battery' })).status, 401);
  assert.equal((await op.call('POST', `/api/platform/firms/${G.firmId}/status`, { status: 'suspended', reason: 'again' })).status, 409);
  await op.post(`/api/platform/firms/${G.firmId}/status`, { status: 'active', reason: 'Paid' });
  const back = new Client();
  await back.post('/api/login', { email: 'principal@stopped.test', password: 'correct horse battery' });
  const log = await back.get('/api/audit');
  assert.ok(log.some((l: any) => l.action === 'firm_suspended' && l.detail.reason === 'Fees unpaid'));
  assert.equal((await back.get('/api/audit/verify')).broken_at, null);
  assert.ok((await op.get('/api/platform/log')).some((l: any) => l.action === 'firm_suspended' && l.firm === 'stopped & Co'));
  await assert.rejects(owner.query('delete from operator_log'), /append-only/);
});

test('guessing an operator\'s password locks the account, and too many requests to join are turned away', async () => {
  await operator('op4@platform.test');
  const x = new Operator();
  for (let i = 0; i < 8; i++) assert.equal((await x.call('POST', '/api/platform/login', { email: 'op4@platform.test', password: 'wrong wrong wrong' })).status, 401);
  assert.match((await x.call('POST', '/api/platform/login', { email: 'op4@platform.test', password: PASS })).body.error, /Too many/);
  const results = [];
  for (let i = 0; i < 6; i++) results.push((await x.call('POST', '/api/register', ask({ admin_email: `n${i}@many.test` }))).status);
  assert.ok(results.includes(429));
});

test('a command that fails leaves no empty firm behind', async () => {
  await assert.rejects(createFirm({ name: 'Half made', state: 'Goa', adminName: 'x', adminEmail: 'principal@existing.test' }), { code: '23505' });
  assert.equal((await owner.query(`select 1 from firms where legal_name='Half made'`)).rowCount, 0);
});

test('a forgotten password is replaced by email, without saying who has an account and without skipping the second step', async () => {
  const visitor = new Client();
  mailOff();
  assert.equal((await visitor.call('POST', '/api/forgot', { email: 'manager@existing.test' })).status, 404);
  mailOn();
  const n = mails.length;
  assert.deepEqual(await visitor.post('/api/forgot', { email: 'nobody@existing.test' }), { ok: true });
  assert.deepEqual(await visitor.post('/api/forgot', { email: 'manager@existing.test' }), { ok: true });
  const m = (await mail(n + 1))!;
  assert.match(m, /To: manager@existing\.test/);
  await visitor.post('/api/forgot', { email: 'manager@existing.test' }); // a second ask does not cancel the first link
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(mails.length, n + 1);
  const token = m.match(/\/setup#([\w-]+)/)![1]!;
  await tx({ firmId: F.firmId, system: true }, (t) => t.q('update firms set mfa_required=true'));
  await visitor.post('/api/setup', { token, password: 'a brand new password' });
  assert.equal((await F.as.manager!.call('GET', '/api/me')).status, 401); // old sign-ins end
  assert.notEqual((await visitor.post('/api/login', { email: 'manager@existing.test', password: 'a brand new password' })).next, 'done');
  assert.equal((await visitor.call('POST', '/api/setup', { token, password: 'another new password' })).status, 410);

  // With mail on, a new firm's first link goes to its administrator and is not shown to the operator.
  const op = await shared();
  const made = await op.post('/api/platform/firms', { name: 'Mailed & Co', state: 'Goa', admin_name: 'Rui', admin_email: 'rui@mailed.test' });
  assert.deepEqual([made.sent, made.setup_link], [true, undefined]);
  assert.match(mails.at(-1)!, /To: rui@mailed\.test/);
  mailOff();
});
