import { AppError } from '../errors.ts';

/** GSTIN: 2-digit State code, 10-character PAN, entity number, Z, check character. */
export const STATES: Record<string, string> = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan',
  '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya',
  '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat',
  '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu',
  '34': 'Puducherry', '35': 'Andaman and Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh', '97': 'Other Territory',
};
export const STATE_NAMES = Object.values(STATES).filter((s) => s !== 'Other Territory').sort();

const CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export function gstinCheckChar(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const p = CHARS.indexOf(first14[i]!) * (i % 2 ? 2 : 1);
    sum += Math.floor(p / 36) + (p % 36);
  }
  return CHARS[(36 - (sum % 36)) % 36]!;
}
export function parseGstin(raw: string): { gstin: string; pan: string; state: string } | null {
  const g = raw.trim().toUpperCase().replace(/\s/g, '');
  const state = STATES[g.slice(0, 2)];
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/.test(g) || !state || gstinCheckChar(g.slice(0, 14)) !== g[14]) return null;
  return { gstin: g, pan: g.slice(2, 12), state };
}
export const isPan = (s: string): boolean => /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(s);

/** The fourth letter of a PAN says what kind of person holds it. Used to catch typing mistakes. */
const PAN_KIND: Record<string, string[]> = {
  P: ['individual', 'proprietorship'], H: ['huf'], F: ['partnership', 'llp'], C: ['private_limited', 'public_limited', 'opc'], T: ['trust', 'society'], A: ['aop', 'society', 'trust'],
};
export const panFits = (pan: string, entityType: string): boolean => PAN_KIND[pan[3]!]?.includes(entityType) ?? true;
export const maskPan = (pan: string | null): string | null => pan && `${pan.slice(0, 2)}xxxxxx${pan.slice(-2)}`;

const ACK: Record<string, [RegExp, string]> = {
  ARN: [/^[A-Z]{2}[0-9A-Z]{13}$/, 'An ARN is 15 characters and starts with two letters'],
  ITR_ACK: [/^\d{15}$/, 'An income tax acknowledgement number is 15 digits'],
  SRN: [/^[A-Z]{1,2}\d{7,8}$/, 'An SRN is one or two letters followed by 7 or 8 digits'],
  TOKEN: [/^\d{15}$/, 'A TDS statement token or receipt number is 15 digits'],
  CPIN: [/^\d{14}$/, 'A CPIN is 14 digits'],
  CHALLAN: [/^[0-9A-Z/ -]{5,40}$/, 'Enter the BSR code, date and challan number, or the CIN'],
  TRACES_REQUEST: [/^\d{4,15}$/, 'Enter the TRACES request number'],
  OTHER: [/^.{3,60}$/, 'Enter the reference number'],
};
export function checkAck(type: string, raw: string): string {
  const v = raw.trim().toUpperCase();
  const [re, message] = ACK[type] ?? ACK.OTHER!;
  if (!re.test(v)) throw new AppError(422, message);
  return v;
}

/** What an acknowledgement looks like inside a file, and a word the file has to carry before a plain number is believed. */
const IN_TEXT: Record<string, [RegExp, RegExp]> = {
  ARN: [/\b[A-Z]{2}\d{2}(?:0[1-9]|1[0-2])\d{8}[0-9A-Z]\b/g, /./],
  ITR_ACK: [/\b\d{15}\b/g, /acknowledg/i],
  TOKEN: [/\b\d{15}\b/g, /token|receipt/i],
  SRN: [/\b[A-Z]{1,2}\d{7,8}\b/g, /\bSRN\b|service request/i],
};
/** Candidates found in a document's text, each with the words around it. Only ever a suggestion for a person to check. */
export function findAcks(type: string | null, body: string): { value: string; around: string }[] {
  const p = IN_TEXT[type ?? ''];
  if (!p || !p[1].test(body)) return [];
  const out = new Map<string, string>();
  for (const m of body.matchAll(p[0])) if (!out.has(m[0])) out.set(m[0], body.slice(Math.max(0, m.index - 60), m.index + m[0].length + 40).replace(/\s+/g, ' ').trim());
  // Several different numbers in one file is a list, not an acknowledgement.
  return out.size > 3 ? [] : [...out].map(([value, around]) => ({ value, around }));
}
