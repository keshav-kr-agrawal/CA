import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { close, gstin, newClient, newFirm, owner, pan, toApproved, TODAY, type Firm } from './helpers.ts';
import { entityTypeOf, guess } from '../server/domain/import.ts';
import { parseCsv } from '../server/domain/parse.ts';
import { checkAck, parseGstin } from '../server/domain/identifiers.ts';
import { csv } from '../server/routes/billing.ts';
import { tx } from '../server/db.ts';
import { refreshRules } from '../server/engine/refresh.ts';
import { invoiceTax } from '../server/domain/tax.ts';

let F: Firm;
before(async () => { F = await newFirm('office'); });
after(close);

test('identifiers: GSTIN check character, PAN kinds and acknowledgement formats', () => {
  assert.deepEqual(parseGstin(' 27aapfu0939f1zv '), { gstin: '27AAPFU0939F1ZV', pan: 'AAPFU0939F', state: 'Maharashtra' });
  assert.equal(parseGstin('27AAPFU0939F1ZW'), null);
  assert.equal(parseGstin('99AAPFU0939F1ZV'), null);
  assert.equal(checkAck('SRN', 'f12345678'), 'F12345678');
  assert.throws(() => checkAck('ITR_ACK', '12345'), /15 digits/);
});

test('GST on fees follows the place of supply', () => {
  assert.deepEqual(invoiceTax(1000000, 'Maharashtra', 'Maharashtra', true), { cgst_paise: 90000, sgst_paise: 90000, igst_paise: 0 });
  assert.deepEqual(invoiceTax(1000000, 'Maharashtra', 'Gujarat', true), { cgst_paise: 0, sgst_paise: 0, igst_paise: 180000 });
  assert.deepEqual(invoiceTax(1000000, 'Maharashtra', 'Gujarat', false), { cgst_paise: 0, sgst_paise: 0, igst_paise: 0 });
});

test('invoices: gapless numbers under load, receipts with TDS, ageing, and no overpayment', async () => {
  const c = await newClient(F, { name: 'Billed' });
  const e = c.client.entities[0].id;
  const desk = F.as.desk!;
  const make = () => desk.post('/api/invoices', { entity_id: e, issued_on: '2026-08-01', due_on: '2026-08-31', lines: [{ description: 'GST returns', amount_paise: 1000000 }] });
  const ids = (await Promise.all(Array.from({ length: 12 }, make))).map((r) => r.id);
  assert.equal((await desk.call('POST', `/api/invoices/${ids[0]}/receipts`, { received_on: TODAY, amount_paise: 1, mode: 'UPI' })).status, 409);
  const numbers = (await Promise.all(ids.map((i) => desk.post(`/api/invoices/${i}/issue`)))).map((r) => r.number).sort();
  assert.deepEqual(numbers, Array.from({ length: 12 }, (_, i) => `2026-27/${String(i + 1).padStart(4, '0')}`));
  assert.ok(numbers.every((n) => n.length <= 16)); // GST limit on invoice numbers
  const id = ids[0];
  await desk.post(`/api/invoices/${id}/receipts`, { received_on: TODAY, amount_paise: 980000, tds_paise: 100000, mode: 'Bank transfer' });
  assert.match((await desk.call('POST', `/api/invoices/${id}/receipts`, { received_on: TODAY, amount_paise: 200000, mode: 'UPI' })).body.error, /1,000.00 is outstanding/);
  const row = (await desk.get('/api/invoices')).rows.find((r: any) => r.id === id);
  assert.deepEqual([row.total_paise, row.paid_paise, row.balance_paise, row.days_over], [1180000, 1080000, 100000, 115]);
  assert.equal((await desk.get('/api/invoices?over=60')).rows.length, 12);
  assert.equal((await F.as.partner!.get('/api/morning')).fees, 1);
  assert.equal((await desk.call('POST', `/api/invoices/${id}/cancel`, { reason: 'x' })).status, 409);
  const file = await desk.call('GET', '/api/export/invoices.csv?from=2026-04-01&to=2027-03-31');
  assert.equal(file.body.trim().split('\r\n').length, 13);
  const print = await desk.call('GET', `/print/invoice/${id}`);
  assert.match(print.body, /Tax invoice/);
});

test('spreadsheet exports cannot carry a formula, and printed pages cannot carry markup', async () => {
  assert.equal(csv([['=HYPERLINK("x")', '-5.00', 'a,b']]), '\ufeff"\'=HYPERLINK(""x"")",-5.00,"a,b"\r\n');
  const c = await newClient(F, { name: '<script>alert(1)</script>' });
  assert.ok(!(await F.as.partner!.call('GET', `/print/letter/${c.client.letters[0].id}`)).body.includes('<script>'));
});

test('import reads a messy tracker: finds the header, merges GSTINs of one PAN, and explains every row it leaves out', async () => {
  const [p1, p2, p3] = [pan('P'), pan('C'), pan('F')];
  const file = ['Compliance tracker FY 2026-27,,,,,', ',,,,,', 'Sr,Client Name,PAN No,GSTIN,Group,Mobile No,Manager,E-mail',
    `1,Sharma Traders,${p1},${await gstin(p1)},Sharma,98200 11111,manager,s@example.test`, `2,Sharma Traders (Gujarat),${p1},${await gstin(p1, '24')},Sharma,,,`,
    `3,Sharma Exports Pvt Ltd,${p2},,Sharma,,,`, `4,Mehta & Sons,${p3},27AAAAA0000A1Z9,,,manager2,`, '5,,,,,,,', '6,Mystery Person,,,,,,', `7,Copy,${p1},,,,,`].join('\r\n');
  const up = await F.as.desk!.ok('POST', '/api/import?filename=tracker.csv', Buffer.from(file), { 'content-type': 'application/x-tracker' });
  assert.equal(up.header, 2);
  assert.deepEqual(up.mapping, { name: 1, pan: 2, gstin: 3, group: 4, phone: 5, manager: 6, email: 7 });
  const opts = { dry_run: true, header: up.header, mapping: up.mapping, partner_id: F.ids.partner, manager_id: F.ids.manager, state: 'Maharashtra', track_from: TODAY, letters_on_record: true, authorisations_on_record: true };
  const before = (await F.as.desk!.get('/api/clients')).total;
  const dry = await F.as.desk!.post(`/api/import/${up.id}/run`, opts);
  assert.equal((await F.as.desk!.get('/api/clients')).total, before);
  assert.deepEqual([dry.clients, dry.entities], [2, 3]);
  const real = await F.as.desk!.post(`/api/import/${up.id}/run`, { ...opts, dry_run: false });
  assert.deepEqual(real.rows.map((r: any) => [r.row, r.ok, r.note]), [
    [4, true, '2 rows with the same PAN became one entity'], [6, true, ''], [7, true, 'GSTIN "27AAAAA0000A1Z9" is not valid and was left out'],
    [8, false, 'No client name'], [9, false, 'Cannot tell what kind of entity this is. Add a PAN or a type column.'],
    [10, false, `PAN ${p1} is already on file as Sharma Traders. Add to that client instead. A proprietorship and its owner share one PAN and are one entity.`]]);
  assert.ok(real.sync.tasksOpened > 0);
  assert.equal((await F.as.desk!.call('POST', `/api/import/${up.id}/run`, { ...opts, dry_run: false })).status, 409);
  const sharma = (await F.as.desk!.get('/api/clients?q=Sharma')).rows[0];
  assert.equal(sharma.entities.length, 2);
  assert.equal(sharma.entities.find((x: any) => x.name === 'Sharma Traders').gstins, 2);
  assert.ok((await F.as.manager2!.get('/api/clients')).rows.some((g: any) => g.name === 'Mehta & Sons'));
});

test('import helpers', () => {
  assert.deepEqual(parseCsv('a,"b ""q"", c"\n\n1,'), [['a', 'b "q", c'], [''], ['1', '']]);
  assert.equal(guess([['x'], ['Party', 'PAN', 'GST No']]).header, 1);
  assert.equal(entityTypeOf('', null, 'Zed LLP'), 'llp');
  assert.equal(entityTypeOf('', 'AAAHA1234A', 'Shah'), 'huf');
});

test('growth: channels and referrers are measured from the intake form alone', async () => {
  await newClient(F, { name: 'Ref one', source: 'referral', referrer_name: 'Dr Rao' });
  const { id } = await F.as.partner!.post('/api/intakes', { name: 'Lost one', source: 'digital', partner_id: F.ids.partner, details: {} });
  assert.equal((await F.as.partner!.call('POST', `/api/intakes/${id}/stage`, { stage: 'lost' })).status, 422);
  await F.as.partner!.post(`/api/intakes/${id}/stage`, { stage: 'lost', lost_reason: 'Fee' });
  const g = await F.as.partner!.get('/api/growth');
  assert.equal(g.channels.find((x: any) => x.source === 'digital').lost, 1);
  assert.equal(g.referrers.find((x: any) => x.referrer === 'Dr Rao').clients, 1);
  assert.deepEqual(g.lost, [{ reason: 'Fee', n: 1 }]);
});

test('DSC register logs custody and every use', async () => {
  const d = F.as.desk!;
  const { id } = await d.post('/api/dsc', { holder_name: 'Partner', expires_on: '2027-01-05', custodian_id: F.ids.desk });
  await d.post(`/api/dsc/${id}/log`, { action: 'handed_over', to_user_id: F.ids.article });
  await d.post(`/api/dsc/${id}/log`, { action: 'used', note: 'AOC-4' });
  const [t] = (await d.get('/api/dsc')).tokens;
  assert.deepEqual([t.custodian, t.days_left, t.log.map((l: any) => l.action)], ['article', 12, ['used', 'handed_over', 'received']]);
  await d.post(`/api/dsc/${id}/log`, { action: 'lost' });
  assert.equal((await d.call('POST', `/api/dsc/${id}/log`, { action: 'used' })).status, 409);
});

test('a filing record says what was filed, how we know, what was late and what is still open', async () => {
  const c = await newClient(F, { name: 'Recorded' }, { trackFrom: '2026-11-01' });
  const of = (type: string, period: string) => c.work.find((w) => w.task_type === type && w.period_key === period)!.task_id as string;
  const file = async (id: string, figures: object, body: object) => { await toApproved(F, id, figures as any); await F.as.article!.post(`/api/tasks/${id}/file`, body); };
  const sales = { taxable: 1, output_tax: 1, invoices: 1 };
  await file(of('GSTR-1', '2026-10'), sales, { filed_on: '2026-11-11', ack_value: 'AA2710260000011' });
  await file(of('GSTR-1', '2026-11'), sales, { filed_on: '2026-12-14', staff_note: 'Client filed it' });
  const e = c.client.entities[0].id;
  const url = `/print/record/${e}?from=2026-11-01&to=2026-12-31`;
  const page = (await F.as.partner!.call('GET', url)).body as string;
  assert.match(page, /4 filings and payments fell due in this time and 2 were done, 1 on time and 1 late/);
  assert.match(page, /2 are still open/);
  assert.match(page, /AA2710260000011/);
  assert.doesNotMatch(page, /date not recorded/);
  assert.match(page, /Reported done. No number held/);
  assert.match(page, /not a certificate/);
  assert.equal((await F.as.partner2!.call('GET', url)).status, 404);
  assert.equal((await F.as.article!.call('GET', url)).status, 403);
  assert.equal((await F.as.partner!.call('GET', `/print/record/${e}?from=2026-12-31&to=2026-11-01`)).status, 422);

  // The work list shows what each missed date has cost; the return itself explains it.
  const missed = (await F.as.partner!.get(`/api/work?group=${c.id}&slice=overdue`)).rows.find((w: any) => w.task_type === 'GSTR-3B' && w.period_key === '2026-11');
  assert.deepEqual(missed.late, { so_far: 200, per_day: 50, waived: null });
  assert.equal((await F.as.partner!.get(`/api/tasks/${of('GSTR-1', '2026-11')}`)).late.so_far, 150);
  assert.equal((await F.as.partner!.get(`/api/tasks/${of('GSTR-1', '2026-10')}`)).late, null);
});

test('rules carry the words of the law until a firm changes the date, and announced extensions are offered until recorded', async () => {
  const boss = F.as.principal!;
  const rule = async (code: string) => (await boss.get('/api/rules')).rules.find((r: any) => r.code === code && r.latest);
  const tcs = await rule('TCS_PAY');
  assert.match(tcs.law.quote, /30th April/);
  await boss.post('/api/rules/TCS_PAY/versions', { definition: { ...tcs.definition, lead_days: 9 }, effective_from: '2026-04-01', source_note: 'Earlier for us' });
  assert.ok((await rule('TCS_PAY')).law, 'our own internal date does not change what the law says');
  await boss.post('/api/rules/TCS_PAY/versions', { definition: { ...tcs.definition, due: { months: 1, day: 9 } }, effective_from: '2026-04-01', source_note: 'New notification' });
  assert.equal((await rule('TCS_PAY')).law, undefined);
  const [x] = (await boss.get('/api/rules')).announced;
  const { url: _u, ...body } = x;
  await boss.post('/api/extensions', body);
  assert.ok(!(await boss.get('/api/rules')).announced.some((y: any) => y.rule_codes.join() === x.rule_codes.join()));
});

test('a corrected starting rule reaches firms that never touched it, and is offered to those that did', async () => {
  const G = await newFirm('corrected');
  const boss = G.as.principal!;
  // As a firm created before the corrections would hold it: the old audit rule, no rule of its own for transfer pricing.
  const old = { frequency: 'annual', due: { months: 6, day: 30 }, flags: ['tax_audit'], lead_days: 21 };
  await owner.query(`delete from due_rules where firm_id=$1 and code in ('TAX_AUDIT_TP','ITR_PARTNER')`, [G.firmId]);
  await owner.query(`update due_rules set definition=$2::jsonb where firm_id=$1 and code='TAX_AUDIT'`, [G.firmId, JSON.stringify(old)]);
  await boss.post('/api/rules/TAX_AUDIT/confirm');
  const refreshed = () => tx({ firmId: G.firmId, system: true, actor: 'test' }, refreshRules);
  assert.equal(await refreshed(), 1);
  assert.equal(await refreshed(), 0, 'nothing is done twice');
  const seen = async () => { const r = await boss.get('/api/rules'); return { has: (c: string) => r.rules.some((x: any) => x.code === c), offers: r.corrections.map((c: any) => [c.type, c.rules.map((x: any) => x.code)]) }; };
  let s = await seen();
  assert.deepEqual([s.has('ITR_PARTNER'), s.has('TAX_AUDIT_TP')], [true, false], 'a confirmed rule is left alone');
  assert.deepEqual(s.offers, [['TAX-AUDIT', ['TAX_AUDIT', 'TAX_AUDIT_TP']]]);
  assert.equal((await G.as.manager!.call('POST', '/api/rules/corrections', { type: 'TAX-AUDIT', take: true })).status, 403);
  await boss.post('/api/rules/corrections', { type: 'TAX-AUDIT', take: true });
  s = await seen();
  assert.deepEqual([s.has('TAX_AUDIT_TP'), s.offers], [true, []]);
  // A firm's own date is its own business.
  const r = (await boss.get('/api/rules')).rules.find((x: any) => x.code === 'GSTR1_M');
  await boss.post('/api/rules/GSTR1_M/versions', { definition: { ...r.definition, lead_days: 9 }, effective_from: '2026-04-01', source_note: 'Earlier' });
  assert.deepEqual((await seen()).offers, []);
});

test('professional tax cannot be set to a frequency that no rule covers', async () => {
  const c = await newClient(F, { name: 'Gujarat staff' });
  const add = (state: string, scheme: string) => F.as.partner!.call('POST', `/api/entities/${c.client.entities[0].id}/registrations`, { type: 'PT', identifier: `PT${state.slice(0, 3)}${scheme}`, state, scheme });
  const no = await add('Gujarat', 'quarterly');
  assert.equal(no.status, 422);
  assert.match(no.body.error, /no rule here .* in Gujarat/);
  assert.equal((await add('Karnataka', 'quarterly')).status, 200);
});
