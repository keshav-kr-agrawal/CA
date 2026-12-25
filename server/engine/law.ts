import type { Day } from './dates.ts';

/**
 * Where each starting rule comes from, in the law's own words, and what filing late costs.
 * Read on 24 and 25 December 2026. It informs people; no date is calculated from it. docs/due-dates.md explains the levels.
 */
export type Level = 'official' | 'copy' | 'secondary' | 'unsettled';
export interface Law {
  ref: string;
  level: Level;
  url: string;
  quote?: string;
  /** What the quoted words do not cover, or what a person should look at before agreeing. */
  also?: string;
}
export interface Late {
  /** Applies to periods from this one on. */
  since?: string;
  words: string;
  ref: string;
  url: string;
  /** In rupees. `cap` is per return; null means the law sets none. */
  daily?: { rate: number | Record<string, number>; cap: number | null | Record<string, number> };
  /** The authorities take no fee until this day for these periods; after it the count goes back to the original date. */
  waived?: Record<string, { until: Day; ref: string }>;
}

const RULES_PDF = 'https://cbic-gst.gov.in/pdf/24092021-CGST-Rules-2017-Part-A-Rules.pdf';
const CA13 = 'https://indiacode.gov.in/server/api/core/bitstreams/95902c38-5947-4457-a431-5062e234cab0/content';
const LLPA = 'https://indiacode.gov.in/server/api/core/bitstreams/4c276fd9-58d3-4f10-9ba1-760d41f74b43/content';
const FEES = 'https://indiacode.gov.in/server/api/core/bitstreams/1b65824e-5cd5-4f66-8771-67c38252cf21/content';
const LLP_FEES = 'https://thc.nic.in/Central%20Governmental%20Rules/Limited%20Liability%20Partnership%20Rules%2C2009.pdf';
const FINANCE = 'https://www.indiabudget.gov.in/doc/Finance_Bill.pdf';
const PAY = 'https://www.incometax.gov.in/iec/foportal/help/all-topics/e-filing-services/tax-payments-faq';
const RETURNS = 'https://www.incometax.gov.in/iec/foportal/help/all-topics/e-filing-services/%20income%20tax%20returns-faq';
const rule = (n: number) => `https://www.taxheal.com/rule-${n}-income-tax-rules-2026.html`;
const section = (n: number) => `https://www.taxsutra.com/lsi/act/section/print/${n}`;
const form = (n: string) => `https://www.incometax.gov.in/iec/foportal/newformpage/forms/${n}-um`;

const RETURN_TABLE = 'Section 139(1), Explanation 2 (AY 2026-27); section 263(1)(c) of the 2025 Act after that';
const BILL = 'The table was read in the Finance Bill 2026; an official copy of the Act as passed could not be opened.';
const SEVEN = 'For FY 2025-26, CBDT Circular 7/2026 moved it';

export const LAW: Record<string, Law> = {
  GSTR1_M: { ref: 'Section 37(1) CGST Act; Notification 83/2020-Central Tax', level: 'official', url: 'https://gstcouncil.gov.in/sites/default/files/2024-05/notfctn-83-central-tax-english-2020.pdf', quote: 'till the eleventh day of the month succeeding such tax period' },
  GSTR3B_M: { ref: 'Rule 61(1)(i) CGST Rules', level: 'official', url: RULES_PDF, quote: 'for each month, or part thereof, on or before the twentieth day of the month succeeding such month' },
  IFF_M: { ref: 'Rule 59(2) CGST Rules', level: 'official', url: RULES_PDF, quote: 'from the 1st day of the month succeeding such month till the 13th day of the said month', also: 'Optional, up to ₹50 lakh of invoices a month. Whatever is missed goes into the quarterly GSTR-1.' },
  PMT06_M: { ref: 'Rule 61(3) CGST Rules', level: 'official', url: RULES_PDF, quote: 'by depositing the said amount in FORM GST PMT-06, by the twenty fifth day of the month succeeding such month', also: 'Not needed when the ledger balances cover the tax, or there is none.' },
  GSTR1_Q: { ref: 'Notification 83/2020-Central Tax, proviso', level: 'official', url: 'https://gstcouncil.gov.in/sites/default/files/2024-05/notfctn-83-central-tax-english-2020.pdf', quote: 'shall be extended till the thirteenth day of the month succeeding such tax period' },
  GSTR3B_Q22: { ref: 'Rule 61(1)(ii) CGST Rules, table, row 1', level: 'official', url: RULES_PDF, quote: 'Chhattisgarh, Madhya Pradesh, Gujarat, Maharashtra, Karnataka, Goa, Kerala, Tamil Nadu, Telangana, Andhra Pradesh, the Union territories of Daman and Diu and Dadra and Nagar Haveli, Puducherry, Andaman and Nicobar Islands or Lakshadweep … twenty-second day of the month succeeding such quarter' },
  GSTR3B_Q24: { ref: 'Rule 61(1)(ii) CGST Rules, table, row 2', level: 'official', url: RULES_PDF, quote: 'Himachal Pradesh, Punjab, Uttarakhand, Haryana, Rajasthan, Uttar Pradesh, Bihar, Sikkim, Arunachal Pradesh, Nagaland, Manipur, Mizoram, Tripura, Meghalaya, Assam, West Bengal, Jharkhand or Odisha, the Union territories of Jammu and Kashmir, Ladakh, Chandigarh or Delhi … twenty-fourth day' },
  CMP08_Q: { ref: 'Rule 62(1)(i) CGST Rules', level: 'official', url: RULES_PDF, quote: 'in FORM GST CMP-08, till the 18th day of the month succeeding such quarter' },
  GSTR4_A: { ref: 'Rule 62(1)(ii) CGST Rules, proviso added by Notification 12/2024-Central Tax', level: 'official', url: 'https://gstcouncil.gov.in/sites/default/files/2024-09/central-tax-12-2024-11072024.pdf', quote: 'for a financial year from FY 2024-25 onwards shall be required to be furnished by the registered person till the thirtieth day of June following the end of such financial year' },
  GSTR9_A: { ref: 'Section 44 CGST Act; rule 80(1) CGST Rules', level: 'official', url: RULES_PDF, quote: 'in FORM GSTR-9 on or before the thirty-first day of December following the end of such financial year', also: 'Turnover up to ₹2 crore is exempt from FY 2024-25 (Notification 15/2025-Central Tax). No extension for FY 2025-26 was found as of 25 December 2026.' },
  GSTR9C_A: { ref: 'Rule 80(3) CGST Rules', level: 'official', url: RULES_PDF, quote: 'whose aggregate turnover during a financial year exceeds five crore rupees, shall also furnish a self-certified reconciliation statement … on or before the thirty-first day of December' },

  TDS_PAY: { ref: 'Section 397(3)(a) of the 2025 Act; rule 218(2)', level: 'copy', url: rule(218), quote: 'on or before 30th April, where the income or amount is credited or paid, or debited or received in the month of March … in any other case, on or before seven days from the end of the month', also: 'Government offices have the 7th for March as well. Property, rent and contractor payments by individuals (Form 141) have 30 days.' },
  TCS_PAY: { ref: 'Section 397(3)(a) of the 2025 Act; rule 218(2)', level: 'copy', url: rule(218), quote: 'All sums deducted or collected … on or before 30th April, where the income or amount is credited or paid, or debited or received in the month of March … in any other case, on or before seven days from the end of the month', also: 'TCS for March used to be due on 7 April under the old rules. The new rule treats it like TDS.' },
  TDS_STMT_SAL: { ref: 'Section 397(3)(b) of the 2025 Act; rule 219', level: 'official', url: form('form138'), quote: '31st July of the financial year … 31st October of the financial year … 31st January of the financial year … 31st May of the following financial year' },
  TDS_STMT_NS: { ref: 'Section 397(3)(b) of the 2025 Act; rule 219', level: 'official', url: form('form140'), quote: '31st July of the financial year … 31st October of the financial year … 31st January of the financial year … 31st May of the following financial year' },
  TDS_STMT_NR: { ref: 'Section 397(3)(b) of the 2025 Act; rule 219', level: 'official', url: form('form144'), quote: '31st July of the financial year … 31st October of the financial year … 31st January of the financial year … 31st May of the following financial year' },
  TCS_STMT: { ref: 'Section 397(3)(b) of the 2025 Act; rule 219', level: 'official', url: form('from143'), quote: '31st July of the financial year … 31st October of the financial year … 31st January of the financial year … 31st May of the following financial year', also: 'It was the 15th under the old rules.' },
  TDS_CERT_NS: { ref: 'Section 395(4) of the 2025 Act; rule 215(1), table', level: 'copy', url: rule(215), quote: 'Within fifteen days from the due date for furnishing statement of tax deducted at source under rule 219.' },
  TDS_CERT_NR: { ref: 'Section 395(4) of the 2025 Act; rule 215(1), table', level: 'copy', url: rule(215), quote: 'Within fifteen days from the due date for furnishing statement of tax deducted at source under rule 219.' },
  TDS_CERT_SAL: { ref: 'Section 395(4) of the 2025 Act; rule 215(1), table', level: 'copy', url: rule(215), quote: 'By the 15th June of the financial year immediately following the tax year in which the income was paid and tax deducted.', also: 'For FY 2025-26 the certificate is still Form 16.' },
  TCS_CERT: { ref: 'Section 395(4) of the 2025 Act; rule 215(1), table', level: 'copy', url: rule(215), quote: 'Within fifteen days from the due date for furnishing statement' , also: 'The row for tax collected has the same fifteen days.' },

  ADV_TAX: { ref: 'Section 408 of the 2025 Act (211 before)', level: 'copy', url: section(147095), quote: 'On or before the 15th June. Not less than 15% of such advance tax.', also: 'Then 45% by 15 September, 75% by 15 December and all of it by 15 March. Presumptive cases pay once, by 15 March: exclude the other quarters for them.' },
  TAX_AUDIT: { ref: 'Section 44AB (AY 2026-27); section 63 of the 2025 Act after that', level: 'official', url: 'https://www.incometax.gov.in/iec/foportal/help/all-topics/e-filing-services/%20income%20tax%20forms-faq', quote: 'The due date for filing the tax audit report for AY 2026-27 is 30th September, 2026 … for Tax Year 2026-27 shall be 30th September, 2027', also: `${SEVEN} to 21 October 2026, for companies as well. Forms 3CA, 3CB and 3CD apply to FY 2025-26; Form 26 starts with FY 2026-27.` },
  TAX_AUDIT_TP: { ref: 'Section 44AB (AY 2026-27); section 63 of the 2025 Act after that', level: 'copy', url: section(146581), quote: 'the date one month prior to the due date for furnishing the return of income under section 263(1)', also: 'The return is due on 30 November where transfer pricing applies, so the audit report is due on 31 October. Circular 7/2026 did not extend these cases.' },
  TP_REPORT: { ref: 'Section 92E (AY 2026-27); rule 85(2) of the 2026 Rules after that', level: 'copy', url: 'https://www.taxheal.com/rule-85-income-tax-rules-2026-report-from-an-accountant-to-be-furnished-under-section-172.html', quote: 'shall be furnished at least one month prior to the due date of furnishing return of income as per section 263(1)(c)', also: 'Form 3CEB applies to FY 2025-26; Form 48 starts with FY 2026-27.' },
  ITR_BASIC: { ref: `${RETURN_TABLE}, row 4`, level: 'official', url: FINANCE, quote: 'Any other assessee. … 31st July.', also: `A trust or society audited under any law is due on 31 October: tick “Tax audit applies” for it. ${BILL}` },
  ITR_BUSINESS: { ref: `${RETURN_TABLE}, row 3`, level: 'official', url: FINANCE, quote: '31st August.', also: `Business or professional income without an audit, and partners of firms that are not audited. ${BILL}` },
  ITR_AUDIT: { ref: `${RETURN_TABLE}, row 2`, level: 'official', url: FINANCE, quote: 'Assessee (other than a company) whose accounts are required to be audited under this Act or under any other law … 31st October.', also: `${SEVEN} to 21 November 2026. ${BILL}` },
  ITR_PARTNER: { ref: `${RETURN_TABLE}, row 2`, level: 'official', url: FINANCE, quote: '31st October.', also: `A partner of a firm that must be audited follows the firm. ${SEVEN} to 21 November 2026. ${BILL}` },
  ITR_COMPANY: { ref: `${RETURN_TABLE}, row 2`, level: 'official', url: FINANCE, quote: 'Company … 31st October.', also: `${SEVEN} to 21 November 2026 for companies without transfer pricing. ${BILL}` },
  ITR_TP: { ref: `${RETURN_TABLE}, row 1`, level: 'official', url: FINANCE, quote: '30th November.', also: `Not extended by Circular 7/2026. ${BILL}` },

  AOC4: { ref: 'Section 137(1) and (2) Companies Act', level: 'official', url: CA13, quote: 'shall be filed with the Registrar within thirty days of the date of annual general meeting', also: 'Record the AGM date on the client for the exact day. Without one, 30 September is assumed, or 31 December for a first AGM.' },
  AOC4_OPC: { ref: 'Section 137(1) Companies Act, proviso', level: 'official', url: CA13, quote: 'within one hundred eighty days from the closure of the financial year' },
  MGT7: { ref: 'Section 92(4) Companies Act', level: 'official', url: CA13, quote: 'within sixty days from the date on which the annual general meeting is held or where no annual general meeting is held in any year within sixty days from the date on which the annual general meeting should have been held', also: 'Record the AGM date on the client for the exact day.' },
  MGT7_OPC: { ref: 'Section 92(4) Companies Act', level: 'unsettled', url: CA13, quote: 'within sixty days from the date on which the annual general meeting is held', also: 'A one-person company holds no AGM, so the section gives it no clear day. This uses 60 days after its AOC-4 date, which is the earliest reading. Many use 29 November.' },
  LLP11: { ref: 'Section 35(1) LLP Act; rule 25(1) LLP Rules', level: 'official', url: LLPA, quote: 'shall file an annual return duly authenticated with the Registrar within sixty days of closure of its financial year', also: 'An LLP formed after 30 September may close its first year in the March after next. Exclude the first one if it does.' },
  LLP8: { ref: 'Section 34(3) LLP Act; rule 24(4) LLP Rules', level: 'copy', url: 'https://taxindiaonline.com/RC2/pdfdocs/llp_rules.pdf', quote: 'within a period of thirty days from the end of six months of the financial year to which the Statement of Account and Solvency relates' },
  DPT3: { ref: 'Rule 16, Companies (Acceptance of Deposits) Rules', level: 'copy', url: 'https://ca2013.com/rule-16-companies-acceptance-of-deposits-rules-2014/', quote: 'shall on or before the 30th day of June, of every year, file with the Registrar, a return in Form DPT-3', also: 'Government companies do not file it.' },
  MSME1: { ref: 'Specified Companies Order 2019, paragraph 3 (S.O. 368(E))', level: 'official', url: 'https://indiacode.gov.in/server/api/core/bitstreams/e3552d97-8223-4835-8456-fc64f3e5b5b0/content', quote: 'by 31st October for the period from April to September and by 30th April for the period from October to March', also: 'Only companies that owe a micro or small enterprise for more than 45 days.' },
  DIR3KYC: { ref: 'Rule 12A(1), Directors Rules, as replaced by G.S.R. 943(E)', level: 'official', url: 'https://www.thc.nic.in/Central%20Governmental%20Rules%5CCompanies%20Appointment%20and%20Qualification%20of%20Directors%20Rules,%202014.pdf', quote: 'shall file KYC intimation in Form No. DIR-3 KYC Web to the Central Government on or before the 30th June of the immediately following every third consecutive financial year', also: 'ICAI says 30 June 2028 for directors whose KYC was up to date in January 2026. A change of mobile, email or address must be filed within 30 days.' },

  PT_MH: { ref: 'Rule 11(3)(c), Maharashtra Profession Tax Rules, amended 28 February 2026', level: 'copy', url: 'https://taxguru.in/goods-and-service-tax/maharashtra-advances-profession-tax-due-dates-15th.html', quote: 'in clause (c), for the words ‘last date’ the figures and words ‘15th day’ shall be substituted', also: 'The April salary goes into the return due on 15 May.' },
  PT_MH_A: { ref: 'Rule 11(3)(a), Maharashtra Profession Tax Rules', level: 'secondary', url: 'https://taxguru.in/goods-and-service-tax/maharashtra-advances-profession-tax-due-dates-15th.html', also: 'For small employers, reported as less than ₹1,00,000 of tax in the year before. The current limit was not read in the rule itself.' },
  PT_KA: { ref: 'Section 6A(1), Karnataka Act 35 of 1976', level: 'copy', url: 'https://prsindia.org/files/bills_acts/acts_states/karnataka/1976/1976KR35.pdf', quote: 'shall furnish to the assessing authority within twenty days of the expiry of a month, a statement in the prescribed form' },
  PT_KA_Q: { ref: 'Section 6A(1), Karnataka Act 35 of 1976', level: 'copy', url: 'https://prsindia.org/files/bills_acts/acts_states/karnataka/1976/1976KR35.pdf', quote: 'within twenty days of expiry of a quarter', also: 'For employers deducting not more than ₹5,000 in a month. The quarters end in May, August, November and February.' },
  PT_KA_A: { ref: 'Section 6, Karnataka Act 35 of 1976', level: 'copy', url: 'https://prsindia.org/files/bills_acts/acts_states/karnataka/1976/1976KR35.pdf', quote: 'within sixty days of the expiry of the year' },
  PT_WB: { ref: 'Rule 12, West Bengal Profession Tax Rules, replaced by Notification 663-FT of 2023', level: 'unsettled', url: 'https://comtax.wb.gov.in/notification/663-FT_20230424.pdf', also: 'The notification could not be opened. Summaries give 21 days for the first eleven months, so March may be different.' },
  PT_GJ: { ref: 'Rule 11, Gujarat Profession Tax Rules 1976', level: 'unsettled', url: 'https://www.greythr.com/wiki/acts/professional-tax-gujarat/', also: 'The rule could not be opened. Secondary sources say 15 days, and that small employers file once a year.' },
  PT_TG: { ref: 'Rules 12 and 13, Telangana Profession Tax Rules 1987', level: 'unsettled', url: 'https://www.simpliance.in/professional-tax-detail/telangana', also: 'The text that could be read names no day for private employers. The 10th comes from secondary sources.' },
};

// ---------- what being late costs ----------
const GST_CAPS = { lt_2cr: 5000, '2cr_5cr': 5000, '5cr_10cr': 10000, gt_10cr: 10000 };
const gst = (n: number, interest: boolean): Late => ({ daily: { rate: 50, cap: GST_CAPS }, ref: `Notification ${n}/2021-Central Tax`, url: `https://cbic-gst.gov.in/pdf/central-tax/notfctn-${n}-central-tax-english-2021.pdf`,
  words: `₹50 a day, ₹20 for a nil return. At most ₹2,000 up to ₹1.5 crore turnover, ₹5,000 up to ₹5 crore, ₹10,000 above, and ₹500 for a nil return.${interest ? ' Interest at 18% a year on tax paid late in cash.' : ''}` });
const INTEREST: Late = { words: 'No fee was found. Interest at 18% a year on tax paid late.', ref: 'Section 50(1) CGST Act; Notification 13/2017-Central Tax', url: 'https://gstcouncil.gov.in/sites/default/files/2024-04/notfctn-13-central-tax-english.pdf' };
const GSTR9: Late = { daily: { rate: { '2cr_5cr': 50, '5cr_10cr': 100, gt_10cr: 100 }, cap: null }, words: '₹50 a day up to ₹5 crore turnover, ₹100 up to ₹20 crore, ₹200 above. At most 0.04% of turnover in the State, or 0.5% above ₹20 crore. It runs until GSTR-9C is filed too, where that is due.', ref: 'Section 47(2) CGST Act; Notification 7/2023-Central Tax; Circular 246/03/2025', url: 'https://gstcouncil.gov.in/sites/default/files/2024-05/07_eng.pdf' };
const DEPOSIT: Late = { words: 'Interest at 1.5% for each month or part of one, from the day the tax was taken to the day it is paid.', ref: 'Section 398(3) of the 2025 Act (201(1A) before)', url: PAY };
const STATEMENT: Late = { daily: { rate: 200, cap: null }, words: '₹200 a day, never more than the tax in the statement. A penalty of ₹10,000 to ₹1,00,000 can follow after a month.', ref: 'Section 427 of the 2025 Act (234E before)', url: section(147119) };
const CERTIFICATE: Late = { words: 'A penalty of ₹500 a day can be charged, never more than the tax in it.', ref: 'Section 465(2) of the 2025 Act (272A(2) before)', url: section(147157) };
const RETURN: Late = { words: '₹5,000, or ₹1,000 if total income is up to ₹5 lakh. Interest at 1% a month on unpaid tax.', ref: 'Section 428 of the 2025 Act (234F before); section 423 (234A before)', url: RETURNS };
const roc = (year: string, until: Day): Late => ({ daily: { rate: 100, cap: null }, words: '₹100 a day, with no upper limit. Separate penalties can follow.', ref: 'Section 403 Companies Act; fee rules, G.S.R. 435(E)', url: FEES, waived: { [year]: { until, ref: 'MCA General Circular 05/2026' } } });
const LLP: Late = { words: 'A multiple of the normal fee: up to 30 times, or 15 for a small LLP, and more by the day after 360 days. A penalty of ₹100 a day can follow.', ref: 'LLP (Amendment) Rules 2022, Annexure A', url: LLP_FEES };

export const LATE: Record<string, Late | Late[]> = {
  GSTR1_M: gst(20, false), GSTR1_Q: gst(20, false), GSTR3B_M: gst(19, true), GSTR3B_Q22: gst(19, true), GSTR3B_Q24: gst(19, true), PMT06_M: INTEREST, CMP08_Q: INTEREST,
  GSTR4_A: { daily: { rate: 50, cap: 2000 }, words: '₹50 a day up to ₹2,000. For a nil return, ₹20 a day up to ₹500.', ref: 'Notifications 73/2017 and 21/2021-Central Tax', url: 'https://cbic-gst.gov.in/pdf/central-tax/notfctn-21-central-tax-english-2021.pdf' },
  GSTR9_A: GSTR9, GSTR9C_A: { ...GSTR9, daily: undefined, words: 'No fee of its own, but the GSTR-9 fee keeps running until this is filed.' },
  TDS_PAY: DEPOSIT, TCS_PAY: DEPOSIT, TDS_STMT_SAL: STATEMENT, TDS_STMT_NS: STATEMENT, TDS_STMT_NR: STATEMENT, TCS_STMT: STATEMENT, TDS_CERT_NS: CERTIFICATE, TDS_CERT_NR: CERTIFICATE, TDS_CERT_SAL: CERTIFICATE, TCS_CERT: CERTIFICATE,
  ADV_TAX: { words: 'Interest on the shortfall: 3% for each of the first three instalments, 1% for March. More if less than 90% is paid by the end of the year.', ref: 'Sections 425 and 424 of the 2025 Act (234C and 234B before)', url: section(147117) },
  ...Object.fromEntries(['TAX_AUDIT', 'TAX_AUDIT_TP'].map((c) => [c, [
    { words: 'A penalty of 0.5% of turnover, at most ₹1,50,000, can be charged.', ref: 'Section 271B', url: 'https://taxguru.in/income-tax/penalties-prosecutions-income-tax-act-1961.html' },
    { since: '2026-27', words: 'A fee of ₹75,000 for up to a month, ₹1,50,000 after that.', ref: 'Section 428(c) of the 2025 Act', url: section(147120) }]])),
  TP_REPORT: [{ words: 'A penalty of ₹1,00,000 can be charged.', ref: 'Section 271BA', url: 'https://taxguru.in/income-tax/penalties-prosecutions-income-tax-act-1961.html' },
    { since: '2026-27', words: 'A fee of ₹50,000 for up to a month, ₹1,00,000 after that.', ref: 'Section 428(d) of the 2025 Act', url: section(147120) }],
  ITR_BASIC: RETURN, ITR_BUSINESS: RETURN, ITR_AUDIT: RETURN, ITR_PARTNER: RETURN, ITR_COMPANY: RETURN, ITR_TP: RETURN,
  AOC4: roc('2025-26', '2026-12-31'), AOC4_OPC: roc('2025-26', '2026-12-31'), MGT7: roc('2025-26', '2027-01-31'), MGT7_OPC: roc('2025-26', '2027-01-31'),
  LLP11: LLP, LLP8: LLP,
  DPT3: { words: 'Twice the normal fee for up to 30 days, rising to 12 times after 180 days. The normal fee is ₹200 to ₹600 by share capital.', ref: 'Companies fee rules, as amended in 2022', url: 'https://indiacode.gov.in/server/api/core/bitstreams/350afc7e-d33b-4e73-a166-5a6e549abeed/content' },
  MSME1: { words: 'A penalty of ₹20,000 and ₹1,000 a day after that, at most ₹3,00,000, on the company and on each officer.', ref: 'Section 405(4) Companies Act', url: CA13 },
  DIR3KYC: { words: '₹5,000, and the DIN stops working until it is paid.', ref: 'Fee rules, G.S.R. 300(E) of 21 April 2026', url: 'https://ca2013.com/wp-content/uploads/2026/04/MCA-notification-dated-23-04-2026.pdf' },
  PT_KA: { words: 'Interest at 1.5% a month, and a penalty of 10%.', ref: 'Sections 11(2) and 12, Karnataka Act 35 of 1976', url: 'https://prsindia.org/files/bills_acts/acts_states/karnataka/1976/1976KR35.pdf' },
  PT_WB: { words: 'Interest at 1% a month, and up to ₹200 for each month of delay.', ref: 'Sections 6(2) and 9(2), West Bengal Act', url: 'https://indiankanoon.org/doc/133014301/' },
  PT_GJ: { words: 'Interest at 1.5% a month.', ref: 'Section 9(1), Gujarat Act', url: 'https://indiankanoon.org/doc/110548656/' },
};
LATE.PT_KA_Q = LATE.PT_KA!;
LATE.PT_KA_A = LATE.PT_KA!;

export interface LateCost { words: string; ref: string; url: string; per_day: number | null; days: number; so_far: number | null; waived: { until: Day; ref: string } | null }
/** What one late filing has cost by a given day, in rupees, for an ordinary return that is not nil. An estimate: the portal decides. */
export function lateCost(x: { rule_code: string | null; period_key: string | null; band?: string | null; statutory_due: Day; on: Day }): LateCost | null {
  const all = x.rule_code ? LATE[x.rule_code] : undefined;
  if (!all) return null;
  const late = (Array.isArray(all) ? all : [all]).filter((l) => !l.since || (x.period_key ?? '') >= l.since).at(-1)!;
  const days = Math.max(0, Math.round((Date.parse(x.on) - Date.parse(x.statutory_due)) / 86400_000));
  const pick = (v: number | null | Record<string, number>) => (v === null || typeof v === 'number' ? v : (v[x.band ?? ''] ?? null));
  const rate = late.daily ? pick(late.daily.rate) : null;
  const cap = late.daily ? pick(late.daily.cap) : null;
  const w = late.waived?.[x.period_key ?? ''];
  const waived = w && x.on <= w.until ? w : null;
  return { words: late.words, ref: late.ref, url: late.url, per_day: rate, days, so_far: rate === null || !days ? null : waived ? 0 : Math.min(days * rate, cap ?? Infinity), waived };
}

/** Extensions already announced, offered to each firm to record. Nothing moves until somebody at the firm says so. */
export const ANNOUNCED = [
  { rule_codes: ['TAX_AUDIT'], period_key: '2025-26', new_due_date: '2026-10-21', reason: 'Tax audit reports, extended for everyone without transfer pricing, companies too', notification_ref: 'CBDT Circular 7/2026', url: 'https://www.incometax.gov.in/iec/foportal/sites/default/files/2026-09/Circular-7-2026.pdf' },
  { rule_codes: ['ITR_AUDIT', 'ITR_COMPANY', 'ITR_PARTNER'], period_key: '2025-26', new_due_date: '2026-11-21', reason: 'Returns of companies, audited taxpayers and their partners, without transfer pricing', notification_ref: 'CBDT Circular 7/2026', url: 'https://www.incometax.gov.in/iec/foportal/sites/default/files/2026-09/Circular-7-2026.pdf' },
];
