import { parseGstin } from './identifiers.ts';
import { dayInMonth } from '../engine/dates.ts';

/**
 * Checks a client's purchase register against GSTR-2B, the statement of what its suppliers reported.
 * Everything here is plain calculation on two lists, with no database, so that it can be tested by itself.
 * It says what agrees and what does not. It never decides what may be claimed: a person does.
 */

/** Money is in paise. A credit note counts as less than nothing, on both sides. */
export interface Tax { taxable: number; igst: number; cgst: number; sgst: number; cess: number }
export const HEADS = ['igst', 'cgst', 'sgst', 'cess'] as const;
export interface Bill extends Tax {
  gstin: string;
  name: string;
  no: string;
  date: string | null;
  /** Why this one is not an ordinary bill, in the words shown to people. */
  apart?: string;
  /** A change to an earlier document: only the difference counts, and that has to be worked out by hand. */
  amends?: boolean;
  /** The statement itself says that this credit is not available, and why. */
  barred?: string;
  /** How many rows of the register were added together. */
  rows?: number;
  /** A line left over from an earlier month. */
  earlier?: { id: string; period: string };
}
export interface Statement { gstin: string | null; period: string | null; made_on: string | null; bills: Bill[] }

export type Result = 'agree' | 'likely' | 'differs' | 'again' | 'portal_only' | 'books_only' | 'apart' | 'barred';
export interface Line { result: Result; portal: Bill | null; books: Bill | null; reason: string | null; take: Tax }

export const tax = (b: Tax): number => b.igst + b.cgst + b.sgst + b.cess;
const NONE: Tax = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
const only = (b: Tax): Tax => ({ taxable: b.taxable, igst: b.igst, cgst: b.cgst, sgst: b.sgst, cess: b.cess });

// ---------- reading what people and portals write ----------
/** "1,23,456.50", "(1,200)", "₹ 500 Cr" and 1200.5 are all amounts. Anything else is null. */
export function paise(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 100) : null;
  let s = String(v ?? '').trim();
  if (!s || s === '-') return 0;
  // The sign can stand before the rupee mark or after it.
  s = s.replace(/^([(-]?\s*)(?:rs\.?|inr|₹)\s*/i, '$1').replace(/\u2212/g, '-');
  const minus = /^\(.*\)$/.test(s) || /^-|-$/.test(s);
  s = s.replace(/\s*(dr|cr)\.?$/i, '').replace(/[(),₹\s-]/g, '');
  if (!/^\d*\.?\d+$/.test(s) || s.length > 18) return null;
  return Math.round(Number(s) * 100) * (minus ? -1 : 1);
}
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** Dates as India writes them, day first: 05-11-2026, 5/11/26, 05-Nov-2026. Also the ISO form Excel gives. */
export function dateOf(v: unknown): string | null {
  const s = String(v ?? '').trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  let y: number; let mo: number; let d: number;
  if (m) [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  else if ((m = /^(\d{1,2})[-/. ](\d{1,2}|[A-Za-z]{3,9})[-/. ](\d{4}|\d{2})$/.exec(s))) {
    d = Number(m[1]);
    mo = /^\d/.test(m[2]!) ? Number(m[2]) : MONTHS.indexOf(m[2]!.slice(0, 3).toLowerCase()) + 1;
    y = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  } else return null;
  const t = new Date(Date.UTC(y, mo - 1, d));
  return y > 1999 && y < 2100 && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null;
}
const cleanGstin = (v: unknown): string => String(v ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 20);

/** "INV/2026-27/00123" and "inv-2026-27-123" are the same number to a person. "1/11" and "11/1" are not. */
const parts = (no: string): string[] => no.toUpperCase().match(/[A-Z]+|\d+/g) ?? [];
export const numberKey = (no: string): string => parts(no).map((p) => p.replace(/^0+(?=.)/, '')).join('.').replace(/([A-Z])\.|\.(?=[A-Z])/g, '$1');
/** The running number alone: the last group of digits that is not a financial year. */
export function tailKey(no: string): string {
  const digits = parts(no).filter((p) => /^\d/.test(p));
  const plain = digits.filter((p, i) => !(/^20\d\d$/.test(p) || /^(\d\d)(\d\d)$/.test(p) && Number(p.slice(2)) === Number(p.slice(0, 2)) + 1 || /^20(\d\d)(\d\d)$/.test(p) && Number(p.slice(4)) === Number(p.slice(2, 4)) + 1
    || /^\d\d$/.test(p) && (/^\d\d$|^20\d\d$/.test(digits[i + 1] ?? '') && Number(digits[i + 1]!.slice(-2)) === Number(p) + 1 || /^\d\d$|^20\d\d$/.test(digits[i - 1] ?? '') && Number(digits[i - 1]!.slice(-2)) === Number(p) - 1)));
  return (plain.at(-1) ?? digits.at(-1) ?? '').replace(/^0+(?=.)/, '');
}

// ---------- GSTR-2B as the portal gives it ----------
const LATE = 'The statement says no credit: reported after the time limit for the year';
const PLACE = 'The statement says no credit: the place of supply is another State';
const why = (rsn: unknown): string => (/^c$|cut-?off|time limit|annual/i.test(String(rsn ?? '')) ? LATE : /^p$|pos|place/i.test(String(rsn ?? '')) ? PLACE : 'The statement says this credit is not available');
const amount = (x: any, ...keys: string[]): number => { for (const k of keys) if (x[k] !== undefined && x[k] !== null && x[k] !== '') return Math.abs(paise(x[k]) ?? 0); return 0; };
const sum = (list: Tax[]): Tax => list.reduce((a, b) => ({ taxable: a.taxable + b.taxable, igst: a.igst + b.igst, cgst: a.cgst + b.cgst, sgst: a.sgst + b.sgst, cess: a.cess + b.cess }), NONE);
/** Tax sits on the document in newer files and on its rate lines in older ones. */
const taxOf = (x: any): Tax => (Array.isArray(x.items) && x.txval === undefined ? sum(x.items.map(taxOf)) : { taxable: amount(x, 'txval'), igst: amount(x, 'igst', 'iamt'), cgst: amount(x, 'cgst', 'camt'), sgst: amount(x, 'sgst', 'samt'), cess: amount(x, 'cess', 'csamt') });
const signed = (t: Tax, minus: boolean): Tax => (minus ? { taxable: -t.taxable, igst: -t.igst, cgst: -t.cgst, sgst: -t.sgst, cess: -t.cess } : t);
const list = (v: unknown): any[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
const RCM = 'Reverse charge: claim it only after the tax is paid in cash';
const REJECTED = 'Rejected in the Invoice Management System';

export function readStatementJson(raw: string): Statement | null {
  let j: any;
  try { j = JSON.parse(raw); } catch { return null; }
  const data = j?.data ?? j;
  const docs = data?.docdata ?? data;
  if (!docs || typeof docs !== 'object' || !['b2b', 'cdnr', 'b2ba', 'cdnra', 'isd', 'impg'].some((k) => Array.isArray(docs[k]))) return null;
  const bills: Bill[] = [];
  const read = (d: any, rejected: boolean) => {
    const each = (table: string, inner: string, no: string, minus: (x: any) => boolean, amended: ((x: any) => string) | null) => {
      for (const s of list(d[table])) for (const x of list(s[inner] ?? s.inv ?? s.nt)) {
        const barred = String(x.itcavl ?? 'Y').toUpperCase() === 'N' ? why(x.rsn) : undefined;
        bills.push({ gstin: cleanGstin(s.ctin), name: String(s.trdnm ?? '').slice(0, 200), no: String(x[no] ?? '').slice(0, 60), date: dateOf(x.dt), ...signed(taxOf(x), minus(x)),
          ...(rejected ? { barred: REJECTED } : barred ? { barred } : amended ? { apart: amended(x), amends: true } : String(x.rev ?? 'N').toUpperCase() === 'Y' ? { apart: RCM } : {}) });
      }
    };
    const was = (no: string, dt: string) => (x: any) => `The supplier changed an earlier document${x[no] ? `, ${x[no]}${x[dt] ? ` of ${x[dt]}` : ''}` : ''}. Claim only the difference`;
    const credit = (x: any) => String(x.typ ?? 'C').toUpperCase().startsWith('C');
    each('b2b', 'inv', 'inum', () => false, null);
    each('b2ba', 'inv', 'inum', () => false, was('oinum', 'oidt'));
    each('ecom', 'inv', 'inum', () => false, null);
    each('ecoma', 'inv', 'inum', () => false, was('oinum', 'oidt'));
    each('cdnr', 'nt', 'ntnum', credit, null);
    each('cdnra', 'nt', 'ntnum', credit, was('ontnum', 'ontdt'));
    for (const t of ['isd', 'isda']) for (const s of list(d[t])) for (const x of list(s.doclist ?? s.docs ?? s.inv)) bills.push({ gstin: cleanGstin(s.ctin), name: String(s.trdnm ?? '').slice(0, 200), no: String(x.docnum ?? '').slice(0, 60), date: dateOf(x.docdt), ...signed(taxOf(x), /c/i.test(String(x.doctyp ?? '').slice(-1))),
      ...(String(x.itcelg ?? 'Y').toUpperCase() === 'N' ? { barred: why('') } : { apart: 'Credit passed on by an input service distributor' }) });
    for (const t of ['impg', 'impgsez']) for (const s of list(d[t])) for (const x of s.boe ? list(s.boe) : [s]) bills.push({ gstin: cleanGstin(s.ctin), name: String(s.trdnm ?? 'Import of goods').slice(0, 200), no: String(x.boenum ?? '').slice(0, 60), date: dateOf(x.boedt), ...taxOf(x), apart: 'Import: check against the bill of entry' });
  };
  read(docs, false);
  const rejected = data.docRejdata ?? data.docrejdata;
  if (rejected && typeof rejected === 'object') read(rejected, true);
  const p = /^(\d{2})(\d{4})$/.exec(String(data.rtnprd ?? ''));
  return { gstin: parseGstin(String(data.gstin ?? ''))?.gstin ?? null, period: p ? `${p[2]}-${p[1]}` : null, made_on: dateOf(data.gendt), bills };
}

/** The Excel version: one sheet a table, and headings over two rows. Found by what the headings say, not where they are. */
export function readStatementSheets(sheets: { sheet: string; rows: string[][] }[]): Statement | null {
  const bills: Bill[] = [];
  let seen = false;
  for (const { sheet, rows } of sheets) {
    const name = sheet.toUpperCase().replace(/[^A-Z0-9()]/g, '');
    // Reversals take back credit from earlier months. They are not bills, and the return has its own box for them.
    if (/REVERSAL|DNR/.test(name.replace('CDNR', ''))) continue;
    const table = /^B2BA/.test(name) ? 'b2ba' : /CDNRA/.test(name) ? 'cdnra' : /CDNR/.test(name) ? 'cdnr' : /^ECOA/.test(name) ? 'b2ba' : /^(B2B|ECO)/.test(name) ? 'b2b' : /^ISDA/.test(name) ? 'isda' : /^ISD/.test(name) ? 'isd' : /^IMPG/.test(name) ? 'impg' : null;
    if (!table) continue;
    const at = rows.slice(0, 12).findIndex((r) => r.some((c) => /gstin of (the )?(supplier|isd|eco)|icegate|port code/i.test(c)));
    if (at < 0) continue;
    seen = true;
    // The lower row holds the finer heading where there is one. A row with a number in it is already data.
    const lower = (rows[at + 1] ?? []).some((c) => /\d{4,}/.test(c)) ? [] : rows[at + 1] ?? [];
    const head = Array.from({ length: Math.max(rows[at]!.length, lower.length) }, (_, i) => (lower[i] || rows[at]![i] || '').replace(/\s+/g, ' '));
    const cols = (re: RegExp) => head.flatMap((h, i) => (re.test(h) && !/^original/i.test(h) ? [i] : []));
    // An amended table lists the old document first and the new one after it.
    const amended = table.endsWith('a');
    const pick = (re: RegExp, last = amended) => (last ? cols(re).at(-1) : cols(re)[0]);
    const c = {
      gstin: pick(/gstin of/i, false), name: pick(/trade|legal/i), no: pick(/(invoice|note|document|bill of entry|isd.*) ?(number|no)\b|^number$/i), date: pick(/(invoice|note|document) date|^date$|entry date/i), kind: pick(/^note type|isd document type/i),
      rev: pick(/reverse charge/i), taxable: pick(/taxable value/i),
      // The first set is the tax on the document. Notes have a second set, for what the taxpayer said should be reduced.
      igst: pick(/integrated tax/i, false), cgst: pick(/central tax/i, false), sgst: pick(/state.*tax/i, false), cess: pick(/^cess/i, false), itc: pick(/itc availability|eligibility/i), reason: pick(/^reason/i),
    };
    const old = amended ? cols(/(invoice|note|document) ?(number|no)\b/i)[0] : undefined;
    for (const r of rows.slice(at + (lower.length ? 2 : 1))) {
      const v = (k: keyof typeof c) => (c[k] === undefined ? '' : r[c[k]!] ?? '');
      const no = v('no');
      if (!no || (table !== 'impg' && !/^\d{2}[A-Z0-9]{13}$/.test(cleanGstin(v('gstin'))))) continue;
      const t: Tax = { taxable: Math.abs(paise(v('taxable')) ?? 0), igst: Math.abs(paise(v('igst')) ?? 0), cgst: Math.abs(paise(v('cgst')) ?? 0), sgst: Math.abs(paise(v('sgst')) ?? 0), cess: Math.abs(paise(v('cess')) ?? 0) };
      const barred = /^n/i.test(v('itc')) ? why(v('reason')) : undefined;
      bills.push({ gstin: cleanGstin(v('gstin')), name: (v('name') || (table === 'impg' ? 'Import of goods' : '')).slice(0, 200), no: no.slice(0, 60), date: dateOf(v('date')), ...signed(t, /credit/i.test(v('kind'))),
        ...(/REJECT/.test(name) ? { barred: REJECTED } : barred ? { barred } : table === 'isd' || table === 'isda' ? { apart: 'Credit passed on by an input service distributor' } : old !== undefined ? { apart: `The supplier changed an earlier document${r[old] ? `, ${r[old]}` : ''}. Claim only the difference`, amends: true }
          : table === 'impg' ? { apart: 'Import: check against the bill of entry' } : /^y/i.test(v('rev')) ? { apart: RCM } : {}) });
    }
  }
  if (!seen) return null;
  // The first sheet says whose statement it is and for which month.
  const cells = sheets.filter((s) => /read|summary|itc/i.test(s.sheet) || s === sheets[0]).flatMap((s) => s.rows.slice(0, 15).flat()).filter(Boolean);
  const gstin = cells.map((x) => parseGstin(x)).find(Boolean)?.gstin ?? null;
  const fy = cells.map((x) => /^(20\d\d)-\d\d$/.exec(x.trim())).find(Boolean);
  const month = cells.map((x) => (/^[a-z]{3,9}$/i.test(x.trim()) ? MONTHS.indexOf(x.trim().slice(0, 3).toLowerCase()) : -1)).find((x) => x >= 0);
  const made = cells.map((x) => /^\d{1,2}[-/]\d{1,2}[-/]\d{4}$/.test(x.trim()) ? dateOf(x) : null).find(Boolean) ?? null;
  return { gstin, period: fy && month !== undefined ? `${Number(fy[1]) + (month < 3 ? 1 : 0)}-${String(month + 1).padStart(2, '0')}` : null, made_on: made, bills: merge(bills) };
}
/** One document taxed at several rates takes several rows. */
function merge(bills: Bill[]): Bill[] {
  const by = new Map<string, Bill>();
  for (const b of bills) {
    const k = [b.gstin, b.no, b.date, b.apart, b.barred, tax(b) < 0].join('|');
    const was = by.get(k);
    if (was) Object.assign(was, sum([was, b])); else by.set(k, { ...b });
  }
  return [...by.values()];
}

// ---------- the purchase register, which looks different at every client ----------
export const COLUMNS = ['gstin', 'name', 'no', 'date', 'kind', 'taxable', 'igst', 'cgst', 'sgst', 'cess', 'total'] as const;
export type Column = (typeof COLUMNS)[number];
/** What each column of the file holds. Several columns can hold the same tax, one for each rate. */
export type Columns = (Column | null)[];
const HINT: [Column, RegExp][] = [
  ['gstin', /gst ?in|gst (no|number|reg)|uin/i], ['no', /(supplier|vendor|party).*(inv|bill|ref).*(no|num|#)|^(purchase )?(inv|bill|invoice|document|doc)[a-z]*[ .]*(no|num|#)|^ref.*no/i],
  ['date', /(supplier|vendor|party).*(inv|bill).*date|^(inv|bill|invoice|document|doc)[a-z]*[ .]*(date|dt)/i],
  ['igst', /igst|integrated/i], ['cgst', /cgst|central tax/i], ['sgst', /sgst|utgst|state tax/i], ['cess', /cess/i],
  ['kind', /v(ou)?ch(er)? ?type|(doc|document|note|transaction) ?type|^type$/i], ['taxable', /taxable|assessable|basic (value|amount)|net (value|amount)|purchase (value|amount|account)|^value$|^purchases?( @.*)?$/i],
  ['total', /(gross|grand|invoice|bill|total) ?(total|value|amount|amt)|^total$|^amount$/i], ['name', /particular|supplier|vendor|party|(trade|legal) name|^name/i],
];
const FALLBACK: [Column, RegExp][] = [['no', /v(ou)?ch(er)?[ .]*(no|num)/i], ['date', /^date$|v(ou)?ch(er)? date/i]];
export function guessColumns(rows: string[][]): { header: number; columns: Columns } {
  let best = { header: 0, columns: [] as Columns, score: 0 };
  rows.slice(0, 25).forEach((r, header) => {
    const columns: Columns = r.map((h) => (h && !/rate|%$|^\d+$/i.test(h.replace(/@? ?\d+(\.\d+)? ?%/, '')) ? HINT.find(([, re]) => re.test(h))?.[0] ?? null : null));
    // Only a tax can be spread over several columns. For the rest the first heading that fits is used.
    const seen = new Set<Column>();
    columns.forEach((c, i) => { if (!c) return; if (seen.has(c) && !['igst', 'cgst', 'sgst', 'cess', 'taxable'].includes(c)) columns[i] = null; seen.add(c); });
    for (const [c, re] of FALLBACK) if (!seen.has(c)) { const i = r.findIndex((h, k) => !columns[k] && re.test(h)); if (i >= 0) { columns[i] = c; seen.add(c); } }
    if (seen.size > best.score) best = { header, columns, score: seen.size };
  });
  return { header: best.header, columns: best.columns };
}
/** What is still needed before the register can be compared. */
export const lacking = (c: Columns): string | null => (!c.includes('gstin') ? "the supplier's GSTIN" : !c.includes('no') ? 'the bill number' : !(['igst', 'cgst', 'sgst'] as const).some((x) => c.includes(x)) ? 'the tax amounts' : null);

export interface Register { bills: Bill[]; skipped: { row: number; why: string }[]; unregistered: { n: number; value: number } }
export function readRegister(rows: string[][], header: number, columns: Columns): Register {
  const at = (r: string[], c: Column) => { const i = columns.indexOf(c); return i < 0 ? '' : r[i] ?? ''; };
  const money = (r: string[], c: Column): number | null => { let n = 0; for (let i = 0; i < columns.length; i++) if (columns[i] === c) { const v = paise(r[i]); if (v === null) return null; n += v; } return n; };
  const skipped: Register['skipped'] = [];
  const unregistered = { n: 0, value: 0 };
  const by = new Map<string, Bill & { each: string[] }>();
  rows.slice(header + 1).forEach((r, i) => {
    const row = header + i + 2;
    const no = at(r, 'no').replace(/\.0$/, '').slice(0, 60);
    const gstin = cleanGstin(at(r, 'gstin'));
    if (!r.some(Boolean) || (/total/i.test(r.join(' ')) && !gstin)) return;
    const amounts = (['taxable', 'igst', 'cgst', 'sgst', 'cess', 'total'] as const).map((c) => money(r, c));
    if (amounts.includes(null)) { if (gstin || no) skipped.push({ row, why: 'An amount could not be read' }); return; }
    const [taxable, igst, cgst, sgst, cess, total] = amounts as number[];
    const t: Tax = { taxable: columns.includes('taxable') ? taxable! : total! - igst! - cgst! - sgst! - cess!, igst: igst!, cgst: cgst!, sgst: sgst!, cess: cess! };
    if (!t.taxable && !tax(t)) return;
    if (!gstin) { unregistered.n++; unregistered.value += Math.abs(t.taxable); if (tax(t)) skipped.push({ row, why: `Tax of ₹${Math.abs(tax(t)) / 100} with no GSTIN` }); return; }
    if (!no) { skipped.push({ row, why: 'No bill number' }); return; }
    // "Credit Purchase" is a bill bought on credit, not a credit note.
    const note = /(credit|debit|cr\.?|dr\.?)[ -]*(note|memo)|return|^(credit|debit|cn|dn|crn|drn|cdn)$/i.test(at(r, 'kind').trim());
    const minus = tax(t) < 0 || t.taxable < 0 || note;
    const s = minus && !(tax(t) < 0 || t.taxable < 0) ? signed(t, true) : t;
    const k = `${gstin}|${minus}|${numberKey(no)}`;
    const each = JSON.stringify([s, at(r, 'date')]);
    const was = by.get(k);
    if (was) { Object.assign(was, sum([was, s])); was.rows!++; was.each.push(each); } else by.set(k, { gstin, name: at(r, 'name').slice(0, 200), no, date: dateOf(at(r, 'date')), ...s, rows: 1, each: [each] });
  });
  return { bills: [...by.values()].map(({ each, ...b }) => (b.rows! > 1 && new Set(each).size === 1 ? { ...b, apart: 'twice' } : b)), skipped, unregistered };
}

// ---------- putting the two side by side ----------
const near = (a: number, b: number, by: number) => Math.abs(a - b) <= by;
/** People round to the rupee, and so do some billing programs, on each of the taxes. */
const SAME = 200;
const same = (a: Tax, b: Tax) => near(tax(a), tax(b), SAME) && near(a.taxable, b.taxable, 1000);
const heads = (a: Tax, b: Tax) => HEADS.every((h) => near(a[h], b[h], SAME));
const inr = (p: number) => `₹${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(Math.abs(p) / 100)}`;
const keyOf = (b: Bill) => `${b.gstin}|${tax(b) < 0 || b.taxable < 0}`;
export const billKey = (b: Bill): string => `${keyOf(b)}|${numberKey(b.no)}`;

/** A bill that another month has dealt with already. */
export interface Seen { date: string | null; tax: number; month: string; /** 'matched' with a bill, 'claimed' from the statement alone, 'left' out by a person, or marked 'barred' there */ how: 'matched' | 'claimed' | 'left' | 'barred' }
const SAID: Record<Seen['how'], (month: string) => string> = {
  matched: (m) => `Already matched in ${m}. Claiming it again would be a second claim`,
  claimed: (m) => `Already claimed in ${m}, before it was in the books`,
  left: (m) => `Left out in ${m} by someone here. Change it there if it should be claimed`,
  barred: (m) => `The statement for ${m} says no credit on it`,
};
const year = (d: string) => Number(d.slice(0, 4)) - (d.slice(5) < '04' ? 1 : 0);
/** Suppliers start again from 1 every April, so a number means the same bill only within a year, or close to it. */
const sameYear = (a: string | null, b: string | null) => !a || !b || year(a) === year(b) || near(Date.parse(a), Date.parse(b), 62 * 864e5);
const seenIn = (b: Bill, before: Map<string, Seen[]>) => before.get(billKey(b))?.find((x) => (x.date && b.date ? sameYear(x.date, b.date) : near(x.tax, tax(b), SAME)));

/** The part both sides support. The supplier decides which tax it is, so that comes from the statement. */
function supported(p: Bill, b: Bill, swapped: boolean): Tax {
  const less = Math.abs(tax(b)) < Math.abs(tax(p)) && tax(p) > 0;
  if (!less) return only(p);
  if (!swapped) return only(b);
  const most = tax(b);
  return p.igst ? { ...NONE, taxable: b.taxable, igst: most } : { ...NONE, taxable: b.taxable, cgst: Math.floor(most / 2), sgst: Math.floor(most / 2) };
}

/**
 * @param before what other months did, once by the number in the books and once by the number in the statement
 * @returns the lines, and the leftovers of earlier months that this month's own files list again
 */
export function compare(portal: Bill[], books: Bill[], before: { books?: Map<string, Seen[]>; portal?: Map<string, Seen[]> } = {}): Line[] {
  return compareAll(portal, books, before).lines;
}
export function compareAll(portal: Bill[], books: Bill[], before: { books?: Map<string, Seen[]>; portal?: Map<string, Seen[]> } = {}): { lines: Line[]; repeated: string[] } {
  const out: Line[] = [];
  const repeated: string[] = [];
  /** Drops what was settled elsewhere, and earlier leftovers that are in this month's file too: they are one bill, not two. */
  const fresh = (list: Bill[], seen: Map<string, Seen[]> | undefined, side: 'portal' | 'books'): Set<Bill> => {
    const now = new Map<string, Bill[]>();
    for (const b of list) if (!b.earlier && !b.amends) { const k = billKey(b); const l = now.get(k); if (l) l.push(b); else now.set(k, [b]); }
    const keep = new Set<Bill>();
    const newest = [...list.filter((b) => !b.earlier), ...list.filter((b) => b.earlier).reverse()];
    for (const b of newest) {
      const was = seen && !b.earlier && !b.amends ? seenIn(b, seen) : undefined;
      if (was) { out.push({ result: 'again', portal: side === 'portal' ? b : null, books: side === 'books' ? b : null, reason: SAID[was.how](was.month), take: NONE }); continue; }
      if (b.earlier) {
        const k = billKey(b);
        if (now.get(k)?.some((x) => x.date && b.date ? sameYear(x.date, b.date) : near(tax(x), tax(b), SAME))) { repeated.push(b.earlier.id); continue; }
        const l = now.get(k); if (l) l.push(b); else now.set(k, [b]);
      }
      keep.add(b);
    }
    return keep;
  };
  const P = fresh(portal, before.portal, 'portal');
  const B = fresh(books, before.books, 'books');
  const pair = (p: Bill, b: Bill, sure: boolean, note: string | null) => {
    P.delete(p);
    B.delete(b);
    const twice = b.apart === 'twice' && near(tax(b), tax(p) * b.rows!, SAME * b.rows!) && !near(tax(b), tax(p), SAME);
    const reasons = [note, twice ? `Entered ${b.rows === 2 ? 'twice' : `${b.rows} times`} in the books` : null];
    const ok = same(p, b);
    const swapped = !!tax(p) && !!tax(b) && !!p.igst !== !!b.igst;
    const kinds = swapped || (ok && !heads(p, b));
    if (!ok && !twice) reasons.push(near(tax(p), tax(b), SAME) ? `Same tax, but the taxable value in the books is ${b.taxable > p.taxable ? 'higher' : 'lower'} by ${inr(b.taxable - p.taxable)}` : `Tax in the books is ${Math.abs(tax(b)) > Math.abs(tax(p)) ? 'higher' : 'lower'} by ${inr(Math.abs(tax(b)) - Math.abs(tax(p)))}`);
    if (kinds) reasons.push(!swapped ? 'The books split the tax between IGST, CGST, SGST and cess in another way' : p.igst ? 'The supplier charged IGST; the books show CGST and SGST' : 'The supplier charged CGST and SGST; the books show IGST');
    if (b.earlier) reasons.push(`Booked in ${b.earlier.period}; the supplier has reported it now`);
    if (p.earlier) reasons.push(`In the statement for ${p.earlier.period}; booked now`);
    const set = p.barred ? 'barred' : p.apart ? 'apart' : !ok || kinds || twice ? 'differs' : sure ? 'agree' : 'likely';
    out.push({ result: set, portal: p, books: b, reason: [p.barred ?? p.apart, ...reasons].filter(Boolean).join('. ') || null, take: set === 'barred' || p.amends ? NONE : twice || (ok && kinds) ? only(p) : supported(p, b, swapped) });
  };
  /** More bills than this under one key cannot be told apart by it, and trying would take for ever. */
  const CROWD = 40;
  /** Pairs only what has exactly one candidate on each side, so that a guess is never a coin toss. */
  const join = (from: Bill[], kp: (b: Bill) => string[], kb: (b: Bill) => string | null, fits: (p: Bill, b: Bill) => boolean, sure: boolean, note: (p: Bill, b: Bill) => string | null) => {
    const index = new Map<string, Bill[]>();
    const add = (k: string, b: Bill) => { const l = index.get(k); if (l) l.push(b); else index.set(k, [b]); };
    for (const b of B) { const k = kb(b); if (k) { add(k, b); add(`${k}@${b.date}`, b); } }
    const near1 = (p: Bill, k: string): Bill[] => { const l = index.get(k) ?? []; if (l.length <= CROWD) return l; const day = p.date ? index.get(`${k}@${p.date}`) ?? [] : []; return day.length <= CROWD ? day : []; };
    const picks: [Bill, Bill][] = [];
    const wanted = new Map<Bill, number>();
    for (const p of from) {
      if (!P.has(p)) continue;
      let hits = [...new Set(kp(p).flatMap((k) => near1(p, k)))].filter((b) => fits(p, b));
      if (hits.length > 1 && p.date) { const day = hits.filter((b) => b.date === p.date); if (day.length) hits = day; }
      if (hits.length === 1) { picks.push([p, hits[0]!]); wanted.set(hits[0]!, (wanted.get(hits[0]!) ?? 0) + 1); }
    }
    for (const [p, b] of picks) if (wanted.get(b) === 1) pair(p, b, sure, note(p, b));
  };
  const rupees = (b: Bill) => Math.round(tax(b) / 100);
  const wide = (p: Bill, k: (n: number) => string) => [-2, -1, 0, 1, 2].map((d) => k(rupees(p) + d));
  const other = (p: Bill, b: Bill) => `The books say ${b.no}, the supplier says ${p.no}`;
  // A document and its later correction can share a number. The document itself goes first.
  for (const from of [[...P].filter((p) => !p.amends), [...P].filter((p) => p.amends)]) {
    join(from, (p) => [billKey(p)], billKey, (p, b) => sameYear(p.date, b.date), true, () => null);
    join(from, (p) => [billKey(p)], billKey, (p, b) => same(p, b) && !p.earlier && !b.earlier, false, (p, b) => `Same number and amounts, but the books date it ${b.date} and the supplier ${p.date}`);
    join(from, (p) => (tailKey(p.no) ? [`${keyOf(p)}|${tailKey(p.no)}`] : []), (b) => (tailKey(b.no) ? `${keyOf(b)}|${tailKey(b.no)}` : null), (p, b) => same(p, b) && sameYear(p.date, b.date), false, other);
    join(from, (p) => wide(p, (n) => `${keyOf(p)}|${n}`), (b) => (tax(b) ? `${keyOf(b)}|${rupees(b)}` : null), (p, b) => same(p, b) && (!p.date || !b.date || near(Date.parse(p.date), Date.parse(b.date), 62 * 864e5)), false, other);
    // The bill agrees and the GSTIN does not: another State's registration of the same supplier, or a typing mistake.
    join(from, (p) => wide(p, (n) => `${numberKey(p.no)}|${n}`), (b) => (tax(b) ? `${numberKey(b.no)}|${rupees(b)}` : null), (p, b) => same(p, b) && sameYear(p.date, b.date) && (p.gstin.slice(2, 12) === b.gstin.slice(2, 12) || !parseGstin(b.gstin) || (!!p.date && p.date === b.date)), false, (_p, b) => `The books have this under GSTIN ${b.gstin}`);
  }
  for (const p of P) if (!p.earlier) out.push(p.barred ? { result: 'barred', portal: p, books: null, reason: p.barred, take: NONE } : p.apart ? { result: 'apart', portal: p, books: null, reason: p.apart, take: p.amends ? NONE : only(p) }
    : { result: 'portal_only', portal: p, books: null, reason: tax(p) < 0 ? 'A credit note that is not in the books. It lowers the credit' : null, take: only(p) });
  for (const b of B) if (!b.earlier) out.push({ result: 'books_only', portal: null, books: b, reason: parseGstin(b.gstin) ? (b.apart === 'twice' ? `Entered ${b.rows === 2 ? 'twice' : `${b.rows} times`} in the books` : null) : `${b.gstin} is not a valid GSTIN`, take: NONE });
  return { lines: out, repeated };
}

/** The months a return covers: one, or three for a quarter. */
export const monthsOf = (periodKey: string): string[] => {
  const q = /^(\d{4})-\d{2}-Q([1-4])$/.exec(periodKey);
  if (!q) return [periodKey];
  return [0, 1, 2].map((i) => dayInMonth(`${q[1]}-04-01`, (Number(q[2]) - 1) * 3 + i, 1).slice(0, 7));
};
