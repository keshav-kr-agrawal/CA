import type { RuleDefinition } from './rules.ts';

/**
 * The starting set of due-date rules and task templates copied into each new firm.
 *
 * This is seed data, not logic: once a firm exists its administrator edits the firm's own versioned copy
 * (due_rules), and nothing here is read again. Every rule starts UNCONFIRMED and is shown that way until a
 * named person at the firm checks it. Sources were read on 24 December 2026; docs/due-dates.md has the links.
 */
export interface RuleSeed {
  code: string;
  name: string;
  type: string; // obligation type; also the task type
  service: string; // engagement type that has to be active
  portal: 'gst' | 'incometax' | 'mca' | 'traces' | null;
  from: string;
  def: RuleDefinition;
  note: string;
}

const COMPANY = ['private_limited', 'public_limited', 'opc'];
const NON_CORPORATE = ['individual', 'proprietorship', 'huf', 'partnership', 'llp', 'trust', 'society', 'aop'];
const FY2526 = '2025-04-01';
const FY2627 = '2026-04-01';
const GST = 'Checked against published 2026 GST calendars, not against the CBIC notification itself.';
const IT26 = 'Income-tax Act 2025 and Income-tax Rules 2026, in force from 1 April 2026.';

// QRMP GSTR-3B is due on the 22nd or the 24th depending on the State of the GSTIN.
const Q22 = ['Chhattisgarh','Madhya Pradesh','Gujarat','Maharashtra','Karnataka','Goa','Kerala','Tamil Nadu','Telangana','Andhra Pradesh',
  'Dadra and Nagar Haveli and Daman and Diu','Puducherry','Andaman and Nicobar Islands','Lakshadweep'];
const Q24 = ['Himachal Pradesh','Punjab','Uttarakhand','Haryana','Rajasthan','Uttar Pradesh','Bihar','Sikkim','Arunachal Pradesh','Nagaland',
  'Manipur','Mizoram','Tripura','Meghalaya','Assam','West Bengal','Jharkhand','Odisha','Jammu and Kashmir','Ladakh','Chandigarh','Delhi'];

const monthly = (day: number, extra: Partial<RuleDefinition> = {}): RuleDefinition => ({ frequency: 'monthly', due: { months: 1, day }, ...extra });
const quarterly = (months: number, day: number, extra: Partial<RuleDefinition> = {}): RuleDefinition => ({ frequency: 'quarterly', due: { months, day }, ...extra });
const annual = (months: number, day: number, extra: Partial<RuleDefinition> = {}): RuleDefinition => ({ frequency: 'annual', due: { months, day }, ...extra });
const gstin = (...schemes: string[]) => ({ per: 'GSTIN' as const, schemes });
const FIRST_TWO_MONTHS = [4, 5, 7, 8, 10, 11, 1, 2];

export const RULES: RuleSeed[] = [
  // GST
  { code: 'GSTR1_M', name: 'GSTR-1', type: 'GSTR-1', service: 'gst', portal: 'gst', from: FY2526, note: GST, def: monthly(11, { ...gstin('regular'), lead_days: 3 }) },
  { code: 'GSTR3B_M', name: 'GSTR-3B', type: 'GSTR-3B', service: 'gst', portal: 'gst', from: FY2526, note: GST, def: monthly(20, { ...gstin('regular'), lead_days: 4 }) },
  { code: 'IFF_M', name: 'IFF (QRMP)', type: 'IFF', service: 'gst', portal: 'gst', from: FY2526, note: `Optional filing for the first two months of a quarter. ${GST}`, def: monthly(13, { ...gstin('qrmp'), only_months: FIRST_TWO_MONTHS, lead_days: 3 }) },
  { code: 'PMT06_M', name: 'PMT-06 payment (QRMP)', type: 'PMT-06', service: 'gst', portal: 'gst', from: FY2526, note: GST, def: monthly(25, { ...gstin('qrmp'), only_months: FIRST_TWO_MONTHS, lead_days: 3 }) },
  { code: 'GSTR1_Q', name: 'GSTR-1 (quarterly)', type: 'GSTR-1', service: 'gst', portal: 'gst', from: FY2526, note: GST, def: quarterly(1, 13, { ...gstin('qrmp'), lead_days: 3 }) },
  { code: 'GSTR3B_Q22', name: 'GSTR-3B (quarterly)', type: 'GSTR-3B', service: 'gst', portal: 'gst', from: FY2526, note: `States due on the 22nd. Check the State list. ${GST}`, def: quarterly(1, 22, { ...gstin('qrmp'), states: Q22, lead_days: 4 }) },
  { code: 'GSTR3B_Q24', name: 'GSTR-3B (quarterly)', type: 'GSTR-3B', service: 'gst', portal: 'gst', from: FY2526, note: `States due on the 24th. Check the State list. ${GST}`, def: quarterly(1, 24, { ...gstin('qrmp'), states: Q24, lead_days: 4 }) },
  { code: 'CMP08_Q', name: 'CMP-08 (composition)', type: 'CMP-08', service: 'gst', portal: 'gst', from: FY2526, note: GST, def: quarterly(1, 18, { ...gstin('composition'), lead_days: 4 }) },
  { code: 'GSTR4_A', name: 'GSTR-4 (composition annual)', type: 'GSTR-4', service: 'gst', portal: 'gst', from: FY2526, note: GST, def: annual(3, 30, gstin('composition')) },
  { code: 'GSTR9_A', name: 'GSTR-9 annual return', type: 'GSTR-9', service: 'gst', portal: 'gst', from: FY2526, note: 'Rule 80(1) CGST Rules. Exempt up to Rs 2 crore turnover per Notification 15/2025-Central Tax. No extension for FY 2025-26 found as of 24 December 2026.', def: annual(9, 31, { ...gstin('regular', 'qrmp'), turnover_bands: ['2cr_5cr', '5cr_10cr', 'gt_10cr'] }) },
  { code: 'GSTR9C_A', name: 'GSTR-9C reconciliation', type: 'GSTR-9C', service: 'gst', portal: 'gst', from: FY2526, note: 'Turnover above Rs 5 crore. Self-certified. Same date as GSTR-9.', def: annual(9, 31, { ...gstin('regular', 'qrmp'), turnover_bands: ['5cr_10cr', 'gt_10cr'] }) },

  // TDS and TCS
  { code: 'TDS_PAY', name: 'TDS payment', type: 'TDS-PAYMENT', service: 'tds', portal: 'incometax', from: FY2526, note: `Rule 218. 7th of the next month; 30 April for March. ${IT26}`, def: monthly(7, { flags: ['tds_deductor'], by_end_month: { 3: { months: 1, day: 30 } }, lead_days: 2 }) },
  { code: 'TCS_PAY', name: 'TCS payment', type: 'TCS-PAYMENT', service: 'tds', portal: 'incometax', from: FY2526, note: `7th of the next month. Confirm the date for March. ${IT26}`, def: monthly(7, { flags: ['tcs_collector'], lead_days: 2 }) },
  { code: 'TDS_STMT_SAL', name: 'TDS statement, salary (Form 138, was 24Q)', type: 'TDS-SALARY', service: 'tds', portal: 'incometax', from: FY2627, note: `Rule 219. ${IT26}`, def: quarterly(1, 31, { flags: ['tds_salary'], by_end_month: { 3: { months: 2, day: 31 } } }) },
  { code: 'TDS_STMT_NS', name: 'TDS statement, non-salary (Form 140, was 26Q)', type: 'TDS-NON-SALARY', service: 'tds', portal: 'incometax', from: FY2627, note: `Rule 219. ${IT26}`, def: quarterly(1, 31, { flags: ['tds_deductor'], by_end_month: { 3: { months: 2, day: 31 } } }) },
  { code: 'TDS_STMT_NR', name: 'TDS statement, non-residents (Form 144, was 27Q)', type: 'TDS-NON-RESIDENT', service: 'tds', portal: 'incometax', from: FY2627, note: `Rule 219. ${IT26}`, def: quarterly(1, 31, { flags: ['tds_non_resident'], by_end_month: { 3: { months: 2, day: 31 } } }) },
  { code: 'TCS_STMT', name: 'TCS statement (Form 143, was 27EQ)', type: 'TCS-STATEMENT', service: 'tds', portal: 'incometax', from: FY2627, note: `Moved from the 15th to the end of the month under the 2026 Rules, per secondary sources. Confirm. ${IT26}`, def: quarterly(1, 31, { flags: ['tcs_collector'], by_end_month: { 3: { months: 2, day: 31 } } }) },
  { code: 'TDS_CERT_NS', name: 'TDS certificates, non-salary (Form 131, was 16A)', type: 'TDS-CERTIFICATE', service: 'tds', portal: 'traces', from: FY2627, note: 'Rule 215. Within 15 days of the statement due date.', def: quarterly(2, 15, { flags: ['tds_deductor'], by_end_month: { 3: { months: 3, day: 15 } } }) },
  { code: 'TDS_CERT_SAL', name: 'TDS certificates, salary (Form 130, was 16)', type: 'TDS-CERTIFICATE-SALARY', service: 'tds', portal: 'traces', from: FY2526, note: 'Rule 215. 15 June.', def: annual(3, 15, { flags: ['tds_salary'] }) },
  { code: 'TCS_CERT', name: 'TCS certificates (Form 133, was 27D)', type: 'TCS-CERTIFICATE', service: 'tds', portal: 'traces', from: FY2627, note: 'Rule 215. Within 15 days of the statement due date.', def: quarterly(2, 15, { flags: ['tcs_collector'], by_end_month: { 3: { months: 3, day: 15 } } }) },

  // Income tax
  { code: 'ADV_TAX', name: 'Advance tax instalment', type: 'ADVANCE-TAX', service: 'itr', portal: 'incometax', from: FY2526, note: '15 June, 15 September, 15 December, 15 March. Presumptive cases pay once, in March: exclude the other quarters for them.', def: quarterly(0, 15, { flags: ['advance_tax'], lead_days: 5 }) },
  { code: 'TAX_AUDIT', name: 'Tax audit report (Form 26, was 3CD)', type: 'TAX-AUDIT', service: 'tax_audit', portal: 'incometax', from: FY2526, note: 'One month before the return due date. For FY 2025-26, CBDT Circular 7/2026 moved the date to 21 October 2026 for the non-company audit category.', def: annual(6, 30, { flags: ['tax_audit'], lead_days: 21 }) },
  { code: 'TP_REPORT', name: 'Transfer pricing report (Form 48, was 3CEB)', type: 'TP-REPORT', service: 'tax_audit', portal: 'incometax', from: FY2526, note: 'One month before the 30 November return date. The date under the 2026 Rules was not confirmed.', def: annual(7, 31, { flags: ['transfer_pricing'], lead_days: 21 }) },
  { code: 'ITR_BASIC', name: 'Income tax return', type: 'ITR', service: 'itr', portal: 'incometax', from: FY2526, note: '31 July: no business income and no audit. Trusts and societies are kept here because it is the earlier date; confirm.', def: annual(4, 31, { entity_types: ['individual', 'huf', 'trust', 'society', 'aop'], not_flags: ['business_income', 'tax_audit', 'transfer_pricing'], lead_days: 14 }) },
  { code: 'ITR_BUSINESS', name: 'Income tax return (business, no audit)', type: 'ITR', service: 'itr', portal: 'incometax', from: FY2526, note: '31 August from AY 2026-27 (Finance Act 2026); it was 31 July before.', def: annual(5, 31, { entity_types: NON_CORPORATE, flags: ['business_income'], not_flags: ['tax_audit', 'transfer_pricing'], lead_days: 14 }) },
  { code: 'ITR_AUDIT', name: 'Income tax return (audit)', type: 'ITR', service: 'itr', portal: 'incometax', from: FY2526, note: '31 October. For AY 2026-27, CBDT Circular 7/2026 moved it to 21 November 2026 for audited taxpayers other than companies.', def: annual(7, 31, { entity_types: NON_CORPORATE, flags: ['tax_audit'], not_flags: ['transfer_pricing'], lead_days: 14 }) },
  { code: 'ITR_COMPANY', name: 'Income tax return (company)', type: 'ITR', service: 'itr', portal: 'incometax', from: FY2526, note: '31 October, whether or not a tax audit applies.', def: annual(7, 31, { entity_types: COMPANY, not_flags: ['transfer_pricing'], lead_days: 14 }) },
  { code: 'ITR_TP', name: 'Income tax return (transfer pricing)', type: 'ITR', service: 'itr', portal: 'incometax', from: FY2526, note: '30 November where a transfer pricing report is required.', def: annual(8, 30, { flags: ['transfer_pricing'], lead_days: 14 }) },

  // ROC
  { code: 'AOC4', name: 'AOC-4 financial statements', type: 'AOC-4', service: 'roc', portal: 'mca', from: FY2526, note: '30 days from the AGM; 30 October assumes an AGM on 30 September. General Circular 05/2026 waives additional fees for FY 2025-26 until 31 December 2026 without moving the statutory date.', def: annual(7, 30, { entity_types: ['private_limited', 'public_limited'], from_event: { event: 'agm', days: 30 } }) },
  { code: 'AOC4_OPC', name: 'AOC-4 financial statements (OPC)', type: 'AOC-4', service: 'roc', portal: 'mca', from: FY2526, note: '180 days from the end of the financial year.', def: annual(6, 27, { entity_types: ['opc'] }) },
  { code: 'MGT7', name: 'MGT-7 / 7A annual return', type: 'MGT-7', service: 'roc', portal: 'mca', from: FY2526, note: '60 days from the AGM; 29 November assumes an AGM on 30 September. General Circular 05/2026 waives additional fees for FY 2025-26 until 31 January 2027.', def: annual(8, 29, { entity_types: COMPANY, from_event: { event: 'agm', days: 60 } }) },
  { code: 'LLP11', name: 'LLP Form 11 annual return', type: 'LLP-11', service: 'roc', portal: 'mca', from: FY2526, note: '30 May. Not re-checked for 2026.', def: annual(2, 30, { entity_types: ['llp'] }) },
  { code: 'LLP8', name: 'LLP Form 8 accounts and solvency', type: 'LLP-8', service: 'roc', portal: 'mca', from: FY2526, note: '30 October. Not re-checked for 2026.', def: annual(7, 30, { entity_types: ['llp'] }) },
  { code: 'DPT3', name: 'DPT-3 return of deposits', type: 'DPT-3', service: 'roc', portal: 'mca', from: FY2526, note: '30 June. Not re-checked for 2026.', def: annual(3, 30, { entity_types: COMPANY }) },
  { code: 'MSME1', name: 'MSME-1 half-yearly return', type: 'MSME-1', service: 'roc', portal: 'mca', from: FY2526, note: '31 October and 30 April, only where MSME dues are outstanding beyond 45 days. Not re-checked for 2026.', def: { frequency: 'half_yearly', due: { months: 1, day: 31 }, entity_types: COMPANY, flags: ['msme_dues'] } },
  { code: 'DIR3KYC', name: 'DIR-3 KYC', type: 'DIR-3-KYC', service: 'roc', portal: 'mca', from: FY2526, note: 'Once in three years, by 30 June, from 31 March 2026 (G.S.R. 943(E)). Set the year it next falls due on the director.', def: annual(3, 30, { entity_types: ['individual', 'proprietorship'], due_year_field: 'dir3_due_year' }) },

  // Professional tax. Secondary sources disagree for several States.
  ...([['MH', 'Maharashtra', 15, 'Sources say 15th from March 2026; it was the last day of the month before.'], ['KA', 'Karnataka', 20, 'Most sources give the 20th.'],
    ['WB', 'West Bengal', 21, 'Most sources give the 21st.'], ['GJ', 'Gujarat', 15, 'Sources conflict: 15th or month end. The earlier date is used.'],
    ['TG', 'Telangana', 10, 'Most sources give the 10th.']] as const).map(([c, state, d, note]): RuleSeed => ({
    code: `PT_${c}`, name: `Professional tax, ${state}`, type: 'PROFESSIONAL-TAX', service: 'pt', portal: null, from: FY2627,
    note: `${note} Confirm on the State portal.`, def: monthly(d, { per: 'PT', states: [state], lead_days: 3 }),
  })),
];

export interface TemplateSeed {
  type: string;
  title: string;
  adhoc?: boolean;
  docs: (string | [string, 'optional'])[];
  figures?: [string, string][];
  minutes: number;
  signer?: boolean;
  udin?: boolean;
  dsc?: boolean;
  verify?: boolean;
  ack?: string;
}
const GST_FIGURES: [string, string][] = [['taxable', 'Taxable value'], ['output_tax', 'Output tax'], ['itc', 'Input tax credit'], ['cash', 'Tax paid in cash']];
const TDS_FIGURES: [string, string][] = [['paid', 'Amount paid or credited'], ['tds', 'Tax deducted'], ['deposited', 'Tax deposited']];

export const TEMPLATES: TemplateSeed[] = [
  { type: 'GSTR-1', title: 'GSTR-1', docs: ['Sales register', 'Credit and debit notes', ['E-invoice report', 'optional']], figures: [['taxable', 'Taxable value'], ['output_tax', 'Output tax'], ['invoices', 'Number of invoices']], minutes: 60, ack: 'ARN' },
  { type: 'GSTR-3B', title: 'GSTR-3B', docs: ['Sales register', 'Purchase register', ['Bank statement', 'optional']], figures: GST_FIGURES, minutes: 75, ack: 'ARN' },
  { type: 'IFF', title: 'Invoice Furnishing Facility', docs: ['B2B sales invoices'], figures: [['taxable', 'Taxable value'], ['output_tax', 'Output tax']], minutes: 30, ack: 'ARN' },
  { type: 'PMT-06', title: 'PMT-06 payment', docs: [], figures: [['cash', 'Tax paid in cash']], minutes: 20, ack: 'CPIN' },
  { type: 'CMP-08', title: 'CMP-08', docs: ['Turnover summary for the quarter'], figures: [['taxable', 'Turnover'], ['cash', 'Tax paid']], minutes: 40, ack: 'ARN' },
  { type: 'GSTR-4', title: 'GSTR-4', docs: ['Turnover summary for the year', 'Purchase register'], figures: [['taxable', 'Turnover'], ['cash', 'Tax paid']], minutes: 120, ack: 'ARN' },
  { type: 'GSTR-9', title: 'GSTR-9', docs: ['Audited financial statements', 'GSTR-2B reconciliation'], figures: GST_FIGURES, minutes: 360, ack: 'ARN' },
  { type: 'GSTR-9C', title: 'GSTR-9C', docs: ['Audited financial statements', 'Turnover reconciliation'], figures: GST_FIGURES, minutes: 360, signer: true, ack: 'ARN' },
  { type: 'TDS-PAYMENT', title: 'TDS payment', docs: ['TDS working for the month'], figures: TDS_FIGURES, minutes: 30, ack: 'CHALLAN' },
  { type: 'TCS-PAYMENT', title: 'TCS payment', docs: ['TCS working for the month'], figures: TDS_FIGURES, minutes: 30, ack: 'CHALLAN' },
  { type: 'TDS-SALARY', title: 'TDS statement, salary', docs: ['Salary register', 'Challans for the quarter', ['Employee investment declarations', 'optional']], figures: TDS_FIGURES, minutes: 150, ack: 'TOKEN' },
  { type: 'TDS-NON-SALARY', title: 'TDS statement, non-salary', docs: ['Deductee list with PANs', 'Challans for the quarter'], figures: TDS_FIGURES, minutes: 120, ack: 'TOKEN' },
  { type: 'TDS-NON-RESIDENT', title: 'TDS statement, non-residents', docs: ['Remittance details', 'Challans for the quarter'], figures: TDS_FIGURES, minutes: 120, ack: 'TOKEN' },
  { type: 'TCS-STATEMENT', title: 'TCS statement', docs: ['Collectee list with PANs', 'Challans for the quarter'], figures: TDS_FIGURES, minutes: 90, ack: 'TOKEN' },
  { type: 'TDS-CERTIFICATE', title: 'TDS certificates, non-salary', docs: [], minutes: 45, ack: 'TRACES_REQUEST' },
  { type: 'TDS-CERTIFICATE-SALARY', title: 'TDS certificates, salary', docs: [], minutes: 60, ack: 'TRACES_REQUEST' },
  { type: 'TCS-CERTIFICATE', title: 'TCS certificates', docs: [], minutes: 45, ack: 'TRACES_REQUEST' },
  { type: 'ADVANCE-TAX', title: 'Advance tax', docs: ['Income estimate to date'], figures: [['income', 'Estimated income'], ['cash', 'Instalment payable']], minutes: 45, ack: 'CHALLAN' },
  { type: 'ITR', title: 'Income tax return', docs: ['Bank statements', 'AIS and Form 168 (was 26AS)', ['Form 130 (was 16)', 'optional'], ['Capital gains statement', 'optional'], ['Deduction proofs', 'optional'], ['Balance sheet and P&L', 'optional']], figures: [['income', 'Total income'], ['tax', 'Total tax'], ['credits', 'TDS and advance tax'], ['cash', 'Payable or (refund)']], minutes: 150, verify: true, ack: 'ITR_ACK' },
  { type: 'TAX-AUDIT', title: 'Tax audit', docs: ['Trial balance', 'Bank statements and confirmations', 'Fixed asset register', 'Stock statement', 'Loan confirmations'], figures: [['turnover', 'Turnover'], ['profit', 'Net profit'], ['disallowed', 'Disallowances']], minutes: 1200, signer: true, udin: true, dsc: true, ack: 'ITR_ACK' },
  { type: 'TP-REPORT', title: 'Transfer pricing report', docs: ['Related party ledger', 'Transfer pricing study'], figures: [['value', 'Value of international transactions']], minutes: 900, signer: true, udin: true, dsc: true, ack: 'ITR_ACK' },
  { type: 'AOC-4', title: 'AOC-4', docs: ['Signed financial statements', 'Board report', 'AGM notice'], minutes: 90, dsc: true, ack: 'SRN' },
  { type: 'MGT-7', title: 'MGT-7 / 7A', docs: ['Shareholder list', 'AGM minutes'], minutes: 90, dsc: true, ack: 'SRN' },
  { type: 'LLP-11', title: 'LLP Form 11', docs: ['Partner contribution details'], minutes: 60, dsc: true, ack: 'SRN' },
  { type: 'LLP-8', title: 'LLP Form 8', docs: ['Signed financial statements'], minutes: 90, dsc: true, ack: 'SRN' },
  { type: 'DPT-3', title: 'DPT-3', docs: ['Loans and advances schedule'], minutes: 60, dsc: true, ack: 'SRN' },
  { type: 'MSME-1', title: 'MSME-1', docs: ['MSME creditors ageing'], minutes: 45, dsc: true, ack: 'SRN' },
  { type: 'DIR-3-KYC', title: 'DIR-3 KYC', docs: ['PAN', 'Address proof', 'Mobile and email for OTP'], minutes: 20, ack: 'SRN' },
  { type: 'PROFESSIONAL-TAX', title: 'Professional tax', docs: ['Salary register'], figures: [['employees', 'Employees'], ['cash', 'Tax paid']], minutes: 25, ack: 'CHALLAN' },
  { type: 'NOTICE', title: 'Reply to a notice', adhoc: true, docs: ['Copy of the notice', 'Supporting documents'], minutes: 240, signer: true, ack: 'OTHER' },
  { type: 'STATUTORY-AUDIT', title: 'Statutory audit', adhoc: true, docs: ['Trial balance', 'Bank confirmations', 'Fixed asset register', 'Stock statement', 'Management representation letter'], figures: [['turnover', 'Turnover'], ['profit', 'Net profit'], ['net_worth', 'Net worth']], minutes: 2400, signer: true, udin: true },
  { type: 'CERTIFICATE', title: 'Certificate', adhoc: true, docs: ['Request letter', 'Supporting records'], minutes: 90, signer: true, udin: true },
  { type: 'GST-AMENDMENT', title: 'GST registration or amendment', adhoc: true, docs: ['Address proof', 'Authorised signatory details'], minutes: 90, ack: 'ARN' },
  { type: 'ADVISORY', title: 'Advice or other work', adhoc: true, docs: [], minutes: 60 },
];
