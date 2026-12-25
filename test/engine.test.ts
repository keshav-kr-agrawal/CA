import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RULES } from '../server/engine/catalogue.ts';
import { ANNOUNCED, LATE, LAW, lateCost } from '../server/engine/law.ts';
import { dayInMonth, fyLabel, fyStart, periodsEnding, shiftToWorkingDay } from '../server/engine/dates.ts';
import { computeDues, ruleDefinition, type EntityFacts, type Extension, type RegistrationFacts, type Rule } from '../server/engine/rules.ts';

const rules: Rule[] = RULES.map((r) => ({ id: r.code, code: r.code, version: 1, name: r.name, obligation_type: r.type, service: r.service, portal: r.portal, definition: r.def, effective_from: r.from, active: true }));
const E: EntityFacts = { id: 'e', entity_type: 'private_limited', state: 'Maharashtra', turnover_band: 'lt_2cr', profile: {}, incorporated_on: null, extra_lead_days: 0 };
const G = (o: Partial<RegistrationFacts> = {}): RegistrationFacts => ({ id: 'g', type: 'GSTIN', state: 'Maharashtra', scheme: 'regular', registered_on: null, cancelled_on: null, ...o });
const calendar = { leadDays: 7, weekendDays: [0], holidays: new Set<string>() };
const run = (o: { e?: Partial<EntityFacts>; regs?: RegistrationFacts[]; from?: string; to?: string; ext?: Extension[]; rules?: Rule[]; overrides?: any; cal?: any } = {}) =>
  computeDues({ rules: o.rules ?? rules, entity: { ...E, ...o.e }, registrations: o.regs ?? [], extensions: o.ext ?? [], overrides: new Map(Object.entries(o.overrides ?? {})), calendar: o.cal ?? calendar, from: o.from ?? '2026-04-01', to: o.to ?? '2027-03-31' });
const due = (r: ReturnType<typeof run>, code: string) => r.filter((d) => d.rule.code === code).map((d) => `${d.period.key}:${d.statutory_due}`);

test('dates: month ends clamp, leap years hold, financial years start in April', () => {
  assert.equal(dayInMonth('2027-12-31', 2, 31), '2028-02-29');
  assert.equal(dayInMonth('2026-03-31', 1, 30), '2026-04-30');
  assert.equal(dayInMonth('2026-12-31', 1, 11), '2027-01-11');
  assert.equal(fyStart('2026-03-31'), 2025);
  assert.equal(fyLabel(2099), '2099-00');
  assert.deepEqual(periodsEnding('quarterly', '2026-04-01', '2027-03-31').map((p) => [p.key, p.start, p.end]), [
    ['2026-27-Q1', '2026-04-01', '2026-06-30'], ['2026-27-Q2', '2026-07-01', '2026-09-30'], ['2026-27-Q3', '2026-10-01', '2026-12-31'], ['2026-27-Q4', '2027-01-01', '2027-03-31']]);
  assert.equal(shiftToWorkingDay('2026-12-27', -1, { weekendDays: [0], holidays: new Set(['2026-12-26']) }), '2026-12-25');
});

test('every seeded rule is a valid definition with a source note', () => {
  for (const r of RULES) { ruleDefinition.parse(r.def); assert.ok(r.note.length > 5, r.code); }
  assert.equal(new Set(RULES.map((r) => r.code)).size, RULES.length);
});

test('monthly GST filer owes GSTR-1 on the 11th and GSTR-3B on the 20th for every month', () => {
  const r = run({ regs: [G()], from: '2026-07-01', to: '2026-08-31' });
  assert.deepEqual(due(r, 'GSTR1_M'), ['2026-06:2026-07-11', '2026-07:2026-08-11']);
  assert.deepEqual(due(r, 'GSTR3B_M'), ['2026-06:2026-07-20', '2026-07:2026-08-20']);
});

test('QRMP: IFF and PMT-06 only in the first two months, and the 22nd or 24th by State', () => {
  const mh = run({ regs: [G({ scheme: 'qrmp' })], from: '2027-01-01', to: '2027-04-30' });
  assert.deepEqual(due(mh, 'IFF_M'), ['2027-01:2027-02-13', '2027-02:2027-03-13']);
  assert.deepEqual(due(mh, 'PMT06_M'), ['2027-01:2027-02-25', '2027-02:2027-03-25']);
  assert.deepEqual(due(mh, 'GSTR3B_Q22'), ['2026-27-Q3:2027-01-22', '2026-27-Q4:2027-04-22']);
  assert.deepEqual(due(mh, 'GSTR3B_Q24'), []);
  assert.deepEqual(due(run({ regs: [G({ scheme: 'qrmp', state: 'Delhi' })], from: '2027-01-01', to: '2027-01-31' }), 'GSTR3B_Q24'), ['2026-27-Q3:2027-01-24']);
});

test('every State is in exactly one QRMP group', async () => {
  const { STATE_NAMES } = await import('../server/domain/identifiers.ts');
  for (const state of STATE_NAMES) assert.equal(run({ regs: [G({ scheme: 'qrmp', state })], from: '2027-01-01', to: '2027-01-31' }).filter((d) => d.rule.obligation_type === 'GSTR-3B').length, 1, state);
});

test('two GSTINs of one entity keep separate obligations', () => {
  const r = run({ regs: [G({ id: 'a' }), G({ id: 'b', state: 'Gujarat' })], from: '2026-07-01', to: '2026-07-31' }).filter((d) => d.rule.code === 'GSTR3B_M');
  assert.deepEqual(r.map((d) => d.registration!.id).sort(), ['a', 'b']);
});

test('annual GST returns depend on turnover', () => {
  const codes = (b: string) => run({ e: { turnover_band: b }, regs: [G()], from: '2026-12-01', to: '2026-12-31' }).map((d) => d.rule.code).filter((c) => c.startsWith('GSTR9')).sort();
  assert.deepEqual(codes('lt_2cr'), []);
  assert.deepEqual(codes('2cr_5cr'), ['GSTR9_A']);
  assert.deepEqual(codes('5cr_10cr'), ['GSTR9C_A', 'GSTR9_A']);
});

test('TDS: March is paid by 30 April and the Q4 statement is due 31 May', () => {
  const r = run({ e: { profile: { tds_deductor: true } }, from: '2027-04-01', to: '2027-06-30' });
  assert.deepEqual(due(r, 'TDS_PAY'), ['2027-03:2027-04-30', '2027-04:2027-05-07', '2027-05:2027-06-07']);
  assert.deepEqual(due(r, 'TDS_STMT_NS'), ['2026-27-Q4:2027-05-31']);
  assert.deepEqual(due(r, 'TDS_CERT_NS'), ['2026-27-Q4:2027-06-15']);
});

test('each taxpayer gets exactly one ITR a year, on the right date', () => {
  const itr = (entity_type: string, profile: object) => run({ e: { entity_type, profile } }).filter((d) => d.rule.obligation_type === 'ITR').map((d) => d.statutory_due);
  assert.deepEqual(itr('individual', {}), ['2026-07-31']);
  assert.deepEqual(itr('individual', { business_income: true }), ['2026-08-31']);
  assert.deepEqual(itr('proprietorship', { business_income: true, tax_audit: true }), ['2026-10-31']);
  assert.deepEqual(itr('private_limited', {}), ['2026-10-31']);
  assert.deepEqual(itr('private_limited', { tax_audit: true, transfer_pricing: true }), ['2026-11-30']);
  assert.deepEqual(itr('trust', {}), ['2026-07-31']);
});

test('ROC dates run from the AGM when it is recorded', () => {
  assert.deepEqual(due(run(), 'AOC4'), ['2025-26:2026-10-30']);
  const r = run({ e: { profile: { agm_dates: { '2025-26': '2026-08-10' } } } });
  assert.deepEqual(due(r, 'AOC4'), ['2025-26:2026-09-09']);
  assert.deepEqual(due(r, 'MGT7'), ['2025-26:2026-10-09']);
});

test('DIR-3 KYC appears only in the year it falls due', () => {
  const e = { entity_type: 'individual', profile: { dir3_due_year: 2028 } };
  assert.deepEqual(due(run({ e }), 'DIR3KYC'), []);
  assert.deepEqual(due(run({ e, from: '2028-04-01', to: '2029-03-31' }), 'DIR3KYC'), ['2027-28:2028-06-30']);
});

test('an extension moves only the rules, period, States and entity types it names; the latest one wins', () => {
  const x = (o: Partial<Extension>): Extension => ({ rule_codes: ['GSTR3B_M'], period_key: '2026-06', states: null, entity_types: null, new_due_date: '2026-07-25', created_at: '2026-07-18', ...o });
  const one = (ext: Extension[], state = 'Maharashtra') => run({ regs: [G({ state })], ext, from: '2026-07-01', to: '2026-08-31' }).filter((d) => d.rule.code === 'GSTR3B_M').map((d) => d.statutory_due);
  assert.deepEqual(one([x({})]), ['2026-07-25', '2026-08-20']);
  assert.deepEqual(one([x({ states: ['Kerala'] })]), ['2026-07-20', '2026-08-20']);
  assert.deepEqual(one([x({ states: ['Kerala'] })], 'Kerala'), ['2026-07-25', '2026-08-20']);
  assert.deepEqual(one([x({ new_due_date: '2026-07-31', created_at: '2026-07-24' }), x({})]), ['2026-07-31', '2026-08-20']);
  assert.deepEqual(one([x({ entity_types: ['llp'] })]), ['2026-07-20', '2026-08-20']);
});

test('internal dates are earlier than statutory ones, on a working day, and respect every kind of override', () => {
  const internal = (o: Parameters<typeof run>[0]) => run({ regs: [G()], from: '2026-07-20', to: '2026-07-20', ...o })[0]!.internal_due;
  assert.equal(internal({}), '2026-07-16'); // 4 days before the 20th
  assert.equal(internal({ e: { extra_lead_days: 21 } }), '2026-06-25'); // books always arrive late: three weeks earlier
  assert.equal(internal({ overrides: { GSTR3B_M: { lead_days: 8, excluded: false } } }), '2026-07-11'); // the 12th is a Sunday
  assert.equal(internal({ cal: { ...calendar, holidays: new Set(['2026-07-16', '2026-07-15']) } }), '2026-07-14');
  assert.equal(run({ regs: [G()], from: '2026-07-20', to: '2026-07-20', overrides: { GSTR3B_M: { lead_days: null, excluded: true } } }).length, 0);
});

test('a new rule version governs only periods from its effective date', () => {
  const v2: Rule = { ...rules.find((r) => r.code === 'GSTR1_M')!, id: 'v2', version: 2, effective_from: '2026-08-01', definition: { ...rules.find((r) => r.code === 'GSTR1_M')!.definition, due: { months: 1, day: 13 } } };
  assert.deepEqual(due(run({ rules: [...rules, v2], regs: [G()], from: '2026-08-01', to: '2026-09-30' }), 'GSTR1_M'), ['2026-07:2026-08-11', '2026-08:2026-09-13']);
});

test('nothing is owed for periods before registration, after cancellation, or before incorporation', () => {
  assert.deepEqual(due(run({ regs: [G({ registered_on: '2026-07-10', cancelled_on: '2026-08-05' })], from: '2026-07-01', to: '2026-12-31' }), 'GSTR3B_M'), ['2026-07:2026-08-20', '2026-08:2026-09-20']);
  assert.deepEqual(due(run({ e: { incorporated_on: '2026-05-01' } }), 'AOC4'), []);
});

test('dates corrected against the law: March TCS, audit with transfer pricing, partners, and firms with nothing ticked', () => {
  assert.deepEqual(due(run({ e: { profile: { tcs_collector: true } }, from: '2027-04-01', to: '2027-05-31' }), 'TCS_PAY'), ['2027-03:2027-04-30', '2027-04:2027-05-07']);
  const audit = (profile: object) => run({ e: { profile } }).filter((d) => d.rule.obligation_type === 'TAX-AUDIT').map((d) => d.statutory_due);
  assert.deepEqual(audit({ tax_audit: true }), ['2026-09-30']);
  assert.deepEqual(audit({ tax_audit: true, transfer_pricing: true }), ['2026-10-31']);
  // Whatever is or is not ticked, everyone files exactly one return.
  for (const entity_type of ['individual', 'proprietorship', 'huf', 'partnership', 'llp', 'trust', 'society', 'aop', 'private_limited', 'public_limited', 'opc'])
    for (let bits = 0; bits < 16; bits++) {
      const profile = Object.fromEntries(['business_income', 'tax_audit', 'transfer_pricing', 'audited_firm_partner'].filter((_, i) => bits & (1 << i)).map((f) => [f, true]));
      assert.equal(run({ e: { entity_type, profile } }).filter((d) => d.rule.obligation_type === 'ITR').length, 1, `${entity_type} ${JSON.stringify(profile)}`);
    }
  assert.deepEqual(run({ e: { entity_type: 'individual', profile: { business_income: true, audited_firm_partner: true } } }).filter((d) => d.rule.obligation_type === 'ITR').map((d) => d.statutory_due), ['2026-10-31']);
  const cert = (profile: object) => run({ e: { profile }, from: '2026-08-01', to: '2026-08-31' }).filter((d) => d.rule.obligation_type === 'TDS-CERTIFICATE').length;
  assert.deepEqual([cert({ tds_non_resident: true }), cert({ tds_non_resident: true, tds_deductor: true })], [1, 1]);
});

test('tax deducted on salary, or for non-residents only, still has to be paid every month', () => {
  for (const f of ['tds_salary', 'tds_non_resident', 'tds_deductor']) assert.equal(due(run({ e: { profile: { [f]: true } }, from: '2026-07-01', to: '2026-07-31' }), 'TDS_PAY').length, 1, f);
  assert.equal(due(run({ e: { profile: { tds_salary: true, tds_deductor: true } }, from: '2026-07-01', to: '2026-07-31' }), 'TDS_PAY').length, 1);
});

test('a new company closes its first year in the right March, and has longer for its first AGM', () => {
  const roc = (incorporated_on: string, e = {}, to = '2028-03-31') => run({ e: { incorporated_on, ...e }, from: '2026-04-01', to }).filter((d) => ['AOC-4', 'MGT-7'].includes(d.rule.obligation_type)).map((d) => `${d.rule.code} ${d.statutory_due}`);
  // Formed in February 2026: nothing for 2025-26, and its first accounts are for the year to March 2027.
  assert.deepEqual(roc('2026-02-10'), ['AOC4 2028-01-30', 'MGT7 2028-02-29']);
  // Formed in May 2025: first year is 2025-26, first AGM by 31 December 2026.
  assert.deepEqual(roc('2025-05-10', {}, '2027-12-31'), ['AOC4 2027-01-30', 'MGT7 2027-02-28', 'AOC4 2027-10-30', 'MGT7 2027-11-29']);
  assert.deepEqual(roc('2025-05-10', { profile: { agm_dates: { '2025-26': '2026-09-01' } } }, '2027-03-31'), ['AOC4 2026-10-01', 'MGT7 2026-10-31']);
  assert.deepEqual(roc('2015-05-10', { entity_type: 'opc' }, '2027-03-31'), ['AOC4_OPC 2026-09-27', 'MGT7_OPC 2026-11-26']);
});

test('professional tax follows how often the registration files', () => {
  const pt = (state: string, scheme: string) => run({ regs: [G({ type: 'PT', state, scheme })], from: '2026-06-01', to: '2027-05-31' }).filter((d) => d.registration).map((d) => `${d.rule.code} ${d.statutory_due}`);
  assert.equal(pt('Maharashtra', 'regular').length, 12);
  assert.deepEqual(pt('Maharashtra', 'yearly'), ['PT_MH_A 2027-03-15']);
  assert.deepEqual(pt('Karnataka', 'quarterly'), ['PT_KA_Q 2026-06-20', 'PT_KA_Q 2026-09-20', 'PT_KA_Q 2026-12-20', 'PT_KA_Q 2027-03-20', 'PT_KA_A 2027-05-30']);
});

test('every rule shows its law, and the cost of being late is counted from the right day', () => {
  for (const r of RULES) {
    const l = LAW[r.code]!;
    assert.ok(l && /^https:\/\//.test(l.url) && l.ref.length > 5, r.code);
    assert.ok(l.quote || ['unsettled', 'secondary'].includes(l.level), `${r.code} has neither the words nor a warning`);
  }
  assert.deepEqual(Object.keys(LAW).filter((c) => !RULES.some((r) => r.code === c)), []);
  assert.deepEqual([...Object.keys(LATE), ...ANNOUNCED.flatMap((a) => a.rule_codes)].filter((c) => !RULES.some((r) => r.code === c)), []);
  const cost = (rule_code: string, period_key: string, statutory_due: string, on: string, band = 'lt_2cr') => lateCost({ rule_code, period_key, statutory_due, on, band });
  assert.equal(cost('GSTR3B_M', '2026-11', '2026-12-20', '2026-12-25')!.so_far, 250);
  assert.equal(cost('GSTR3B_M', '2026-11', '2026-12-20', '2026-12-20')!.so_far, null);
  assert.equal(cost('GSTR3B_M', '2025-11', '2025-12-20', '2026-12-25')!.so_far, 5000);
  assert.equal(cost('GSTR3B_M', '2025-11', '2025-12-20', '2026-12-25', 'gt_10cr')!.so_far, 10000);
  assert.equal(cost('GSTR9_A', '2025-26', '2026-12-31', '2027-01-10', '5cr_10cr')!.so_far, 1000);
  // The fee is waived until 31 December. After that it runs from the original date, not from January.
  assert.deepEqual([cost('AOC4', '2025-26', '2026-10-30', '2026-12-31')!.so_far, cost('AOC4', '2025-26', '2026-10-30', '2027-01-01')!.so_far, cost('AOC4', '2024-25', '2025-10-30', '2025-11-04')!.so_far], [0, 6300, 500]);
  assert.match(cost('TAX_AUDIT', '2025-26', '2026-09-30', '2026-10-05')!.words, /0\.5% of turnover/);
  assert.match(cost('TAX_AUDIT', '2026-27', '2027-09-30', '2027-10-05')!.words, /75,000/);
  assert.equal(lateCost({ rule_code: null, period_key: null, statutory_due: '2026-01-01', on: '2026-02-01' }), null);
});
