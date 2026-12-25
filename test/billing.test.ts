import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { close, entity, newClient, newFirm, toApproved, TODAY, tx, type Firm } from './helpers.ts';
import { runBulk } from '../server/bulk.ts';
import { findAcks } from '../server/domain/identifiers.ts';
import { feeOf } from '../server/domain/import.ts';

let F: Firm;
before(async () => { F = await newFirm('bills'); });
after(close);
const fee = (id: string, basis: string, amount_paise: number, starts_on = '2026-04-01', description = 'Retainer') => F.as.desk!.post(`/api/clients/${id}/fees`, { description, basis, amount_paise, starts_on });
const finish = async () => { for (let i = 0; i < 200; i++) { await runBulk(F.firmId, () => false); const [j] = await F.as.principal!.get('/api/jobs'); if (['done', 'failed'].includes(j.state)) return j; await new Promise((r) => setTimeout(r, 25)); } throw new Error('job did not finish'); };
const dates = { issued_on: TODAY, due_on: '2027-01-20' };

test('one run bills every client once for the period, in one invoice each, and issues them in one series', async () => {
  const desk = F.as.desk!;
  const a = await newClient(F, { name: 'Monthly A', quoted_fee_paise: null });
  const b = await newClient(F, { name: 'Monthly B', quoted_fee_paise: null }, { entities: [await entity({ state: 'Gujarat', registrations: [] })] });
  const c = await newClient(F, { name: 'Ended C', quoted_fee_paise: null });
  await fee(a.id, 'monthly', 500000); await fee(a.id, 'monthly', 250000, '2026-04-01', 'Payroll');
  await fee(b.id, 'monthly', 300000);
  const old = await fee(c.id, 'monthly', 900000);
  await desk.post(`/api/fees/${old.id}/end`, { ends_on: '2026-10-31' });
  const look = await desk.get('/api/billing/run?basis=monthly&period=2026-12');
  assert.deepEqual([look.clients, look.fees, look.amount_paise], [2, 3, 1050000]);
  assert.equal((await desk.get('/api/billing/run?basis=monthly&period=2026-10')).clients, 3);
  assert.equal((await desk.call('GET', '/api/billing/run?basis=monthly&period=2026-13')).status, 422);

  await desk.post('/api/billing/run', { basis: 'monthly', period: '2026-12', ...dates });
  assert.equal((await finish()).result.invoices, 2);
  const { rows } = await desk.get('/api/invoices?status=draft');
  const ia = rows.find((r: any) => r.group_name === 'Monthly A');
  const ib = rows.find((r: any) => r.group_name === 'Monthly B');
  assert.deepEqual(ia.lines.map((l: any) => [l.description, l.amount_paise]), [['Payroll, Dec 2026', 250000], ['Retainer, Dec 2026', 500000]]);
  assert.deepEqual([ia.cgst_paise, ia.sgst_paise, ia.igst_paise, ia.total_paise], [67500, 67500, 0, 885000]);
  assert.deepEqual([ib.igst_paise, ib.total_paise], [54000, 354000]);

  // The same month again finds nothing, however it is asked.
  assert.equal((await desk.get('/api/billing/run?basis=monthly&period=2026-12')).clients, 0);
  assert.equal((await desk.call('POST', '/api/billing/run', { basis: 'monthly', period: '2026-12', ...dates })).status, 422);
  // Cancelling frees the period to be billed again.
  await desk.post(`/api/invoices/${ib.id}/cancel`, { reason: 'Wrong amount' });
  assert.equal((await desk.get('/api/billing/run?basis=monthly&period=2026-12')).clients, 1);
  await desk.post('/api/billing/run', { basis: 'monthly', period: '2026-12', ...dates });
  await finish();

  assert.equal((await desk.call('POST', '/api/billing/issue', { expect: 5 })).status, 409); // someone added or issued one meanwhile
  await desk.post('/api/billing/issue', { expect: 2, tell: true });
  const j = await finish();
  assert.deepEqual(j.result, { invoices: 2, told: 2, no_contact: 0 });
  const sent = (await desk.get('/api/invoices?status=sent')).rows;
  assert.deepEqual(sent.map((r: any) => r.number).sort(), ['2026-27/0001', '2026-27/0002']);
  const told = await desk.get('/api/messages?q=Payroll');
  assert.equal(told.length, 1);
  assert.match(told[0].body, /Invoice 2026-27\/000\d for Asha Traders:[\s\S]*Payroll, Dec 2026: Rs 2,500\.00[\s\S]*Rs 8,850\.00, due on 20 January 2027/);
});

test('two people pressing the button together still bill each client once', async () => {
  const c = await newClient(F, { name: 'Yearly', quoted_fee_paise: null });
  await fee(c.id, 'annual', 1200000);
  const body = { basis: 'annual', period: '2026-27', ...dates };
  await Promise.all([F.as.desk!.post('/api/billing/run', body), F.as.principal!.post('/api/billing/run', body)]);
  await Promise.all([runBulk(F.firmId, () => false), runBulk(F.firmId, () => false)]);
  await finish();
  const n = await tx({ firmId: F.firmId, system: true }, async (t) => (await t.one(`select count(*)::int n from invoices where client_group_id=$1 and status='draft'`, [c.id]))!.n);
  assert.equal(n, 1);
});

test('fees per filing are charged for each filing made in the month', async () => {
  const c = await newClient(F, { name: 'Per return', quoted_fee_paise: null });
  await fee(c.id, 'per_filing', 50000, '2026-04-01', 'Return');
  const k = c.work.find((w: any) => w.task_type === 'GSTR-3B' && w.task_id);
  const figures = Object.fromEntries((await F.as.article!.get(`/api/tasks/${k.task_id}`)).template.figures.map((f: any) => [f.key, 1]));
  await toApproved(F, k.task_id, figures);
  assert.equal((await F.as.desk!.get('/api/billing/run?basis=per_filing&period=2026-12')).fees, 0);
  await F.as.manager!.post(`/api/tasks/${k.task_id}/file`, { filed_on: TODAY, ack_value: 'AA271226000001A' });
  assert.equal((await F.as.desk!.get('/api/billing/run?basis=per_filing&period=2026-11')).fees, 0);
  await F.as.desk!.post('/api/billing/run', { basis: 'per_filing', period: '2026-12', ...dates });
  await finish();
  const row = (await F.as.desk!.get('/api/invoices?status=draft')).rows.find((r: any) => r.group_name === 'Per return');
  assert.deepEqual(row.lines, [{ description: 'Return, GSTR-3B Dec 2026', amount_paise: 50000 }].map((l) => ({ ...l, description: row.lines[0].description })));
  assert.match(row.lines[0].description, /^Return, GSTR-3B \w{3} 2026$/);
  assert.equal((await F.as.desk!.get('/api/billing/run?basis=per_filing&period=2026-12')).fees, 0);
});

test('a CA bills only their own clients, and someone without the fees permission bills nobody', async () => {
  const mine = await newClient(F, { name: 'Of partner2', partner_id: F.ids.partner2, quoted_fee_paise: null });
  const other = await newClient(F, { name: 'Of partner', quoted_fee_paise: null });
  await fee(mine.id, 'one_time', 100000); await fee(other.id, 'one_time', 100000);
  assert.equal((await F.as.partner2!.get('/api/billing/run?basis=one_time')).clients, 1);
  await F.as.partner2!.post('/api/billing/run', { basis: 'one_time', ...dates });
  await finish();
  const drafts = (await F.as.principal!.get('/api/invoices?status=draft')).rows.filter((r: any) => r.group_name.startsWith('Of '));
  assert.deepEqual(drafts.map((d: any) => d.group_name), ['Of partner2']);
  assert.equal((await F.as.partner2!.get('/api/billing/drafts')).n, 1);
  for (const [m, u, b] of [['GET', '/api/billing/run?basis=one_time'], ['POST', '/api/billing/run', { basis: 'one_time', ...dates }], ['POST', '/api/billing/issue', { expect: 1 }], ['GET', '/api/billing/drafts']] as const) assert.equal((await F.as.manager!.call(m, u, b)).status, 403, u);
  await F.as.partner2!.post('/api/billing/issue', { expect: 1 });
  await finish();
  assert.ok((await F.as.principal!.get('/api/billing/drafts')).n >= 1); // other people's drafts were left alone
  await tx({ firmId: F.firmId, userId: F.ids.partner2 }, async (t) => assert.equal((await t.one('select count(distinct client_group_id)::int n from billed_fees'))!.n, 1));
});

test('a firm\'s own work comes round by itself for the clients picked, and finishes without a portal', async () => {
  const admin = F.as.principal!;
  const c = await newClient(F, { name: 'Books client' });
  const d = await newClient(F, { name: 'No books client' });
  assert.equal((await F.as.desk!.call('POST', '/api/templates', { title: 'Bookkeeping' })).status, 403);
  const { code } = await admin.post('/api/templates', { title: 'Bookkeeping', checklist: [{ label: 'Bills', required: true }], estimate_minutes: 90, repeat: { frequency: 'monthly', due: { months: 1, day: 10 }, service: 'advisory', chosen: true, effective_from: '2026-12-01' } });
  assert.equal((await admin.call('POST', '/api/templates', { title: 'bookkeeping' })).status, 409);
  const work = async (id: string) => (await admin.get(`/api/work?group=${id}&slice=all`)).rows.filter((w: any) => w.task_type === code);
  assert.equal((await work(c.id)).length, 0);
  assert.deepEqual((await admin.get('/api/me')).own, [{ code, name: 'Bookkeeping' }]);
  const e = c.client.entities[0];
  await F.as.manager!.patch(`/api/entities/${e.id}`, { profile: { ...e.profile, own: [code] } });
  const [w] = await work(c.id);
  assert.deepEqual([w.title, w.statutory_due, w.period_key], ['Bookkeeping', '2027-01-10', '2026-12']);
  assert.equal((await work(d.id)).length, 0);
  await toApproved(F, w.task_id, {});
  assert.equal((await F.as.article!.call('POST', `/api/tasks/${w.task_id}/file`, { filed_on: TODAY, ack_value: 'X123' })).status, 409);
  await F.as.article!.post(`/api/tasks/${w.task_id}/progress`, { to: 'closed' });
  await admin.post('/api/calendar/sync');
  const done = (await work(c.id)).find((x: any) => x.task_id === w.task_id);
  assert.deepEqual([done.status, done.portal_status], ['closed', 'filed']);
  // On request only: it is offered when creating a task and never appears by itself.
  await admin.post('/api/templates', { title: 'Loan papers' });
  assert.ok((await F.as.manager!.get('/api/task-types')).some((x: any) => x.title === 'Loan papers' && x.adhoc));
  // Work for everyone with a service opens for all of them.
  const all = await admin.post('/api/templates', { title: 'GST health check', repeat: { frequency: 'monthly', due: { months: 1, day: 25 }, service: 'gst', chosen: false, effective_from: '2026-12-01' } });
  assert.ok((await admin.get(`/api/work?group=${d.id}&slice=all`)).rows.some((x: any) => x.task_type === all.code));
});

test('a client who has not done their step in time shows up as late', async () => {
  const c = await newClient(F, { name: 'Slow client' });
  const id = c.work.find((w: any) => w.task_id).task_id;
  await F.as.manager!.post(`/api/tasks/${id}/client-actions`, { kind: 'gst_evc', hours: 24 });
  const late = async () => (await F.as.manager!.get('/api/morning')).counts.client_late;
  const before = await late();
  await tx({ firmId: F.firmId, system: true }, (t) => t.q(`update client_actions set escalate_at = now() - interval '1 hour' where task_id=$1`, [id]));
  assert.equal(await late(), before + 1);
  assert.equal((await F.as.manager!.get('/api/work?slice=client_late')).rows.filter((w: any) => w.task_id === id).length, 1);
});

test('acknowledgement numbers are found in a file, never guessed from a list or a plain number', () => {
  const [a] = findAcks('ARN', 'GSTR-3B  27AAPFU0939F1ZV  ARN AA270626123456Q  Date of filing 20/07/2026');
  assert.equal(a!.value, 'AA270626123456Q');
  assert.match(a!.around, /ARN AA27/);
  assert.deepEqual(findAcks('ARN', '27AAPFU0939F1ZV'), []);
  assert.equal(findAcks('ITR_ACK', 'e-Filing Acknowledgement Number: 123456789012345')[0]!.value, '123456789012345');
  assert.deepEqual(findAcks('ITR_ACK', 'account 123456789012345'), []);
  assert.deepEqual(findAcks('ARN', Array.from({ length: 5 }, (_, i) => `AA27062612345${i}Q`).join(' ')), []);
  assert.deepEqual(findAcks('CHALLAN', 'anything 12345'), []);
  assert.deepEqual([feeOf('Rs. 12,000/-'), feeOf('₹ 500'), feeOf('as agreed'), feeOf('')], [12000, 500, null, null]);
});
