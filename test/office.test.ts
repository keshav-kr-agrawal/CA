import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { close, gstin, newClient, newFirm, pan, TODAY, type Firm } from './helpers.ts';
import { entityTypeOf, guess } from '../server/domain/import.ts';
import { parseCsv } from '../server/domain/parse.ts';
import { checkAck, parseGstin } from '../server/domain/identifiers.ts';
import { csv } from '../server/routes/billing.ts';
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
