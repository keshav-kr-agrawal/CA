import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { app, Client, close, newClient, newFirm, owner, TODAY, tx, uid, type Firm } from './helpers.ts';
import { checkTotp, totp } from '../server/crypto.ts';

let A: Firm, B: Firm, a: Awaited<ReturnType<typeof newClient>>, b: typeof a;
before(async () => {
  A = await newFirm('alpha');
  B = await newFirm('beta');
  a = await newClient(A);
  b = await newClient(B, { name: 'Bharat group' });
});
after(close);

test('tenant isolation: with no filter at all, no table returns or accepts another firm\'s rows', async () => {
  const tables = (await owner.query(`select table_name t from information_schema.columns where table_schema='public' and column_name='firm_id' and table_name not in ('work_items','document_requests','firm_requests','operator_log') order by 1`)).rows.map((r) => r.t as string);
  assert.ok(tables.length > 35);
  await tx({ firmId: A.firmId, userId: A.ids.principal }, async (t) => {
    for (const x of tables) assert.equal((await t.one(`select count(*)::int n from ${x} where firm_id <> $1`, [A.firmId]))!.n, 0, x);
    assert.equal((await t.one('select count(*)::int n from firms'))!.n, 1);
    assert.equal((await t.one('select count(*)::int n from work_items where firm_id <> $1', [A.firmId]))!.n, 0);
    assert.equal((await t.one('select count(*)::int n from document_requests where firm_id <> $1', [A.firmId]))!.n, 0);
    assert.equal(await t.run(`update tasks set title='x' where firm_id=$1`, [B.firmId]), 0);
  });
  await assert.rejects(tx({ firmId: A.firmId, userId: A.ids.principal }, (t) => t.insert('contacts', { id: uid(), firm_id: B.firmId, client_group_id: b.id, name: 'x' })), { code: '42501' });
  // A row in firm A cannot point at firm B's client, even if row-level security were off.
  await assert.rejects(owner.query(`insert into contacts (id, firm_id, client_group_id, name) values ($1,$2,$3,'x')`, [uid(), A.firmId, b.id]), { code: '23503' });
});

test('every table has row-level security and the app role cannot bypass it', async () => {
  const open = await owner.query(`select relname from pg_class where relnamespace='public'::regnamespace and relkind='r' and not relrowsecurity and relname <> 'schema_migrations'`);
  assert.deepEqual(open.rows, []);
  const role = (await owner.query(`select rolsuper, rolbypassrls from pg_roles where rolname='ca_app'`)).rows[0];
  assert.deepEqual(role, { rolsuper: false, rolbypassrls: false });
  assert.equal(await tx({ firmId: uid() }, async (t) => (await t.one('select count(*)::int n from client_groups'))!.n), 0);
});

test('over HTTP, another firm\'s records do not exist', async () => {
  for (const url of [`/api/clients/${b.id}`, `/api/tasks/${b.work[0].task_id}`, `/api/clients/${b.id}/export`, `/api/entities/${b.client.entities[0].id}/calendar`]) assert.equal((await A.as.principal!.call('GET', url)).status, 404, url);
  assert.equal((await A.as.principal!.call('POST', '/api/tasks/assign', { ids: [b.work[0].task_id], assigned_to: A.ids.article })).status, 404);
  assert.equal((await new Client().call('GET', '/api/clients')).status, 401);
});

test('a partner cannot see another partner\'s client until given access, and loses it when it is removed', async () => {
  const p2 = A.as.partner2!;
  const url = `/api/clients/${a.id}`;
  assert.equal((await p2.call('GET', url)).status, 404);
  assert.equal((await p2.get('/api/clients')).total, 0);
  assert.equal((await p2.get('/api/work?slice=all')).total, 0);
  for (const who of [p2, A.as.partner!, A.as.manager!]) assert.equal((await who.call('POST', `${url}/access`, { user_id: p2.id, mode: 'allow', reason: 'me' })).status, 403); // not even the client's own CA
  await A.as.principal!.post(`${url}/access`, { user_id: p2.id, mode: 'allow', reason: 'Covering leave' });
  assert.equal((await p2.call('GET', url)).status, 200);
  await A.as.principal!.post(`${url}/access`, { user_id: p2.id, mode: 'none', reason: 'Back' });
  assert.equal((await p2.call('GET', url)).status, 404);
  await A.as.principal!.patch('/api/firm', { restrict_partners: false });
  assert.equal((await p2.call('GET', url)).status, 200);
  await A.as.principal!.post(`${url}/access`, { user_id: p2.id, mode: 'deny', reason: 'Conflict of interest' });
  assert.equal((await p2.call('GET', url)).status, 404);
  await A.as.principal!.post(`${url}/access`, { user_id: p2.id, mode: 'none', reason: 'Done' });
  await A.as.principal!.patch('/api/firm', { restrict_partners: true });
});

test('a duplicate PAN is refused without revealing whose client it is', async () => {
  const pan = a.client.entities[0].pan;
  const hidden = await A.as.partner2!.get(`/api/identify?id=${pan}`);
  assert.deepEqual(hidden.match, { entity_id: null, legal_name: null, client_group_id: null, visible: false });
  assert.equal((await A.as.partner!.get(`/api/identify?id=${pan}`)).match.legal_name, 'Asha Traders');
});

test('an assistant sees only their own tasks and no money, and loses the client when the work moves', async () => {
  const me = A.as.article!;
  const mine = await me.get('/api/work?slice=all');
  assert.ok(mine.total > 0);
  assert.ok(mine.rows.every((r: any) => r.assigned_to === me.id));
  const other = mine.rows[0];
  await A.as.manager!.post('/api/tasks/assign', { ids: [other.task_id], assigned_to: A.ids.article2 });
  assert.equal((await me.call('GET', `/api/tasks/${other.task_id}`)).status, 404);
  const client = await me.get(`/api/clients/${a.id}`);
  assert.equal(client.fees, null);
  for (const url of ['/api/invoices', '/api/wip', '/api/morning', '/api/users', '/api/audit', '/api/intakes', '/api/rules', '/api/load']) assert.equal((await me.call('GET', url)).status, 403, url);
  await tx({ firmId: A.firmId, userId: me.id }, async (t) => { // and not only because the route says so
    assert.equal((await t.one('select count(*)::int n from fee_arrangements'))!.n, 0);
    assert.equal((await t.one('select count(*)::int n from audit_log'))!.n, 0);
    assert.equal((await t.one('select count(*)::int n from checklist_items c join tasks k on k.id = c.task_id where k.assigned_to <> $1', [me.id]))!.n, 0);
  });
  const rest = (await me.get('/api/work?slice=all')).rows.map((r: any) => r.task_id);
  await A.as.manager!.post('/api/tasks/assign', { ids: rest, assigned_to: A.ids.article2 });
  assert.equal((await me.call('GET', `/api/clients/${a.id}`)).status, 404);
  await A.as.manager!.post('/api/tasks/assign', { ids: [...rest, other.task_id], assigned_to: A.ids.article });
});

test('managers see fees only if they are also given a role that does', async () => {
  assert.equal((await A.as.manager!.get(`/api/clients/${a.id}`)).fees, null);
  assert.equal((await A.as.partner!.get(`/api/clients/${a.id}`)).fees.length, 1);
});

test('handing a client to another manager moves the open work and the access the same moment', async () => {
  const c = await newClient(A, { name: 'Handover' });
  assert.equal((await A.as.manager!.call('GET', `/api/clients/${c.id}`)).status, 200);
  assert.equal((await A.as.partner!.call('PATCH', `/api/clients/${c.id}`, { primary_manager_id: A.ids.manager2 })).status, 403);
  await A.as.principal!.patch(`/api/clients/${c.id}`, { primary_manager_id: A.ids.manager2 });
  assert.equal((await A.as.manager!.call('GET', `/api/clients/${c.id}`)).status, 404);
  assert.ok((await A.as.manager2!.get(`/api/work?group=${c.id}`)).rows.every((r: any) => r.reviewer_id === A.ids.manager2));
  const after = await A.as.partner!.get(`/api/clients/${c.id}`);
  assert.equal(after.group.default_preparer_id, A.ids.article); // a one-field edit leaves the rest alone
});

test('the audit log records reads and writes, holds no client values, and exposes tampering', async () => {
  const p = A.as.principal!;
  await A.as.partner!.get(`/api/clients/${a.id}`);
  const log = await p.get(`/api/audit?group=${a.id}`);
  assert.ok(log.some((l: any) => l.action === 'read' && l.actor === 'partner'));
  const pan = a.client.entities[0].pan;
  assert.ok(!JSON.stringify(await p.get('/api/audit')).includes(pan));
  assert.equal((await p.get('/api/audit/verify')).broken_at, null);
  await assert.rejects(tx({ firmId: A.firmId, userId: p.id }, (t) => t.q(`update audit_log set action='x'`)), { code: '42501' });
  await assert.rejects(owner.query(`delete from audit_log`), { code: 'CA409' });
  await assert.rejects(tx({ firmId: A.firmId, userId: p.id }, (t) => t.q(`update review_events set comments='x'`)), { code: '42501' });
  // Someone with full control of the database disables the trigger and edits one line.
  const c = await owner.connect();
  await c.query('alter table audit_log disable trigger append_only');
  const victim = (await c.query(`select l.id, l.ip, c.seq from audit_log l join audit_chain c on c.entry_id = l.id where l.firm_id=$1 and l.action='read' order by l.id limit 1`, [A.firmId])).rows[0];
  await c.query(`update audit_log set ip='6.6.6.6' where id=$1`, [victim.id]);
  assert.equal((await p.get('/api/audit/verify')).broken_at, Number(victim.seq));
  await c.query('update audit_log set ip=$2 where id=$1', [victim.id, victim.ip]);
  await c.query('alter table audit_log enable trigger append_only');
  c.release();
  assert.equal((await p.get('/api/audit/verify')).broken_at, null);
});

test('concurrent writers keep one unbroken audit chain', async () => {
  await Promise.all(Array.from({ length: 25 }, (_, i) => A.as.partner!.post(`/api/clients/${a.id}/contacts`, { name: `Contact ${i}` })));
  const v = await A.as.principal!.get('/api/audit/verify');
  assert.equal(v.broken_at, null);
});

test('someone who leaves loses access at once and leaves nothing without an owner', async () => {
  const c = await newClient(A, { name: 'Leaver', preparer_id: A.ids.article2 });
  const r = await A.as.principal!.post(`/api/users/${A.ids.article2}/leave`, { hand_to: A.ids.article });
  assert.ok(r.tasks_moved > 0);
  assert.equal((await A.as.article2!.call('GET', '/api/me')).status, 401);
  assert.equal((await new Client().call('POST', '/api/login', { email: 'article2@alpha.test', password: 'correct horse battery' })).status, 401);
  assert.ok((await A.as.partner!.get(`/api/work?group=${c.id}`)).rows.every((w: any) => w.assigned_to === A.ids.article));
  assert.equal((await A.as.principal!.call('POST', `/api/users/${A.ids.partner}/leave`, { hand_to: A.ids.manager })).status, 422);
});

test('two-step sign-in: enrol, verify, no reuse of a code, no way round it', async () => {
  await owner.query('update firms set mfa_required=true where id=$1', [B.firmId]);
  const c = new Client();
  const login = { email: 'partner@beta.test', password: 'correct horse battery' };
  assert.equal((await c.post('/api/login', login)).next, 'enrol');
  assert.equal((await c.call('GET', '/api/clients')).status, 401);
  const { secret } = await c.post('/api/mfa/enrol');
  assert.equal((await c.call('POST', '/api/mfa/verify', { code: '000000' })).status, 401);
  const code = totp(secret, Math.floor(Date.now() / 30000));
  await c.post('/api/mfa/verify', { code });
  assert.equal((await c.call('GET', '/api/clients')).status, 200);
  const d = new Client();
  assert.equal((await d.post('/api/login', login)).next, 'code');
  assert.equal((await d.call('POST', '/api/mfa/verify', { code })).status, 401);
  assert.equal((await d.call('POST', '/api/mfa/enrol')).status, 409);
  assert.equal(totp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 1), '287082'); // RFC 6238, T=59s
  assert.equal(checkTotp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', '287082', 0, 59000), 1);
  const list = await c.get('/api/sessions');
  await c.post(`/api/sessions/${list.find((s: any) => s.id).id}/revoke`);
});

test('repeated wrong passwords lock the account, and a forged cross-site request is refused', async () => {
  const c = new Client();
  for (let i = 0; i < 8; i++) assert.equal((await c.call('POST', '/api/login', { email: 'desk@beta.test', password: 'nope' })).status, 401);
  const r = await c.call('POST', '/api/login', { email: 'desk@beta.test', password: 'correct horse battery' });
  assert.match(r.body.error, /15 minutes/);
  const x = await app.inject({ method: 'POST', url: '/api/logout', headers: { cookie: A.as.principal!.cookie } });
  assert.equal(x.statusCode, 403);
});

test('setup links work once', async () => {
  const { id, setup_link } = await A.as.principal!.post('/api/users', { name: 'New Person', email: 'new@alpha.test', roles: ['article'] });
  const token = setup_link.split('#')[1];
  assert.equal((await new Client().call('POST', '/api/setup', { token, password: 'short' })).status, 422);
  await new Client().post('/api/setup', { token, password: 'a long enough one' });
  assert.equal((await new Client().call('POST', '/api/setup', { token, password: 'a long enough one' })).status, 410);
  assert.equal((await new Client().post('/api/login', { email: 'NEW@alpha.test', password: 'a long enough one' })).next, 'done');
  assert.ok(id && TODAY);
});
