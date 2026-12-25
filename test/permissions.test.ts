import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Client, close, entity, gstin, newClient, newFirm, owner, pan, tx, type Firm } from './helpers.ts';

const { runBulk } = await import('../server/bulk.ts');
let F: Firm;
let c: Awaited<ReturnType<typeof newClient>>;
before(async () => {
  F = await newFirm('perm');
  c = await newClient(F, { name: 'First client' });
});
after(close);
const jobs = () => runBulk(F.firmId, () => false);
const set = (who: string, overrides: Record<string, boolean>) => F.as.principal!.patch(`/api/users/${F.ids[who]}`, { overrides });

test('a firm can have many admins, and each one can do everything', async () => {
  await F.as.principal!.patch(`/api/users/${F.ids.desk}`, { roles: ['principal'] });
  await set('desk', { see_all_clients: false, fees: false, share_clients: false }); // switches do not hold an admin back
  const second = F.as.desk!;
  const me = await second.get('/api/me');
  assert.equal(me.user.perms.length, 10);
  for (const url of ['/api/morning', '/api/invoices', '/api/wip', '/api/users', '/api/audit', '/api/intakes', '/api/rules', '/api/load', '/api/firm', `/api/clients/${c.id}`, `/api/clients/${c.id}/export`]) assert.equal((await second.call('GET', url)).status, 200, url);
  assert.equal((await second.call('POST', `/api/clients/${c.id}/access`, { user_id: F.ids.principal, mode: 'deny', reason: 'x' })).status, 422); // nor can one admin shut another out of a client
  // An admin can bring in another, and can step them down again, but cannot leave the firm without one.
  await second.patch(`/api/users/${F.ids.manager2}`, { roles: ['principal'] });
  assert.equal((await F.as.manager2!.call('GET', '/api/users')).status, 200);
  await second.patch(`/api/users/${F.ids.manager2}`, { roles: ['manager'] });
  assert.equal((await F.as.manager2!.call('GET', '/api/users')).status, 403);
  assert.equal((await second.call('PATCH', `/api/users/${second.id}`, { roles: ['admin'] })).status, 409);
  await F.as.principal!.patch(`/api/users/${F.ids.desk}`, { roles: ['admin'], overrides: {} });
});

test('only an admin changes what a CA may do, at the server and at the database', async () => {
  const ca = F.as.partner!;
  for (const [m, url, body] of [
    ['PATCH', `/api/users/${ca.id}`, { overrides: { see_all_clients: true } }], ['PATCH', `/api/users/${ca.id}`, { roles: ['principal'] }],
    ['POST', '/api/users', { name: 'x', email: 'x@perm.test', roles: ['principal'] }], ['PATCH', '/api/firm', { restrict_partners: false }],
    ['PATCH', `/api/clients/${c.id}`, { primary_partner_id: F.ids.partner2 }], ['POST', '/api/clients/allocate', { ids: [c.id], team: { primary_partner_id: F.ids.partner2 } }],
  ] as const) assert.equal((await ca.call(m, url, body)).status, 403, `${m} ${url} ${JSON.stringify(body)}`);
  const as = { firmId: F.firmId, userId: ca.id };
  for (const sql of [
    `update users set overrides='{"see_all_clients":true}' where id='${ca.id}'`, `update users set roles='{principal}' where id='${ca.id}'`, `update users set status='left' where id='${F.ids.principal}'`,
    `insert into users (id, firm_id, name, email, roles) values (gen_random_uuid(), '${F.firmId}', 'x', 'y@perm.test', '{principal}')`,
    `update client_groups set primary_partner_id='${F.ids.partner2}' where id='${c.id}'`, `insert into access_grants (id, firm_id, client_group_id, user_id, mode, reason, granted_by) values (gen_random_uuid(), '${F.firmId}', '${c.id}', '${F.ids.partner2}', 'allow', 'x', '${ca.id}')`,
  ]) await assert.rejects(tx(as, (t) => t.q(sql)), { code: 'CA403' }, sql);
  await assert.rejects(tx({ firmId: F.firmId, userId: F.ids.principal }, (t) => t.q(`update firms set status='suspended'`)), { code: 'CA403' });
  await assert.rejects(tx(as, (t) => t.q(`update work set assigned_to='${ca.id}'`)), { code: '42501' }); // the summary table is written only by the database itself
});

test('each permission can be switched off and on for one person, and takes effect at once', async () => {
  const ca = F.as.partner!;
  const w = c.work.find((x) => x.task_id);
  const tries: [string, string, string, unknown][] = [
    ['fees', 'GET', '/api/invoices', undefined], ['add_clients', 'GET', '/api/intakes', undefined], ['edit_clients', 'PATCH', `/api/clients/${c.id}`, { name: 'First client' }],
    ['assign_work', 'POST', '/api/tasks/assign', { ids: [w.task_id], priority: 1 }], ['message_clients', 'POST', `/api/clients/${c.id}/link`, {}], ['export', 'GET', `/api/clients/${c.id}/export`, undefined],
  ];
  for (const [perm, m, url, body] of tries) {
    assert.equal((await ca.call(m, url, body)).status, 200, `${perm} by default`);
    await set('partner', { [perm]: false });
    const r = await ca.call(m, url, body);
    assert.equal(r.status, 403, `${perm} off`);
    assert.match(r.body.error, /An administrator has not given you permission/);
    await set('partner', {});
    assert.equal((await ca.call(m, url, body)).status, 200, `${perm} back`);
  }
  await set('partner', { fees: false });
  assert.equal((await ca.get(`/api/clients/${c.id}`)).fees, null);
  await tx({ firmId: F.firmId, userId: ca.id }, async (t) => assert.equal((await t.one('select count(*)::int n from fee_arrangements'))!.n, 0));
  await set('partner', {});
  // And given to someone whose role does not carry it.
  await set('partner2', { share_clients: true, see_all_clients: true });
  assert.equal((await F.as.partner2!.call('GET', `/api/clients/${c.id}`)).status, 200);
  assert.equal((await F.as.partner2!.call('POST', `/api/clients/${c.id}/access`, { user_id: F.ids.manager2, mode: 'allow', reason: 'Audit season' })).status, 200);
  await F.as.partner2!.post(`/api/clients/${c.id}/access`, { user_id: F.ids.manager2, mode: 'none', reason: 'Done' });
  await set('partner2', {});
  assert.equal((await F.as.partner2!.call('GET', `/api/clients/${c.id}`)).status, 404);
});

test('review goes only to people allowed to approve', async () => {
  const w = c.work.find((x) => x.task_id);
  const r = await F.as.principal!.call('POST', '/api/tasks/assign', { ids: [w.task_id], reviewer_id: F.ids.article2 });
  assert.equal(r.status, 422);
  assert.match(r.body.error, /article2 does not have permission to review/);
  await set('article2', { approve_work: true });
  assert.equal((await F.as.principal!.call('POST', '/api/tasks/assign', { ids: [w.task_id], reviewer_id: F.ids.article2 })).status, 200);
  await F.as.principal!.post('/api/tasks/assign', { ids: [w.task_id], reviewer_id: F.ids.manager });
  await set('article2', {});
});

test('the status board adds up, and every number opens the list it counts', async () => {
  const range = 'from=2026-12-01&to=2027-02-28';
  for (const who of ['principal', 'partner', 'manager']) for (const by of ['type', 'assignee', 'partner', 'manager']) {
    const { rows } = await F.as[who]!.get(`/api/board?by=${by}&${range}`);
    assert.ok(rows.length);
    for (const r of rows) {
      const stages = ['held', 'not_started', 'in_progress', 'blocked', 'in_review', 'to_sign', 'approved', 'unverified', 'done'];
      assert.equal(stages.reduce((n, s) => n + r[s], 0), r.total);
      for (const s of stages.filter((x) => r[x])) assert.equal((await F.as[who]!.get(`/api/work?slice=all&stage=${s}&${range}&${by}=${r.id ?? 'none'}`)).total, r[s], `${who} ${by} ${s}`);
    }
  }
});

test('an admin allocates many clients at once: work and access move together, and the job can be repeated', async () => {
  const names = Array.from({ length: 4 }, (_, i) => `Bulk ${i}`);
  for (const name of names) await newClient(F, { name });
  const seen = async (who: string) => (await F.as[who]!.get('/api/clients?q=Bulk')).total;
  assert.deepEqual([await seen('partner'), await seen('partner2')], [4, 0]);
  const r = await F.as.principal!.post('/api/clients/allocate', { filter: { q: 'Bulk' }, team: { primary_partner_id: F.ids.partner2, primary_manager_id: F.ids.manager2, default_preparer_id: F.ids.article2 } });
  assert.equal(r.changed, 4);
  assert.deepEqual([await seen('partner'), await seen('manager'), await seen('article'), await seen('partner2'), await seen('manager2'), await seen('article2')], [0, 0, 0, 4, 4, 4]);
  const { rows } = await F.as.principal!.get('/api/work?q=Bulk&slice=open&limit=500');
  assert.ok(rows.length && rows.every((w: any) => !w.task_id || (w.assigned_to === F.ids.article2 && w.reviewer_id === F.ids.manager2)));
  // One person given many clients, then blocked from one of them: the block wins.
  const ids = rows.map((w: any) => w.client_group_id).filter((x: string, i: number, a: string[]) => a.indexOf(x) === i);
  await F.as.principal!.post('/api/clients/allocate', { ids, access: { user_id: F.ids.partner, mode: 'allow', reason: 'Covering' } });
  assert.equal(await seen('partner'), 4);
  await F.as.principal!.post(`/api/clients/${ids[0]}/access`, { user_id: F.ids.partner, mode: 'deny', reason: 'Conflict' });
  assert.equal(await seen('partner'), 3);
  const task = rows.find((w: any) => w.client_group_id === ids[0] && w.task_id);
  assert.equal((await F.as.principal!.call('POST', '/api/tasks/assign', { ids: [task.task_id], assigned_to: F.ids.partner })).status, 409);
  await F.as.principal!.post('/api/clients/allocate', { ids, access: { user_id: F.ids.partner, mode: 'none', reason: 'Back' } });
});

test('assigning everything a filter matches reaches only what the person asking can see', async () => {
  const run = async (who: string, to: string) => {
    const r = await F.as[who]!.post('/api/work/assign-all', { filter: { slice: 'open' }, patch: { assigned_to: F.ids[to] } });
    await jobs();
    return (await F.as[who]!.get('/api/jobs')).find((j: any) => j.id === r.job);
  };
  const owned = async (id: string) => (await owner.query(`select count(*)::int n from tasks t join client_groups g on g.id = t.client_group_id where t.assigned_to=$1 and g.primary_manager_id=$2 and t.status='not_started'`, [id, F.ids.manager2])).rows[0].n;
  const before = await owned(F.ids.article2!);
  assert.ok(before > 0);
  const j = await run('manager', 'article'); // manager runs First client only
  assert.equal(j.state, 'done');
  assert.ok(j.total > 0 && j.done === j.total);
  assert.equal(await owned(F.ids.article2!), before); // the other manager's clients were not touched
  // A permission taken away after the job was queued stops it.
  const { job } = await F.as.manager!.post('/api/work/assign-all', { filter: { slice: 'open' }, patch: { assigned_to: F.ids.article2 } });
  await set('manager', { assign_work: false });
  await jobs();
  const stopped = (await owner.query('select state, done, error from bulk_jobs where id=$1', [job])).rows[0];
  assert.deepEqual([stopped.state, stopped.done], ['failed', 0]);
  assert.match(stopped.error, /no longer has permission/);
  await set('manager', {});
  assert.ok(!(await F.as.manager2!.get('/api/jobs')).some((x: any) => x.id === job)); // jobs are private to whoever started them, and to admins
});

test('a large tracker is imported in the background, resumes after a stop, and imports nothing twice', async () => {
  const rows = ['Name,PAN,GSTIN'];
  for (let i = 0; i < 1600; i++) { const p = pan(); rows.push(`Tracker ${i},${i === 7 ? 'WRONG' : p},${i % 8 === 0 && i !== 7 ? await gstin(p) : ''}`); }
  const up = await F.as.partner!.ok('POST', '/api/import?filename=big.csv', Buffer.from(rows.join('\n')) as any, { 'content-type': 'application/x-tracker' });
  assert.equal(up.rows, 1600);
  const body = { header: up.header, mapping: up.mapping, partner_id: F.ids.partner, manager_id: F.ids.manager, state: 'Maharashtra', track_from: '2027-01-01', letters_on_record: true, authorisations_on_record: true };
  const dry = await F.as.partner!.post(`/api/import/${up.id}/run`, { ...body, dry_run: true });
  assert.deepEqual([dry.large.clients, dry.large.tried, dry.rows.filter((r: any) => !r.ok).length], [1599, 200, 1]);
  const { job } = await F.as.partner!.post(`/api/import/${up.id}/run`, { ...body, dry_run: false });
  assert.equal((await F.as.partner!.call('POST', `/api/import/${up.id}/run`, { ...body, dry_run: false })).status, 409);
  let asked = 0;
  await runBulk(F.firmId, () => ++asked > 4); // the server is told to stop after a few batches
  const half = (await owner.query('select state, done from bulk_jobs where id=$1', [job])).rows[0];
  assert.equal(half.state, 'queued');
  assert.ok(half.done > 0 && half.done < 1599);
  await jobs();
  const j = (await F.as.partner!.get('/api/jobs')).find((x: any) => x.id === job);
  assert.deepEqual([j.state, j.done, j.result.clients, j.result.left_out], ['done', 1599, 1599, 1]);
  const page = await F.as.partner!.get('/api/clients?q=Tracker&limit=50&offset=1580');
  assert.deepEqual([page.total, page.rows.length], [1599, 19]);
  // Now the firm is large enough that a change to every client runs in the background too.
  const x = await F.as.principal!.post('/api/extensions', { rule_codes: ['GSTR3B_M'], period_key: '2026-12', new_due_date: '2027-01-27', reason: 'Portal outage', notification_ref: 'N 1/2027' });
  assert.ok(x.job);
  await jobs();
  const moved = await F.as.principal!.get('/api/work?type=GSTR-3B&slice=all&from=2027-01-27&to=2027-01-27');
  assert.ok(moved.total >= 200);
  assert.ok(moved.rows.every((w: any) => w.extended && w.period_key === '2026-12'));
  // The summary the lists are built from equals the records themselves.
  const { rows: [d] } = await owner.query(`select (select count(*) from tasks t where t.status<>'cancelled' and t.obligation_id is null) + (select count(*) from obligations o where o.status<>'cancelled') = (select count(*) from work) same,
      (select count(*)::int from work w join tasks t on t.id=w.task_id where (w.status, w.due_on, w.assigned_to, w.reviewer_id) is distinct from (t.status, t.due_on, t.assigned_to, t.reviewer_id)) differ`);
  assert.deepEqual([d.same, d.differ], [true, 0]);
});

test('importing or adding a client never reveals who already holds that PAN', async () => {
  const p = pan();
  await newClient(F, { name: 'Secret holdings', partner_id: F.ids.partner2, manager_id: F.ids.manager2 }, { entities: [await entity({ pan: p, legal_name: 'Secret Holdings', registrations: [], services: ['itr'] })] });
  const { id } = await F.as.partner!.post('/api/intakes', { name: 'Probe', source: 'other', partner_id: F.ids.partner, manager_id: F.ids.manager, details: { entities: [await entity({ pan: p, registrations: [] })] } });
  const r = await F.as.partner!.call('POST', `/api/intakes/${id}/convert`, {});
  assert.equal(r.status, 409);
  assert.ok(!JSON.stringify(r.body).includes('Secret'));
});

test('a suspended firm is shut out completely and comes back intact', async () => {
  const G = await newFirm('susp');
  const g = await newClient(G, { name: 'Theirs' });
  const { url } = await G.as.principal!.post(`/api/clients/${g.id}/link`);
  const token = url.split('/u/')[1];
  await owner.query(`update firms set status='suspended' where id=$1`, [G.firmId]);
  assert.equal((await G.as.principal!.call('GET', '/api/me')).status, 401);
  assert.equal((await new Client().call('POST', '/api/login', { email: 'principal@susp.test', password: 'correct horse battery' })).status, 401);
  assert.equal((await new Client().call('GET', `/api/public/${token}`)).status, 410);
  assert.ok(!(await owner.query('select all_firm_ids() id')).rows.some((r) => r.id === G.firmId));
  assert.equal((await F.as.principal!.call('GET', '/api/me')).status, 200); // no other firm notices
  await owner.query(`update firms set status='active' where id=$1`, [G.firmId]);
  assert.equal((await G.as.principal!.get('/api/clients')).total, 1);
});
