export { periodName as period } from '../../server/engine/dates.ts';
export const day = (d: string | null | undefined, year = false): string =>
  d ? new Date(d.length === 10 ? `${d}T00:00:00Z` : d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}), timeZone: d.length === 10 ? 'UTC' : 'Asia/Kolkata' }) : '';
export const time = (d: string): string => new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
export const daysTo = (d: string, today: string): number => Math.round((Date.parse(d) - Date.parse(today)) / 86400000);
export function relative(d: string, today: string): string {
  const n = daysTo(d, today);
  return n === 0 ? 'today' : n === 1 ? 'tomorrow' : n === -1 ? 'yesterday' : n < 0 ? `${-n} days ago` : `in ${n} days`;
}
export const rs = (paise: number | null | undefined, dp = 0): string => (paise === null || paise === undefined ? '' : `₹${new Intl.NumberFormat('en-IN', { minimumFractionDigits: dp, maximumFractionDigits: dp }).format(paise / 100)}`);
export const num = (n: number): string => new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(n);
export const hours = (m: number): string => (m < 60 ? `${m} min` : `${num(Math.round(m / 6) / 10)} h`);
export const size = (b: number): string => (b < 1e6 ? `${Math.max(1, Math.round(b / 1000))} KB` : `${(b / 1e6).toFixed(1)} MB`);
export const words = (s: string): string => { const t = s.replaceAll('_', ' '); return t[0]!.toUpperCase() + t.slice(1); };
export const plural = (n: number, one: string, many = `${one}s`): string => `${num(n)} ${n === 1 ? one : many}`;
export const ENTITY: Record<string, string> = { individual: 'Individual', proprietorship: 'Proprietorship', huf: 'HUF', partnership: 'Partnership', llp: 'LLP', private_limited: 'Private limited', public_limited: 'Public limited', opc: 'One person company', trust: 'Trust', society: 'Society', aop: 'AOP / BOI' };
export const SERVICE: Record<string, string> = { gst: 'GST', tds: 'TDS / TCS', itr: 'Income tax return', tax_audit: 'Tax audit', statutory_audit: 'Statutory audit', roc: 'ROC filings', pt: 'Professional tax', certification: 'Certificates', advisory: 'Advice', notice: 'Notices' };
export const PORTAL: Record<string, string> = { gst: 'GST', incometax: 'Income tax', mca: 'MCA', traces: 'TRACES' };
export const FLAG: Record<string, string> = { business_income: 'Has business income', tax_audit: 'Tax audit applies', tds_deductor: 'Deducts TDS (non-salary)', tds_salary: 'Deducts TDS on salary', tds_non_resident: 'Pays non-residents', tcs_collector: 'Collects TCS', advance_tax: 'Pays advance tax', transfer_pricing: 'Transfer pricing applies', audited_firm_partner: 'Partner in an audited firm', msme_dues: 'MSME dues over 45 days' };
export const TURNOVER: Record<string, string> = { lt_2cr: 'Up to 2 crore', '2cr_5cr': '2 to 5 crore', '5cr_10cr': '5 to 10 crore', gt_10cr: 'Above 10 crore' };
export const SOURCE: Record<string, string> = { referral: 'Referral', walk_in: 'Walk-in', digital: 'Digital', existing_client: 'Existing client', other: 'Other' };
export const BASIS: Record<string, string> = { annual: 'a year', quarterly: 'a quarter', monthly: 'a month', per_filing: 'per filing', hourly: 'an hour', one_time: 'one time' };
export const STATES = ['Andaman and Nicobar Islands','Andhra Pradesh','Arunachal Pradesh','Assam','Bihar','Chandigarh','Chhattisgarh','Dadra and Nagar Haveli and Daman and Diu','Delhi','Goa','Gujarat','Haryana','Himachal Pradesh','Jammu and Kashmir','Jharkhand','Karnataka','Kerala','Ladakh','Lakshadweep','Madhya Pradesh','Maharashtra','Manipur','Meghalaya','Mizoram','Nagaland','Odisha','Puducherry','Punjab','Rajasthan','Sikkim','Tamil Nadu','Telangana','Tripura','Uttar Pradesh','Uttarakhand','West Bengal'];
