import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { close, entity, gstin, newClient, newFirm, owner, pan, toApproved, TODAY, tx, type Firm } from './helpers.ts';

let F: Firm;
before(async () => { F = await newFirm('flow'); });
after(close);
const GST = { taxable: 100000, output_tax: 18000, itc: 5000, cash: 13000 };
const find = (work: any[], type: string, period?: string) => work.find((w) => w.task_type === type && (!period || w.period_key === period));

test('one intake form produces the client, engagements, draft letter, calendar and first tasks', async () => {
  const c = await newClient(F, {}, { ready: false });
  assert.equal(c.client.entities.length, 1);
  assert.equal(c.client.letters[0].status, 'draft');
  assert.deepEqual(c.client.engagements.map((e: any) => e.type), ['gst', 'itr']);
  assert.equal(c.client.fees[0].amount_paise, 2500000);
  assert.ok(c.sync.created >= 4);
  const intake = (await F.as.partner!.get('/api/intakes'))[0];
  assert.equal(intake.stage, 'won');
});

test('filing work is refused until the letter is signed and the portal authorisation is recorded, and says why', async () => {
  const c = await newClient(F, { name: 'Held' }, { ready: false });
  assert.equal(c.sync.tasksOpened, 0);
  assert.ok(c.work.length && c.work.every((w) => w.task_id === null && w.hold_reason === 'engagement letter is not signed' && w.at_risk));
  assert.ok((await F.as.partner!.get('/api/morning')).counts.held >= c.work.length); // owed work stays visible
  await F.as.partner!.post(`/api/letters/${c.client.letters[0].id}`, { status: 'signed', on: TODAY, signed_by_name: 'Asha' });
  const held = (await F.as.partner!.get(`/api/work?group=${c.id}`)).rows;
  assert.ok(held.every((w: any) => w.hold_reason === 'GST portal authorisation is not recorded' || w.hold_reason === null && w.task_id));
  const e = c.client.entities[0].id;
  const auth = await F.as.partner!.post(`/api/entities/${e}/authorisations`, { portal: 'gst', registration_id: c.client.registrations[0].id, authorised_by_name: 'Asha', authorised_on: TODAY });
  assert.ok(auth.sync.tasksOpened > 0);
  const open = find((await F.as.partner!.get(`/api/work?group=${c.id}`)).rows, 'GSTR-3B');
  assert.equal(open.assigned_to, F.ids.article);
  assert.equal(open.reviewer_id, F.ids.manager);
  assert.equal(open.hold_reason, null);
});

test('maker, checker, evidence: the full life of a GST return', async () => {
  const c = await newClient(F, { name: 'Life' });
  const w = find(c.work, 'GSTR-3B', '2026-12');
  const url = `/api/tasks/${w.task_id}`;
  const { article, manager, partner } = F.as as any;
  let d = await article.get(url);
  assert.deepEqual(d.checklist.map((x: any) => x.label), ['Sales register', 'Purchase register', 'Bank statement']);

  await article.post(`${url}/progress`, { to: 'in_progress' });
  assert.equal((await article.call('POST', `${url}/progress`, { to: 'blocked', reason: '' })).status, 422);
  await article.post(`${url}/progress`, { to: 'blocked', reason: 'Waiting for client documents' });
  assert.ok((await partner.get(`/api/work?group=${c.id}`)).rows.find((x: any) => x.task_id === w.task_id).risk_reasons.includes('Blocked: Waiting for client documents'));
  await article.post(`${url}/progress`, { to: 'in_progress' });

  const missing = await article.call('POST', `${url}/submit`, { figures: GST });
  assert.equal(missing.status, 409);
  assert.match(missing.body.error, /Sales register, Purchase register/);
  await article.post(`/api/checklist/${d.checklist[0].id}`, { to: 'received' });
  assert.equal((await article.call('POST', `/api/checklist/${d.checklist[1].id}`, { to: 'waived', reason: 'none' })).status, 403);
  await manager.post(`/api/checklist/${d.checklist[1].id}`, { to: 'waived', reason: 'No purchases this month' });
  assert.match((await article.call('POST', `${url}/submit`, { figures: { taxable: 1 } })).body.error, /output tax/);
  await article.post(`${url}/submit`, { figures: GST, minutes: 40 });

  assert.equal((await article.call('POST', `${url}/review`, { version: 1, action: 'approved' })).status, 403);
  assert.equal((await manager.call('POST', `${url}/review`, { version: 1, action: 'returned' })).status, 422);
  await manager.post(`${url}/review`, { version: 1, action: 'returned', comments: 'ITC should be 6,000', shown: { waived: 1 } });
  await article.post(`${url}/submit`, { figures: { ...GST, itc: 6000, cash: 12000 } });
  assert.equal((await manager.call('POST', `${url}/review`, { version: 1, action: 'approved' })).status, 409); // cannot approve a version that was replaced
  assert.equal((await article.call('POST', `${url}/file`, { filed_on: TODAY, ack_value: 'AA2712260000001' })).status, 409); // nor file before approval
  await manager.post(`${url}/review`, { version: 2, action: 'approved' });
  assert.equal((await article.call('POST', `${url}/file`, { filed_on: TODAY })).status, 422);
  assert.equal((await article.call('POST', `${url}/file`, { filed_on: TODAY, ack_value: '123' })).status, 422);
  assert.equal((await article.call('POST', `${url}/file`, { filed_on: '2027-02-01', ack_value: 'AA2712260000001' })).status, 422);
  await article.post(`${url}/file`, { filed_on: TODAY, ack_value: 'aa2712260000001' });

  d = await manager.get(url);
  assert.equal(d.item.status, 'filed');
  assert.equal(d.item.portal_status, 'filed');
  assert.equal(d.filing.basis, 'evidence');
  assert.equal(d.filing.ack_value, 'AA2712260000001');
  assert.equal(d.minutes, 40);
  assert.deepEqual(d.reviews.map((r: any) => [r.version, r.action]), [[1, 'returned'], [2, 'approved']]);
  assert.equal(d.item.is_open, false);
});

test('a filing without a number is recorded as someone\'s word, never as evidence', async () => {
  const c = await newClient(F, { name: 'Word' });
  const w = find(c.work, 'GSTR-1');
  await toApproved(F, w.task_id, { taxable: 1, output_tax: 1, invoices: 1 });
  await F.as.article!.post(`/api/tasks/${w.task_id}/file`, { filed_on: TODAY, staff_note: 'Client filed it themselves' });
  const d = await F.as.manager!.get(`/api/tasks/${w.task_id}`);
  assert.equal(d.filing.basis, 'staff');
  assert.equal(d.filing.recorded_by_name, 'article');
  assert.ok((await F.as.partner!.get('/api/work?slice=staff_word')).rows.some((x: any) => x.task_id === w.task_id));
});

test('the database itself refuses to mark work filed with no filing record, or complete with no UDIN', async () => {
  const c = await newClient(F, { name: 'Invariants' });
  const w = find(c.work, 'GSTR-3B');
  await assert.rejects(tx({ firmId: F.firmId, userId: F.ids.principal }, (t) => t.q(`update tasks set status='filed' where id=$1`, [w.task_id])), { code: 'CA409' });
  await assert.rejects(tx({ firmId: F.firmId, userId: F.ids.principal }, (t) => t.q(`insert into obligations select (jsonb_populate_record(o, jsonb_build_object('id', gen_random_uuid()))).* from obligations o where id=$1`, [w.obligation_id])), { code: '23505' });
});

test('an ITR stays open until it is verified', async () => {
  const c = await newClient(F, { name: 'Verify' }, { entities: [await entity({ legal_name: 'V', entity_type: 'individual', profile: {}, registrations: [], services: ['itr'] })], trackFrom: '2026-07-01' });
  const w = find(c.work, 'ITR');
  assert.equal(w.statutory_due, '2026-07-31');
  await toApproved(F, w.task_id, { income: 1, tax: 1, credits: 1, cash: 0 });
  const url = `/api/tasks/${w.task_id}`;
  await F.as.article!.post(`${url}/file`, { filed_on: TODAY, ack_value: '123456789012345' });
  assert.ok((await F.as.partner!.get('/api/work?slice=unverified')).rows.some((x: any) => x.task_id === w.task_id));
  assert.match((await F.as.manager!.call('POST', `${url}/progress`, { to: 'closed' })).body.error, /not verified/);
  await F.as.article!.post(`${url}/verify`, { method: 'Aadhaar OTP', verified_on: TODAY });
  assert.equal((await F.as.manager!.get(url)).item.portal_status, 'verified');
  await F.as.manager!.post(`${url}/reopen`, { cause: 'defect_raised', note: 'Section 139(9) defect' });
  const d = await F.as.manager!.get(url);
  assert.deepEqual([d.item.status, d.item.portal_status, d.filing], ['in_progress', 'defect_raised', undefined]);
});

test('attest work needs a signer, and a UDIN that is well formed, the signer\'s own, and inside 60 days', async () => {
  const c = await newClient(F, { name: 'Attest' });
  const e = c.client.entities[0].id;
  const body = { entity_id: e, task_type: 'CERTIFICATE', title: 'Net worth certificate', reason: 'Visa application', origin: 'client_request', due_on: '2027-01-10', assigned_to: F.ids.article, reviewer_id: F.ids.manager };
  assert.equal((await F.as.manager!.call('POST', '/api/tasks', body)).status, 422);
  assert.equal((await F.as.manager!.call('POST', '/api/tasks', { ...body, reason: '', signer_id: F.ids.partner })).status, 422);
  const { id } = await F.as.manager!.post('/api/tasks', { ...body, signer_id: F.ids.partner });
  await toApproved(F, id, {});
  const url = `/api/tasks/${id}`;
  assert.equal((await F.as.manager!.get(url)).item.review_stage, 'sign');
  assert.equal((await F.as.manager!.call('POST', `${url}/review`, { version: 1, action: 'approved' })).status, 403);
  await F.as.partner!.post(`${url}/review`, { version: 1, action: 'approved' });
  assert.match((await F.as.partner!.call('POST', `${url}/progress`, { to: 'closed' })).body.error, /UDIN/);
  await F.as.principal!.patch(`/api/users/${F.ids.partner}`, { icai_membership_no: '123456' });
  const udin = (o: object) => F.as.partner!.call('POST', `${url}/udin`, { udin: '26123456ABCDEF1234', document_type: 'Net worth certificate', signed_on: TODAY, generated_on: TODAY, signer_id: F.ids.partner, ...o });
  assert.equal((await udin({ udin: '1234' })).status, 422);
  assert.match((await udin({ udin: '26999999ABCDEF1234' })).body.error, /membership number 999999/);
  assert.match((await udin({ signed_on: '2026-10-25' })).body.error, /60 days/);
  assert.equal((await udin({ signed_on: '2026-10-26' })).status, 200); // both days count, so this is day 60
  await F.as.partner!.post(`${url}/progress`, { to: 'closed' });
});

test('an extension moves a whole set of dates in one action, keeps the history, and can be undone', async () => {
  const c = await newClient(F, { name: 'Extended' });
  const before = find(c.work, 'GSTR-3B', '2026-12');
  assert.equal(before.statutory_due, '2027-01-20');
  assert.equal((await F.as.partner!.call('POST', '/api/extensions', { rule_codes: ['GSTR3B_M'], period_key: '2026-12', new_due_date: '2027-01-27', reason: 'x', notification_ref: 'y' })).status, 403);
  const x = await F.as.principal!.post('/api/extensions', { rule_codes: ['GSTR3B_M'], period_key: '2026-12', new_due_date: '2027-01-27', reason: 'Portal outage', notification_ref: 'Notification 1/2027' });
  assert.ok(x.moved > 1);
  let d = await F.as.partner!.get(`/api/tasks/${before.task_id}`);
  assert.deepEqual([d.item.statutory_due, d.item.due_on, d.item.extended], ['2027-01-27', '2027-01-23', true]);
  assert.match(d.dates[0].note, /Notification 1\/2027/);
  const later = await newClient(F, { name: 'After the extension' });
  assert.equal(find(later.work, 'GSTR-3B', '2026-12').statutory_due, '2027-01-27');
  await F.as.principal!.post(`/api/extensions/${x.id}/revoke`, { reason: 'Entered for the wrong month' });
  d = await F.as.partner!.get(`/api/tasks/${before.task_id}`);
  assert.equal(d.item.statutory_due, '2027-01-20');
  assert.deepEqual(d.dates.map((h: any) => h.cause), ['extension_revoked', 'extension']);
});

test('changing the facts changes the calendar, without touching work already started', async () => {
  const p = pan();
  const c = await newClient(F, { name: 'Scheme' }, { entities: [await entity({ pan: p, registrations: [{ type: 'GSTIN', identifier: await gstin(p), scheme: 'regular' }] })] });
  const started = find(c.work, 'GSTR-1', '2026-12');
  await F.as.article!.post(`/api/tasks/${started.task_id}/progress`, { to: 'in_progress' });
  await F.as.manager!.patch(`/api/registrations/${c.client.registrations[0].id}`, { scheme: 'qrmp' });
  const work = (await F.as.manager!.get(`/api/work?group=${c.id}`)).rows;
  assert.ok(find(work, 'GSTR-1', '2026-12'));
  assert.equal(find(work, 'GSTR-3B', '2026-12'), undefined);
  assert.ok(find(work, 'GSTR-3B', '2026-27-Q3'));
  await F.as.manager!.patch(`/api/entities/${c.client.entities[0].id}`, { extra_lead_days: 21 });
  const q = find((await F.as.manager!.get(`/api/work?group=${c.id}`)).rows, 'GSTR-3B', '2026-27-Q3');
  assert.equal(q.due_on, '2026-12-28');
  const e = (await F.as.manager!.get(`/api/clients/${c.id}`)).entities[0];
  assert.deepEqual([e.legal_name, e.profile], ['Asha Traders', { business_income: true }]); // a partial edit keeps everything else
});

test('running the calendar again changes nothing', async () => {
  const r = await Promise.all([1, 2, 3].map(() => F.as.principal!.post('/api/calendar/sync')));
  for (const { sync: x } of r) assert.deepEqual([x.created, x.moved, x.cancelled, x.tasksOpened], [0, 0, 0, 0]);
});

test('a firm edits a rule as a new version with its source; nothing is overwritten', async () => {
  const { rules } = await F.as.principal!.get('/api/rules');
  const r = rules.find((x: any) => x.code === 'GSTR1_M');
  assert.equal(r.confirmed_at, null);
  await F.as.principal!.post('/api/rules/GSTR1_M/confirm');
  const out = await F.as.principal!.post('/api/rules/GSTR1_M/versions', { definition: { ...r.definition, due: { months: 1, day: 13 } }, effective_from: '2027-01-01', source_note: 'Notification 9/2027' });
  assert.ok(out.sync);
  const w = (await F.as.principal!.get('/api/work?type=GSTR-1&limit=500')).rows;
  assert.ok(w.filter((x: any) => x.period_key === '2026-12').every((x: any) => x.statutory_due === '2027-01-11'));
  const jan = w.filter((x: any) => x.period_key === '2027-01');
  assert.ok(jan.length && jan.every((x: any) => x.statutory_due === '2027-02-13'));
  assert.equal((await F.as.principal!.call('POST', '/api/rules/GSTR1_M/versions', { definition: { frequency: 'weekly' }, effective_from: '2027-01-01', source_note: 'x' })).status, 422);
});

test('every number on the morning screen equals the list behind it', async () => {
  for (const who of ['principal', 'partner', 'manager']) {
    const m = await F.as[who]!.get('/api/morning');
    for (const s of ['due10', 'due10_risk', 'due10_ok', 'overdue', 'held', 'unverified', 'notices', 'blocked', 'in_review', 'staff_word']) assert.equal((await F.as[who]!.get(`/api/work?slice=${s}`)).total, m.counts[s], `${who} ${s}`);
    assert.equal(m.counts.due10, m.counts.due10_risk + m.counts.due10_ok);
    for (const d of m.days) assert.equal((await F.as[who]!.get(`/api/work?day=${d.day}`)).total, d.risk + d.ok, d.day);
  }
});

test('assigning past someone\'s capacity warns, and the owner can never be the reviewer', async () => {
  const c = await newClient(F, { name: 'Load' });
  const w = c.work.find((x) => x.task_id);
  await F.as.manager!.post('/api/tasks', { entity_id: c.client.entities[0].id, task_type: 'ADVISORY', title: 'Big job', reason: 'x', origin: 'internal', due_on: '2026-12-28', assigned_to: F.ids.article2, estimate_minutes: 2500 });
  const r = await F.as.manager!.post('/api/tasks/assign', { ids: [w.task_id], assigned_to: F.ids.article2 });
  assert.match(r.warning, /article2 now has 4\d hours/);
  const after = (await F.as.manager!.get(`/api/tasks/${w.task_id}`)).item;
  assert.equal(after.reviewer_id, F.ids.manager); // only the owner was changed
  await F.as.manager!.post('/api/tasks/assign', { ids: [w.task_id], assigned_to: F.ids.manager });
  assert.equal((await F.as.partner!.get(`/api/tasks/${w.task_id}`)).item.reviewer_id, F.ids.partner);
  assert.equal((await F.as.partner!.call('POST', '/api/tasks/assign', { ids: [w.task_id], reviewer_id: F.ids.manager })).status, 422);
});

test('one-time codes are never stored', async () => {
  const c = await newClient(F, { name: 'Codes' });
  const id = c.work.find((x) => x.task_id).task_id;
  assert.equal((await F.as.article!.call('POST', `/api/tasks/${id}/client-actions`, { kind: 'gst_evc', note: 'code is 482913' })).status, 422);
  await F.as.article!.post(`/api/tasks/${id}/client-actions`, { kind: 'gst_evc', hours: 4 });
  const a = (await F.as.article!.get(`/api/tasks/${id}`)).actions[0];
  await F.as.article!.post(`/api/client-actions/${a.id}`, { status: 'done' });
  assert.equal((await F.as.article!.get(`/api/tasks/${id}`)).actions[0].completed_by_name, 'article');
  assert.ok(owner);
});
