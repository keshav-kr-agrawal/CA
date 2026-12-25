import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { compare, compareAll, dateOf, guessColumns, lacking, monthsOf, numberKey, paise, readRegister, readStatementJson, readStatementSheets, tailKey, tax, type Bill } from '../server/domain/credit.ts';
import { close, gstin, newClient, newFirm, pan, entity, type Client } from './helpers.ts';

after(close);
const A = await gstin('AAACA1111A'); const B = await gstin('AAACB2222B', '29'); const A_KA = await gstin('AAACA1111A', '29');
const F = await newFirm('credit');
const G = await newFirm('othercredit');
async function put(who: Client, meta: object, name: string, body: string | Buffer): Promise<string> {
  const bytes = Buffer.from(body as any);
  const u = await who.post('/api/uploads', { filename: name, size: bytes.length, ...meta });
  let id = '';
  for (let at = 0; at < bytes.length; at += u.chunk) id = (await who.ok('PUT', `/api/uploads/${u.id}?offset=${at}`, bytes.subarray(at, at + u.chunk), { 'content-type': 'application/octet-stream' })).document_id;
  return id;
}
const reg = (rows: (string | number)[][]) => ['Supplier,GSTIN,Bill No,Bill Date,Taxable,CGST,SGST', ...rows.map((r) => r.join(','))].join('\n');

const p = pan();
const mine = await gstin(p);
const c = await newClient(F, { name: 'Credit client' }, { entities: [await entity({ pan: p, registrations: [{ type: 'GSTIN', identifier: mine, scheme: 'regular' }] })], trackFrom: '2026-10-01' });
const task = (period: string) => c.work.find((w) => w.task_type === 'GSTR-3B' && w.period_key === period)!.task_id as string;
const [oct, nov] = [task('2026-10'), task('2026-11')];


const bill = (gst: string, no: string, date: string, taxable: number, over: Partial<Bill> = {}): Bill => ({ gstin: gst, name: 'Supplier', no, date, taxable: taxable * 100, igst: 0, cgst: Math.round(taxable * 9), sgst: Math.round(taxable * 9), cess: 0, ...over });
const one = (p: Bill[], b: Bill[]) => { const r = compare(p, b); assert.equal(r.length, 1, JSON.stringify(r)); return r[0]!; };

test('amounts, dates and bill numbers are read the way people write them', () => {
  assert.deepEqual(['1,23,456.50', '(1,200.00)', '₹ 500', 'Rs. 12', '-45.1', '', '-', '100.00 Cr', 12.345, 'abc', '12/11', '₹ -1,000.00', 'Rs. -500', '(₹ 20)'].map(paise), [12345650, -120000, 50000, 1200, -4510, 0, 0, 10000, 1235, null, null, -100000, -50000, -2000]);
  assert.deepEqual(['05-11-2026', '5/11/26', '05-Nov-2026', '2026-11-05', '5.11.2026', '31-02-2026', 'x', ''].map(dateOf), [...Array(5).fill('2026-11-05'), null, null, null]);
  assert.equal(numberKey('INV/2026-27/00123'), numberKey('inv-2026-27-123'));
  assert.notEqual(numberKey('INV/123'), numberKey('INV/1230'));
  assert.deepEqual(['INV/2026-27/00123', '123', 'A-26-27-0123', 'GST2627-123', '123/2026-27', 'X202627/0123'].map(tailKey), Array(6).fill('123'));
  assert.deepEqual(monthsOf('2026-27-Q4'), ['2027-01', '2027-02', '2027-03']);
  assert.deepEqual(monthsOf('2026-11'), ['2026-11']);
});

test('two lists are paired only when there is one answer', () => {
  assert.equal(one([bill(A, 'INV/001', '2026-11-05', 1000)], [bill(A, 'inv-1', '2026-11-05', 1000)]).result, 'agree');
  assert.equal(one([bill(A, 'INV/001', '2026-11-05', 1000)], [bill(A, 'INV/001', '2026-11-05', 1000.9)]).result, 'agree', 'a rupee of rounding is not a difference');

  const typed = one([bill(A, 'SAL/2026-27/0457', '2026-11-05', 1000)], [bill(A, '457', '2026-11-06', 1000)]);
  assert.equal(typed.result, 'likely');
  assert.match(typed.reason!, /The books say 457, the supplier says SAL\/2026-27\/0457/);
  assert.equal(one([bill(A, 'X9', '2026-11-05', 1000)], [bill(A, 'Q77', '2026-11-05', 1000)]).result, 'likely', 'same supplier, same amounts');

  // Two bills of the same amount from one supplier: the date decides, and without it nobody guesses.
  const twins = compare([bill(A, 'P1', '2026-11-05', 1000), bill(A, 'P2', '2026-11-06', 1000)], [bill(A, 'K8', '2026-11-06', 1000), bill(A, 'K9', '2026-11-05', 1000)]);
  assert.deepEqual(twins.map((l) => [l.portal!.no, l.books!.no]).sort(), [['P1', 'K9'], ['P2', 'K8']]);
  const unsure = compare([bill(A, 'P1', null as any, 1000), bill(A, 'P2', null as any, 1000)], [bill(A, 'K8', null as any, 1000), bill(A, 'K9', null as any, 1000)]);
  assert.equal(unsure.filter((l) => l.portal && l.books).length, 0);
  assert.equal(unsure.length, 4);

  // Different suppliers never pair on the amount alone.
  assert.equal(compare([bill(A, '1', '2026-11-05', 1000)], [bill(B, '2', '2026-11-05', 1000)]).length, 2);
  const branch = one([bill(A, 'T-88', '2026-11-05', 1000)], [bill(A_KA, 'T-88', '2026-11-05', 1000)]);
  assert.equal(branch.result, 'likely');
  assert.match(branch.reason!, new RegExp(`under GSTIN ${A_KA}`));
});

test('what differs is said in words, and never more is offered than both sides support', () => {
  const more = one([bill(A, '1', '2026-11-05', 1000)], [bill(A, '1', '2026-11-05', 1200)]);
  assert.equal(more.result, 'differs');
  assert.match(more.reason!, /Tax in the books is higher by ₹36/);
  assert.equal(tax(more.take), 18000);
  const less = one([bill(A, '1', '2026-11-05', 1200)], [bill(A, '1', '2026-11-05', 1000)]);
  assert.match(less.reason!, /lower by ₹36/);
  assert.equal(tax(less.take), 18000);
  const heads = one([bill(A, '1', '2026-11-05', 1000, { igst: 18000, cgst: 0, sgst: 0 })], [bill(A, '1', '2026-11-05', 1000)]);
  assert.equal(heads.result, 'differs');
  assert.match(heads.reason!, /supplier charged IGST/);
  assert.equal(heads.take.igst, 18000);
  const note = one([bill(A, 'CN1', '2026-11-05', -1000)], []);
  assert.match(note.reason!, /credit note that is not in the books/);
  assert.equal(tax(note.take), -18000);
  assert.equal(compare([bill(A, 'CN1', '2026-11-05', -1000)], [bill(A, 'CN1', '2026-11-05', 1000)]).length, 2, 'a credit note is not a bill');
  const barred = one([bill(A, '1', '2026-11-05', 1000, { barred: 'No credit' })], [bill(A, '1', '2026-11-05', 1000)]);
  assert.equal(barred.result, 'barred');
  assert.equal(tax(barred.take), 0);
  const again = compare([], [bill(A, '1', '2026-11-05', 1000)], { books: new Map([[`${A}|false|1`, [{ date: '2026-11-05', tax: 18000, month: 'Oct 2026', how: 'matched' }]]]) });
  assert.equal(again[0]!.result, 'again');
  assert.equal(tax(again[0]!.take), 0);
});

test('a number means the same bill only within a year, and other months are remembered for what they did', () => {
  const books = (how: string, date = '2026-05-10') => ({ books: new Map([[`${A}|false|15`, [{ date, tax: 18000, month: 'May 2026', how: how as 'matched' }]]]) });
  // Suppliers start again from 1 every April.
  assert.equal(compare([bill(A, '15', '2027-05-09', 500)], [bill(A, '15', '2027-05-09', 500)], books('matched'))[0]!.result, 'agree');
  assert.equal(compare([], [bill(A, '15', '2026-07-01', 1000)], books('matched'))[0]!.result, 'again', 'entered again with another date');
  assert.match(compare([], [bill(A, '15', '2026-05-10', 1000)], books('left'))[0]!.reason!, /Left out in May 2026/);
  assert.match(compare([], [bill(A, '15', '2026-05-10', 1000)], books('claimed'))[0]!.reason!, /before it was in the books/);
  assert.notEqual(numberKey('1/11'), numberKey('11/1'));
  assert.equal(numberKey('A-0011'), numberKey('a 11'));

  // October's leftover is in November's cumulative register as well: one bill, reported now.
  const left = { ...bill(A, 'INV-7', '2026-10-20', 1000), earlier: { id: 'x', period: 'Oct 2026' } };
  const both = compareAll([bill(A, 'INV-7', '2026-10-20', 1000)], [bill(A, 'INV-7', '2026-10-20', 1000), left]);
  assert.deepEqual([both.lines.map((l) => l.result), both.repeated], [['agree'], ['x']]);
  // A bill and its later correction carry one number. The bill is matched; the correction waits for a person.
  const fixed = compare([bill(A, '9', '2026-11-05', 1000), bill(A, '9', '2026-11-05', 1100, { apart: 'changed', amends: true })], [bill(A, '9', '2026-11-05', 1000)]);
  assert.deepEqual(fixed.map((l) => [l.result, tax(l.take)]), [['agree', 18000], ['apart', 0]]);

  // The supplier decides which tax it is, the smaller amount decides how much.
  const other = one([bill(A, '1', '2026-11-05', 10000, { igst: 180000, cgst: 0, sgst: 0 })], [bill(A, '1', '2026-11-05', 9000)]);
  assert.deepEqual([other.take.igst, other.take.cgst, other.take.sgst], [162000, 0, 0]);
  assert.match(other.reason!, /lower by ₹180.*supplier charged IGST/);
  const back = one([bill(A, '1', '2026-11-05', 10000)], [bill(A, '1', '2026-11-05', 9000, { igst: 162000, cgst: 0, sgst: 0 })]);
  assert.deepEqual([back.take.igst, back.take.cgst, back.take.sgst], [0, 81000, 81000]);
});

test('thousands of bills that look alike do not hold up the server', () => {
  const alike = (no: string, from: number) => Array.from({ length: 12_500 }, (_, i) => bill(A, `${no}${i + from}Z`, '2026-11-05', 1000));
  const at = performance.now();
  const r = compare(alike('P', 0), alike('Q', 50_000));
  assert.ok(performance.now() - at < 5000, `${performance.now() - at} ms`);
  assert.equal(r.length, 25_000, 'nobody guesses which is which');
});

test('a register from Tally, with several tax columns and totals, is understood', () => {
  const rows = [
    ['Asha Traders'], ['Purchase Register'], ['1-Nov-26 to 30-Nov-26'], [],
    ['Date', 'Particulars', 'Supplier Invoice No.', 'Supplier Invoice Date', 'GSTIN/UIN', 'Voucher Type', 'Voucher No.', 'Gross Total', 'Purchase @18%', 'Purchase @12%', 'INPUT CGST 9%', 'INPUT SGST 9%', 'INPUT CGST 6%', 'INPUT SGST 6%', 'Round Off'],
    ['05-Nov-26', 'Alpha Steel', 'AS/101', '04-Nov-26', A, 'Credit Purchase', '1', '2,300.00', '1,000.00', '1,000.00', '90.00', '90.00', '60.00', '60.00', ''],
    ['06-Nov-26', 'Alpha Steel', 'AS/102', '05-Nov-26', A, 'Debit Note', '2', '118.00', '100.00', '', '9.00', '9.00', '', '', ''],
    ['07-Nov-26', 'Chai stall', '', '', '', 'Purchase', '3', '50.00', '50.00', '', '', '', '', '', ''],
    ['08-Nov-26', 'Beta', 'B 9', '', B, 'Purchase', '4', 'see note', 'see note', '', '9', '9', '', '', ''],
    ['08-Nov-26', 'Beta', '', '', B, 'Purchase', '5', '118', '100', '', '9', '9', '', '', ''],
    ['', 'Grand Total', '', '', '', '', '', '2,468.00', '1,150.00', '1,000.00', '108.00', '108.00', '60', '60', ''],
  ];
  const g = guessColumns(rows);
  assert.equal(g.header, 4);
  assert.equal(g.columns[2], 'no');
  assert.equal(g.columns[3], 'date');
  assert.equal(lacking(g.columns), null);
  const r = readRegister(rows, g.header, g.columns);
  assert.deepEqual(r.bills.map((b) => [b.no, b.date, b.taxable, b.cgst, b.sgst]), [['AS/101', '2026-11-04', 200000, 15000, 15000], ['AS/102', '2026-11-05', -10000, -900, -900]]);
  assert.deepEqual(r.skipped.map((s) => [s.row, s.why]), [[9, 'An amount could not be read'], [10, 'No bill number']]);
  assert.deepEqual(r.unregistered, { n: 1, value: 5000 });
});

test('a bill split over rate lines is one bill, and one typed twice is noticed', () => {
  const head = ['GSTIN', 'Invoice No', 'Invoice Date', 'Taxable Value', 'CGST', 'SGST'];
  const split = readRegister([head, [A, '7', '05-11-2026', '1000', '90', '90'], [A, '7', '05-11-2026', '500', '30', '30']], 0, guessColumns([head]).columns);
  assert.equal(split.bills.length, 1);
  assert.equal(one([bill(A, '7', '2026-11-05', 1500, { cgst: 12000, sgst: 12000 })], split.bills).result, 'agree');
  const twice = readRegister([head, [A, '7', '05-11-2026', '1000', '90', '90'], [A, '7', '05-11-2026', '1000', '90', '90']], 0, guessColumns([head]).columns);
  const l = one([bill(A, '7', '2026-11-05', 1000)], twice.bills);
  assert.equal(l.result, 'differs');
  assert.match(l.reason!, /Entered twice/);
  assert.equal(tax(l.take), 18000);
  assert.match(lacking(guessColumns([['Particulars', 'Amount']]).columns)!, /GSTIN/);
});

const inv = (no: string, dt: string, txval: number, over = {}) => ({ inum: no, dt, val: txval * 1.18, txval, igst: 0, cgst: txval * 0.09, sgst: txval * 0.09, cess: 0, rev: 'N', itcavl: 'Y', rsn: '', typ: 'R', ...over });
const json2b = (g: string, period: string, inv1: any[], more: object = {}) => ({ chksum: 'x', data: { gstin: g, rtnprd: period, version: '1.0', gendt: '14-12-2026', docdata: { b2b: [{ ctin: A, trdnm: 'ALPHA STEEL', supprd: period, supfildt: '11-12-2026', inv: inv1 }], ...more } } });

test('GSTR-2B is read from the JSON and from the Excel file', async () => {
  const me = await gstin('AAAPZ9999Z');
  const s = readStatementJson(JSON.stringify({ ...json2b(me, '112026', [inv('1', '05-11-2026', 1000), inv('2', '06-11-2026', 100, { itcavl: 'N', rsn: 'P' }), inv('3', '06-11-2026', 100, { rev: 'Y' })],
    { cdnr: [{ ctin: B, trdnm: 'BETA', nt: [{ ntnum: 'C1', typ: 'C', dt: '09-11-2026', txval: 50, igst: 9 }, { ntnum: 'D1', typ: 'D', dt: '09-11-2026', txval: 50, igst: 9 }] }], b2ba: [{ ctin: B, trdnm: 'BETA', inv: [{ ...inv('5', '01-10-2026', 10), oinum: '4', oidt: '01-10-2026' }] }], impg: [{ boenum: '77', boedt: '01-11-2026', txval: 10, igst: 1.8 }] }) }))!;
  assert.equal(s.gstin, me);
  assert.equal(s.period, '2026-11');
  assert.deepEqual(s.bills.map((b) => [b.no, b.igst + b.cgst + b.sgst, !!b.barred, !!b.apart]), [['1', 18000, false, false], ['2', 1800, true, false], ['3', 1800, false, true], ['5', 180, false, true], ['C1', -900, false, false], ['D1', 900, false, false], ['77', 180, false, true]]);
  assert.equal(tax(compare(s.bills, []).find((l) => l.portal!.no === '5')!.take), 0, 'the difference in a changed document is worked out by hand');
  assert.equal(readStatementJson('{"a":1}'), null);
  assert.equal(readStatementJson('nonsense'), null);

  // Sheet names, headings and row positions as in the portal's own file.
  const x = readStatementSheets([
    { sheet: 'Read me', rows: [['Goods and Services Tax  - GSTR-2B'], ['Financial Year', '', '2026-27'], ['Tax Period', '', 'November'], ['GSTIN', '', me], ['Date of generation', '', '14/12/2026']] },
    { sheet: 'B2B', rows: [['t'], ['t'], ['GSTIN of supplier', 'Trade/Legal name', 'Invoice Details', '', '', '', 'Place of supply', 'Supply Attract Reverse Charge', 'Taxable Value (₹)', 'Tax Amount', '', '', '', 'GSTR-1/IFF/GSTR-5 Period', 'GSTR-1/IFF/GSTR-5 Filing Date', 'ITC Availability', 'Reason'],
      ['', '', 'Invoice number', 'Invoice type', 'Invoice Date', 'Invoice Value(₹)', '', '', '', 'Integrated Tax(₹)', 'Central Tax(₹)', 'State/UT Tax(₹)', 'Cess(₹)', '', '', '', ''],
      [A, 'ALPHA', 'S-1', 'Regular', '24/11/2026', '1180', 'Maharashtra', 'No', '1000', '0', '90', '90', '0', "Nov'26", '10/12/2026', 'Yes', '']] },
    { sheet: 'B2B-CDNRA', rows: [['t'], ['t'], ['Original Details', '', '', 'Revised Details'], ['Note type', 'Note number', 'Note date', 'GSTIN of supplier', 'Trade/Legal name', 'Credit note/Debit note details', '', '', '', '', 'Place of supply', 'Supply Attract Reverse Charge', 'Taxable Value (₹)', 'Tax Amount', '', '', '', "Whether ITC to be reduced (Taxpayer's Input)", 'Amount declared by taxpayer for ITC reduction', '', '', '', 'Remarks', 'ITC Availability', 'Reason'],
      ['', '', '', '', '', 'Note number', 'Note type', 'Note Supply type', 'Note date', 'Note Value (₹)', '', '', '', 'Integrated Tax(₹)', 'Central Tax(₹)', 'State/UT Tax(₹)', 'Cess(₹)', '', 'Integrated Tax(₹)', 'Central Tax(₹)', 'State/UT Tax(₹)', 'Cess(₹)', '', '', ''],
      ['Credit Note', 'OLD', '23/09/2026', A, 'ALPHA', 'NEW', 'Credit Note', 'Regular', '24/09/2026', '118', 'Maharashtra', 'No', '100', '0', '9', '9', '0', 'Yes', '0', '5', '5', '0', '', 'Yes', '']] },
    { sheet: 'B2B (ITC Reversal)', rows: [['GSTIN of supplier', 'Invoice number', 'Taxable Value (₹)'], [A, 'REV', '100']] },
    { sheet: 'B2B(Rejected)', rows: [['GSTIN of supplier', 'Trade/Legal name', 'Invoice number', 'Invoice Date', 'Taxable Value (₹)', 'Integrated Tax(₹)'], ['', '', '', '', '', ''], [A, 'ALPHA', 'REJ', '24/11/2026', '100', '18']] },
  ])!;
  assert.equal(x.gstin, me);
  assert.equal(x.period, '2026-11');
  assert.equal(x.made_on, '2026-12-14');
  assert.deepEqual(x.bills.map((b) => [b.no, b.date, b.taxable, b.cgst, b.barred ?? b.apart ?? '']), [['S-1', '2026-11-24', 100000, 9000, ''], ['NEW', '2026-09-24', -10000, -900, 'The supplier changed an earlier document, OLD. Claim only the difference'], ['REJ', '2026-11-24', 10000, 0, 'Rejected in the Invoice Management System']]);
});

test('fifty thousand bills are compared in seconds', () => {
  const p: Bill[] = []; const b: Bill[] = [];
  for (let i = 0; i < 25_000; i++) { p.push(bill(i % 3 ? A : B, `INV/${i}`, '2026-11-05', 1000 + (i % 700))); b.push(bill(i % 3 ? A : B, i % 5 ? `INV/${i}` : `X${i}Y`, '2026-11-05', 1000 + (i % 700))); }
  const at = performance.now();
  const r = compare(p, b);
  assert.ok(performance.now() - at < 5000, `${performance.now() - at} ms`);
  assert.equal(r.filter((l) => l.result === 'agree').length, 20_000);
});

test('the whole check: files, answer, decisions, and next month', async () => {
  const kavya = F.as.article!;
  const s1 = await put(kavya, { task_id: oct }, '2b-oct.json', JSON.stringify(json2b(mine, '102026', [inv('AS/1', '05-10-2026', 1000), inv('AS/2', '06-10-2026', 2000), inv('AS/9', '07-10-2026', 700)])));
  const b1 = await put(kavya, { task_id: oct }, 'oct.csv', reg([['Alpha', A, 'AS-1', '05-10-2026', 1000, 90, 90], ['Alpha', A, 'AS-2', '06-10-2026', 2500, 225, 225], ['Alpha', A, 'AS-3', '09-10-2026', 4000, 360, 360]]));
  const url = `/api/tasks/${oct}/credit`;
  assert.equal((await kavya.get(url)).check, null);
  assert.equal((await kavya.get(url)).files.length, 2);
  await kavya.post(url, { statement_id: s1, register_id: b1 });
  let r = await kavya.get(url);
  assert.deepEqual(Object.fromEntries(r.totals.map((x: any) => [x.result, x.n])), { agree: 1, differs: 1, portal_only: 1, books_only: 1 });
  assert.deepEqual([r.summary.cgst, r.summary.sgst, r.summary.igst], [9000, 9000, 0]);
  assert.equal(r.summary.missing, 72000);
  assert.equal(r.summary.undecided, 2);

  // Saying yes adds the smaller tax; a bill the supplier never reported cannot be claimed at all.
  const by = (x: any, k: string) => x.lines.find((l: any) => l.result === k);
  await kavya.post(`${url}/decide`, { ids: [by(r, 'differs').id], decision: 'take', note: 'Books to be corrected' });
  assert.equal((await kavya.call('POST', `${url}/decide`, { ids: [by(r, 'books_only').id], decision: 'take' })).status, 422);
  r = await kavya.get(url);
  assert.equal(r.summary.cgst, 27000);
  assert.equal(by(r, 'differs').decided_by, 'article');

  // Running it again keeps the decision.
  await kavya.post(url, { statement_id: s1, register_id: b1 });
  r = await kavya.get(url);
  assert.equal(r.summary.cgst, 27000);
  assert.equal(by(r, 'differs').note, 'Books to be corrected');
  const sup = await kavya.get(`${url}/suppliers`);
  assert.deepEqual([sup.length, sup[0].bills[0].no, sup[0].amount], [1, 'AS-3', 72000]);
  assert.equal((await kavya.get(`/api/tasks/${oct}`)).credit.cgst, 27000);

  // November: the supplier reports October's bill late, and the client books one a second time.
  const s2 = await put(kavya, { task_id: nov }, '2b-nov.json', JSON.stringify(json2b(mine, '112026', [inv('AS/3', '09-10-2026', 4000)])));
  const b2 = await put(kavya, { task_id: nov }, 'nov.csv', reg([['Alpha', A, 'AS-1', '05-10-2026', 1000, 90, 90], ['Alpha', A, 'AS-9', '07-10-2026', 700, 63, 63]]));
  await kavya.post(`/api/tasks/${nov}/credit`, { statement_id: s2, register_id: b2 });
  const n = await kavya.get(`/api/tasks/${nov}/credit`);
  const found = Object.fromEntries(n.lines.map((l: any) => [l.books.no, [l.result, l.reason]]));
  assert.deepEqual(found['AS-3'], ['agree', 'Booked in Oct 2026; the supplier has reported it now']);
  assert.deepEqual(found['AS-9'], ['agree', 'In the statement for Oct 2026; booked now']);
  assert.equal(found['AS-1'][0], 'again');
  assert.equal(n.summary.cgst, 36000 + 6300);
  const o = await kavya.get(url);
  assert.equal(o.summary.missing, 0, 'October no longer shows it as missing');
  assert.equal(by(o, 'books_only').settled_in, '2026-11');

  // Checking October again undoes what November settled, and says that November has to be run again.
  await kavya.post(url, { statement_id: s1, register_id: b1 });
  assert.equal((await kavya.get(url)).later, '2026-11');
});

test('no credit is counted in two months, and a credit note lowers the claim until someone answers it', async () => {
  const q = pan(); const g = await gstin(q);
  const x = await newClient(F, { name: 'Twice' }, { entities: [await entity({ pan: q, registrations: [{ type: 'GSTIN', identifier: g, scheme: 'regular' }] })], trackFrom: '2026-10-01' });
  const [o, n] = ['2026-10', '2026-11'].map((m) => x.work.find((w) => w.task_type === 'GSTR-3B' && w.period_key === m)!.task_id as string);
  const kavya = F.as.article!;
  const run = async (id: string, month: string, inv1: any[], rows: (string | number)[][], more = {}) => {
    const s = await put(kavya, { task_id: id }, `2b${Math.random()}.json`, JSON.stringify(json2b(g, month, inv1, more)));
    const b = await put(kavya, { task_id: id }, `b${Math.random()}.csv`, reg(rows));
    await kavya.post(`/api/tasks/${id}/credit`, { statement_id: s, register_id: b });
    return kavya.get(`/api/tasks/${id}/credit`);
  };
  const book = (no: string, date: string, v: number) => ['Alpha', A, no, date, v, v * 0.09, v * 0.09];
  const note = { cdnr: [{ ctin: A, trdnm: 'ALPHA', nt: [{ ntnum: 'CN1', typ: 'C', dt: '20-10-2026', txval: 100, cgst: 9, sgst: 9 }] }] };
  const oct1 = await run(o!, '102026', [inv('K1', '05-10-2026', 1000), inv('K2', '06-10-2026', 2000), inv('K3', '07-10-2026', 500)], [book('K2', '06-10-2026', 2000)], note);
  assert.equal(oct1.summary.cgst, 18000 - 900, 'the unanswered credit note is taken off');
  const line = (d: any, no: string) => d.lines.find((l: any) => (l.portal ?? l.books).no === no);
  await kavya.post(`/api/tasks/${o}/credit/decide`, { ids: [line(oct1, 'K3').id], decision: 'leave', note: 'Motor car' });

  const nov1 = await run(n!, '112026', [inv('N1', '05-11-2026', 100)], [book('K1', '05-10-2026', 1000), book('K3', '07-10-2026', 500), book('N1', '05-11-2026', 100)]);
  assert.equal(line(nov1, 'K1').result, 'agree');
  assert.match(line(nov1, 'K3').reason, /Left out in Oct 2026/);
  assert.equal(nov1.summary.cgst, 9000 + 900);
  // October's own copy is settled now and cannot be claimed there, one at a time or all together.
  const again = await kavya.get(`/api/tasks/${o}/credit`);
  assert.equal(line(again, 'K1').settled_in, '2026-11');
  assert.equal((await kavya.call('POST', `/api/tasks/${o}/credit/decide`, { ids: [line(again, 'K1').id], decision: 'take' })).status, 422);
  // Not even after October is checked afresh.
  const oct2 = await run(o!, '102026', [inv('K1', '05-10-2026', 1000), inv('K2', '06-10-2026', 2000), inv('K3', '07-10-2026', 500)], [book('K2', '06-10-2026', 2000)], note);
  assert.equal(line(oct2, 'K1').settled_in, '2026-11');
  assert.equal(line(oct2, 'K3').decision, 'leave');
  assert.equal(oct2.summary.cgst, 18000 - 900);
  // The car is in the books now, so the line reads differently, but nobody has changed their mind about it.
  const oct3 = await run(o!, '102026', [inv('K2', '06-10-2026', 2000), inv('K3', '07-10-2026', 500)], [book('K2', '06-10-2026', 2000), book('K3', '07-10-2026', 500)]);
  assert.deepEqual([line(oct3, 'K3').result, line(oct3, 'K3').decision, oct3.summary.cgst], ['agree', 'leave', 18000]);
});

test('the wrong file is refused with the reason', async () => {
  const kavya = F.as.article!;
  const books = await put(kavya, { task_id: nov }, 'b.csv', reg([['Alpha', A, 'Z1', '05-11-2026', 1000, 90, 90]]));
  const tryIt = async (name: string, body: string | Buffer) => kavya.call('POST', `/api/tasks/${nov}/credit`, { statement_id: await put(kavya, { task_id: nov }, name, body), register_id: books });
  const other = await tryIt('x.json', JSON.stringify(json2b(A, '112026', [inv('1', '05-11-2026', 1)])));
  assert.equal(other.status, 422);
  assert.match(other.body.error, new RegExp(`belongs to ${A}`));
  assert.match((await tryIt('y.json', JSON.stringify(json2b(mine, '092026', [inv('1', '05-09-2026', 1)])))).body.error, /is for Sept? 2026/);
  assert.match((await tryIt('z.csv', 'a,b\n1,2')).body.error, /not a GSTR-2B/);
  const zip = Buffer.from(zipSync({ 'a.json': strToU8(JSON.stringify(json2b(mine, '112026', [inv('Z1', '05-11-2026', 1000)]))) }));
  assert.equal((await tryIt('returns.zip', zip)).status, 200);

  // A register whose headings say nothing: the person is asked, and the answer is remembered.
  const odd = await put(kavya, { task_id: nov }, 'odd.csv', `Kisne,Tax no,Kaunsa,Kitna,Ek,Do\nAlpha,${A},Z1,1000,90,90`);
  const st = await put(kavya, { task_id: nov }, 'ok.json', JSON.stringify(json2b(mine, '112026', [inv('Z1', '05-11-2026', 1000)])));
  const ask = await kavya.post(`/api/tasks/${nov}/credit`, { statement_id: st, register_id: odd });
  assert.match(ask.need, /Which column/);
  assert.deepEqual(ask.sample[0].slice(0, 3), ['Alpha', A, 'Z1']);
  await kavya.post(`/api/tasks/${nov}/credit`, { statement_id: st, register_id: odd, header: 0, columns: ['name', 'gstin', 'no', 'taxable', 'cgst', 'sgst'] });
  assert.ok((await kavya.post(`/api/tasks/${nov}/credit`, { statement_id: st, register_id: odd })).id, 'not asked a second time');
  assert.equal((await kavya.call('POST', `/api/tasks/${c.work.find((w) => w.task_type === 'GSTR-1')!.task_id}/credit`, { statement_id: st, register_id: odd })).status, 422);
});

test('nobody else can see it, and approved figures are not changed underneath', async () => {
  const url = `/api/tasks/${nov}/credit`;
  for (const who of [F.as.partner2!, F.as.article2!, G.as.principal!]) for (const path of ['', '.csv', '/suppliers']) assert.equal((await who.call('GET', url + path)).status, 404);
  const line = (await F.as.article!.get(url)).lines[0].id;
  assert.equal((await G.as.principal!.call('POST', `${url}/decide`, { ids: [line], decision: 'leave' })).status, 404);
  // Someone else's document cannot be read by naming it.
  const theirs = await newClient(G, { name: 'Theirs' }, { trackFrom: '2026-11-01' });
  const doc = await put(G.as.principal!, { task_id: theirs.work.find((w) => w.task_id)!.task_id }, 't.json', '{"a":1}');
  const [st] = (await F.as.article!.get(url)).files;
  assert.equal((await F.as.article!.call('POST', url, { statement_id: doc, register_id: st.id })).status, 404);

  const all = await F.as.manager!.get('/api/credit?period=2026-11');
  assert.equal(all.rows.length, 2);
  assert.equal(all.totals.checked, 2);
  assert.equal((await F.as.manager!.get('/api/credit?period=2026-11&show=todo')).rows.length, 0);
  assert.equal((await F.as.partner2!.get('/api/credit')).rows.length, 0);
  assert.equal((await F.as.article!.call('GET', '/api/credit')).status, 403);
  const file = await F.as.article!.call('GET', `${url}.csv`);
  assert.match(file.raw.toString(), /Agrees,Alpha/);

  for (const i of (await F.as.article!.get(`/api/tasks/${nov}`)).checklist.filter((x: any) => x.required)) await F.as.article!.post(`/api/checklist/${i.id}`, { to: 'received' });
  await F.as.article!.post(`/api/tasks/${nov}/submit`, { figures: { taxable: 1, output_tax: 1, itc: 180, cash: 0 } });
  await F.as.manager!.post(`/api/tasks/${nov}/review`, { version: 1, action: 'approved' });
  assert.equal((await F.as.article!.call('POST', `${url}/decide`, { ids: [line], decision: 'leave' })).status, 409);
  assert.equal((await F.as.article!.get(url)).may_change, false);
});
