import { randomUUID } from 'node:crypto';
import { buildApp } from './app.ts';
import { config } from './config.ts';
import { createFirm } from './create-firm.ts';
import { hashPassword } from './crypto.ts';
import { pool, preAuth } from './db.ts';
import { gstinCheckChar } from './domain/identifiers.ts';
import { stopJobs } from './jobs.ts';

/**
 * A made-up firm to look around in. Every name, PAN and number is invented.
 * It goes through the same API as a person would, so it doubles as an end-to-end check.
 */
if (config.production) throw new Error('The demo firm has a published password. It cannot be created in production.');
const PASSWORD = 'demo practice 2026';
const mail = (n: string) => `${n}@demo.example`;
if ((await preAuth('select * from auth_user_by_email($1)', [mail('meera')])).length) {
  console.log('The demo firm already exists.');
  await pool.end();
  process.exit(0);
}

const TEAM: [string, string, string[], number][] = [
  ['rohan', 'Rohan Kulkarni', ['partner'], 40], ['farah', 'Farah Sheikh', ['manager'], 40], ['nikhil', 'Nikhil Rao', ['manager'], 40],
  ['kavya', 'Kavya Iyer', ['article'], 35], ['arjun', 'Arjun Patil', ['article'], 35], ['sana', 'Sana Mirza', ['article'], 35], ['dev', 'Dev Joshi', ['article'], 12], ['latha', 'Latha Menon', ['admin'], 40],
];
const ids: Record<string, string> = {};
const { adminId } = await createFirm({ name: 'Deshpande & Kulkarni (demo)', state: 'Maharashtra', adminName: 'Meera Deshpande', adminEmail: mail('meera') }, async (t) => {
  for (const [k, name, roles, h] of TEAM) await t.insert('users', { id: (ids[k] = randomUUID()), name, email: mail(k), roles, weekly_capacity_minutes: h * 60, hourly_rate_paise: { partner: 300000, manager: 120000, article: 30000, admin: 30000 }[roles[0]!] });
  await t.q(`update users set password_hash=$1`, [await hashPassword(PASSWORD)]);
  await t.q(`update users set icai_membership_no = case name when 'Meera Deshpande' then '104321' when 'Rohan Kulkarni' then '118765' end, hourly_rate_paise = case when hourly_rate_paise = 0 then 300000 else hourly_rate_paise end`);
  await t.q(`update firms set mfa_required=false, frn='100001W', gstin='27AAAFD1234A1Z' || $1, address='2nd floor, Example Chambers, Pune 411001', settings = settings || '{"contact_phone":"+91 20 5550 0100","bank_details":"Example Bank, Pune\\nAccount 000111222333\\nIFSC EXMP0000001"}'`, [gstinCheckChar('27AAAFD1234A1Z')]);
});
ids.meera = adminId;

const app = await buildApp();
class As {
  cookie = '';
  async call(method: string, url: string, body?: unknown, type?: string): Promise<any> {
    const r = await app.inject({ method: method as any, url, payload: body as any, headers: { 'x-ca': '1', cookie: this.cookie, ...(type ? { 'content-type': type } : {}) } });
    const s = r.cookies.find((c) => c.name === 'ca_session');
    if (s) this.cookie = `ca_session=${s.value}`;
    if (r.statusCode !== 200) throw new Error(`${method} ${url}: ${r.statusCode} ${r.body}`);
    return r.json();
  }
  get = (u: string) => this.call('GET', u);
  post = (u: string, b: unknown = {}) => this.call('POST', u, b);
}
const as: Record<string, As> = {};
for (const k of ['meera', 'rohan', 'farah', 'nikhil', 'kavya', 'arjun', 'sana', 'dev', 'latha']) await (as[k] = new As()).post('/api/login', { email: mail(k), password: PASSWORD });
const today: string = (await as.meera!.get('/api/me')).today;
const plus = (n: number) => new Date(Date.parse(today) + n * 86400000).toISOString().slice(0, 10);

for (const [m, d, name] of [[1, 26, 'Republic Day'], [5, 1, 'Maharashtra Day'], [8, 15, 'Independence Day'], [10, 2, 'Gandhi Jayanti'], [12, 25, 'Christmas']] as const)
  for (const y of [Number(today.slice(0, 4)), Number(today.slice(0, 4)) + 1]) await as.meera!.post('/api/holidays', { day: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`, name });

let serial = 0;
const pan = (kind: string, letter: string) => `Z${String.fromCharCode(65 + (++serial % 26))}Z${kind}${letter}${1000 + serial * 37}${String.fromCharCode(65 + ((serial * 7) % 26))}`;
const gst = (p: string, scheme = 'regular', state = '27') => ({ type: 'GSTIN', identifier: `${state}${p}1Z${gstinCheckChar(`${state}${p}1Z`)}`, scheme });
const CIN: Record<string, string> = {};
interface E { n: string; t: string; k: string; gst?: [string, string?][]; s: string[]; f?: string[]; band?: string }
interface C { n: string; p: string; m: string; a: string; e: E[]; contact: string; fee: number; src: string; ref?: string; ready?: boolean }
const CLIENTS: C[] = [
  { n: 'Sahyadri Foods', p: 'meera', m: 'farah', a: 'kavya', contact: 'Prakash Jadhav', fee: 180000, src: 'referral', ref: 'Nashik Growers Association', e: [{ n: 'Sahyadri Foods Private Limited', t: 'private_limited', k: 'C', gst: [['regular'], ['regular', '29']], s: ['gst', 'tds', 'itr', 'tax_audit', 'roc'], f: ['tax_audit', 'tds_deductor', 'tds_salary', 'advance_tax'], band: '5cr_10cr' }, { n: 'Prakash Jadhav', t: 'individual', k: 'P', s: ['itr'], f: ['advance_tax'] }] },
  { n: 'Lotus Textiles', p: 'meera', m: 'farah', a: 'kavya', contact: 'Hetal Shah', fee: 96000, src: 'existing_client', e: [{ n: 'Lotus Textiles', t: 'partnership', k: 'F', gst: [['regular']], s: ['gst', 'tds', 'itr'], f: ['business_income', 'tds_deductor'], band: '2cr_5cr' }] },
  { n: 'Bhosale Hardware', p: 'meera', m: 'farah', a: 'arjun', contact: 'Sunil Bhosale', fee: 24000, src: 'walk_in', e: [{ n: 'Bhosale Hardware', t: 'proprietorship', k: 'P', gst: [['qrmp']], s: ['gst', 'itr'], f: ['business_income'] }] },
  { n: 'Orchid Clinic', p: 'rohan', m: 'nikhil', a: 'sana', contact: 'Dr Anita Pai', fee: 60000, src: 'referral', ref: 'Dr Suresh Nair', e: [{ n: 'Orchid Clinic LLP', t: 'llp', k: 'F', s: ['tds', 'itr', 'roc'], f: ['business_income', 'tds_deductor', 'tds_salary'] }] },
  { n: 'Konkan Marine Exports', p: 'rohan', m: 'nikhil', a: 'sana', contact: 'Vivek Naik', fee: 240000, src: 'referral', ref: 'Dr Suresh Nair', e: [{ n: 'Konkan Marine Exports Private Limited', t: 'private_limited', k: 'C', gst: [['regular']], s: ['gst', 'tds', 'itr', 'tax_audit', 'roc'], f: ['tax_audit', 'tds_deductor', 'tds_salary', 'tds_non_resident', 'advance_tax'], band: 'gt_10cr' }] },
  { n: 'Shree Ganesh Caterers', p: 'meera', m: 'farah', a: 'arjun', contact: 'Mahesh Pawar', fee: 18000, src: 'digital', e: [{ n: 'Shree Ganesh Caterers', t: 'proprietorship', k: 'P', gst: [['composition']], s: ['gst', 'itr'], f: ['business_income'] }] },
  { n: 'Nimbus Software', p: 'rohan', m: 'nikhil', a: 'dev', contact: 'Priya Menon', fee: 150000, src: 'digital', e: [{ n: 'Nimbus Software Private Limited', t: 'private_limited', k: 'C', gst: [['regular']], s: ['gst', 'tds', 'itr', 'roc'], f: ['tds_deductor', 'tds_salary', 'advance_tax'], band: '2cr_5cr' }] },
  { n: 'Deccan Auto Parts', p: 'meera', m: 'farah', a: 'kavya', contact: 'Imran Qureshi', fee: 72000, src: 'referral', ref: 'Prakash Jadhav', e: [{ n: 'Deccan Auto Parts', t: 'partnership', k: 'F', gst: [['regular']], s: ['gst', 'tds', 'itr'], f: ['business_income', 'tds_deductor'], band: '2cr_5cr' }] },
  { n: 'Tara Jewels', p: 'meera', m: 'farah', a: 'kavya', contact: 'Tara Mehta', fee: 84000, src: 'walk_in', e: [{ n: 'Tara Jewels', t: 'proprietorship', k: 'P', gst: [['regular']], s: ['gst', 'itr'], f: ['business_income'], band: '2cr_5cr' }] },
  { n: 'Greenfield Education Trust', p: 'rohan', m: 'nikhil', a: 'dev', contact: 'Joseph Dsouza', fee: 45000, src: 'referral', ref: 'Dr Suresh Nair', e: [{ n: 'Greenfield Education Trust', t: 'trust', k: 'T', s: ['tds', 'itr'], f: ['tds_deductor', 'tds_salary'] }] },
  { n: 'Wagh Constructions', p: 'meera', m: 'farah', a: 'arjun', contact: 'Ramesh Wagh', fee: 110000, src: 'digital', ready: false, e: [{ n: 'Wagh Constructions', t: 'partnership', k: 'F', gst: [['regular']], s: ['gst', 'tds', 'itr'], f: ['business_income', 'tds_deductor'], band: '5cr_10cr' }] },
];
const groups: Record<string, string> = {};
for (const [i, c] of CLIENTS.entries()) {
  const boss = as[c.p]!;
  const entities = c.e.map((e) => {
    const p = pan(e.k, e.n[0]!);
    const company = e.t === 'private_limited';
    return { legal_name: e.n, entity_type: e.t, pan: p, state: 'Maharashtra', turnover_band: e.band ?? 'lt_2cr', cin: company ? (CIN[e.n] = `U1549${i % 10}MH2015PTC1000${String(i).padStart(2, '0')}`) : e.t === 'llp' ? 'AAB-1234' : '', tan: e.s.includes('tds') ? `PNE${e.n[0]}${10000 + i}A` : '', profile: Object.fromEntries((e.f ?? []).map((f) => [f, true])), registrations: (e.gst ?? []).map(([s, st]) => gst(p, s, st)), services: e.s };
  });
  const { id } = await boss.post('/api/intakes', { name: c.n, source: c.src, referrer_name: c.ref, partner_id: ids[c.p], manager_id: ids[c.m], preparer_id: ids[c.a], quoted_fee_paise: c.fee * 100, fee_basis: 'annual', details: { entities, contacts: [{ name: c.contact, role: 'Owner', phone: `+91 90000 000${10 + i}`, whatsapp: `+91 90000 000${10 + i}`, email: `client${i}@demo.example`, consent_whatsapp: true, consent_email: true, preferred_channel: i % 3 === 1 ? 'email' : 'whatsapp', primary_for: ['documents', 'approvals', 'payments'] }] } });
  const g = (await boss.post(`/api/intakes/${id}/convert`, { track_from: plus(-20) })).id;
  groups[c.n] = g;
  if (c.ready === false) continue;
  const full = await boss.get(`/api/clients/${g}`);
  await boss.post(`/api/letters/${full.letters[0].id}`, { status: 'signed', on: plus(-20), signed_by_name: c.contact });
  for (const e of full.entities) {
    const auth = (body: object) => boss.post(`/api/entities/${e.id}/authorisations`, { authorised_by_name: c.contact, authorised_on: plus(-20), ...body });
    await auth({ portal: 'incometax' });
    if (e.tan) await auth({ portal: 'traces' });
    if (e.cin) await auth({ portal: 'mca' });
    for (const r of full.registrations.filter((x: any) => x.entity_id === e.id && x.type === 'GSTIN')) await auth({ portal: 'gst', registration_id: r.id });
  }
}

// --- work at every stage, by the people who would do it
const key = (id: string) => Object.keys(ids).find((k) => ids[k] === id)!;
const pdf = (title: string) => Buffer.from(`%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 420 300]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n4 0 obj<</Length ${title.length + 41}>>stream\nBT /F1 16 Tf 40 220 Td (${title}) Tj ET\nendstream endobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n`);
async function give(who: As, title: string, meta: object): Promise<string> {
  const b = pdf(title);
  const u = await who.post('/api/uploads', { filename: `${title}.pdf`, size: b.length, ...meta });
  return (await who.call('PUT', `/api/uploads/${u.id}?offset=0`, b, 'application/octet-stream')).document_id;
}
let n = 0;
const figure = (k: string, i: number) => ({ taxable: 21500000 + i * 610000, output_tax: 3870000 + i * 109800, itc: 3105000 + i * 88100, cash: 765000 + i * 21700, invoices: 38 + i, turnover: 9000000 + i * 400000 })[k] ?? 50000 + i * 3000;
// --- purchases against GSTR-2B: a month's bills as the client booked them and as the suppliers reported them, with the faults every month has
const SUPPLIERS = ['Ajanta Packaging', 'Balaji Cold Storage', 'Chandan Transport', 'Devgiri Steel Traders', 'Ellora Paper Mills', 'Falcon Electricals', 'Gokul Agro Inputs', 'Harsh Chemicals', 'Indrayani Logistics', 'Jyoti Machine Tools', 'Kaveri Plastics', 'Laxmi Hardware Stores'].map((name, i) => ({ name, prefix: name.split(' ').map((x) => x[0]).join(''), gstin: gst(pan('F', name[0]!), 'regular', i % 4 === 3 ? '24' : '27').identifier }));
async function purchases(doer: As, w: any, goal: number, answer: boolean): Promise<void> {
  if (w.period_key.length !== 7) return;
  const at = n % 7;
  const month = w.period_key as string; const mmyyyy = month.slice(5) + month.slice(0, 4);
  const bills = Array.from({ length: 34 }, (_, i) => ({ s: SUPPLIERS[(i * 5 + at) % 12]!, no: 100 + i * 7 + at, day: String(1 + ((i * 3) % 27)).padStart(2, '0'), weight: 1 + ((i * 37 + at * 11) % 23), tax: 0 }));
  const sum = bills.reduce((x, b) => x + b.weight, 0);
  for (const b of bills) b.tax = Math.round((goal * b.weight) / sum / 18) * 18;
  const heads = (b: any, tax = b.tax) => (b.s.gstin.startsWith(w.registration.slice(0, 2)) ? { igst: 0, cgst: tax / 2, sgst: tax / 2 } : { igst: tax, cgst: 0, sgst: 0 });
  const number = (b: any) => `${b.s.prefix}/${month.slice(2, 4)}/${String(b.no).padStart(4, '0')}`;
  const reported = bills.filter((_, i) => ![4, 15, 16, 27].includes(i));
  const inv = (b: any) => ({ inum: number(b), dt: `${b.day}-${month.slice(5)}-${month.slice(0, 4)}`, txval: b.tax / 0.18, ...heads(b), cess: 0, rev: b === bills[9] ? 'Y' : 'N', itcavl: b === bills[22] ? 'N' : 'Y', rsn: b === bills[22] ? 'P' : '' });
  const extra = { ...bills[2]!, no: 981, tax: 8100 };
  const b2b = SUPPLIERS.map((s) => ({ ctin: s.gstin, trdnm: s.name.toUpperCase(), inv: [...reported, extra].filter((b) => b.s === s).map(inv) })).filter((x) => x.inv.length);
  const statement = JSON.stringify({ data: { gstin: w.registration, rtnprd: mmyyyy, gendt: `14-${today.slice(5, 7)}-${today.slice(0, 4)}`, docdata: { b2b } } });
  // The client's own typing: a bare running number here, two digits swapped there.
  const typed = (b: any, i: number) => (i % 11 === 6 ? String(b.no) : number(b));
  const booked = (b: any, i: number) => (i === 12 ? b.tax + 1800 : i === 20 ? b.tax - 900 : b.tax);
  const register = ['Date,Particulars,Supplier Invoice No.,GSTIN/UIN,Taxable Value,Input IGST,Input CGST,Input SGST,Gross Total', ...bills.map((b, i) => { const t = booked(b, i); const h = heads(b, t); return [`${b.day}-${month.slice(5)}-${month.slice(0, 4)}`, b.s.name, typed(b, i), b.s.gstin, (t / 0.18).toFixed(2), h.igst.toFixed(2), h.cgst.toFixed(2), h.sgst.toFixed(2), (t / 0.18 + t).toFixed(2)].join(','); }), `28-${month.slice(5)}-${month.slice(0, 4)},Tea and snacks,,,2140.00,0,0,0,2140.00`].join('\n');
  const put = async (name: string, body: string) => { const u = await doer.post('/api/uploads', { filename: name, size: Buffer.byteLength(body), task_id: w.task_id }); return (await doer.call('PUT', `/api/uploads/${u.id}?offset=0`, Buffer.from(body), 'application/octet-stream')).document_id; };
  const [statement_id, register_id] = [await put(`GSTR2B_${w.registration}_${mmyyyy}.json`, statement), await put(`Purchase register ${month}.csv`, register)];
  const url = `/api/tasks/${w.task_id}/credit`;
  await doer.post(url, { statement_id, register_id });
  if (!answer) return;
  for (const [result, decision, note] of [['likely', 'take'], ['differs', 'take'], ['portal_only', 'leave', 'Not the client’s purchase'], ['apart', 'leave', 'Reverse charge, handled in table 3.1(d)']] as const) {
    const lines = (await doer.get(`${url}?result=${result}`)).lines.filter((x: any) => decision === 'leave' || x.igst + x.cgst + x.sgst > 0);
    if (lines.length) await doer.post(`${url}/decide`, { ids: lines.map((x: any) => x.id), decision, note });
  }
}
async function advance(w: any, to: 'some' | 'docs' | 'review' | 'returned' | 'approved' | 'filed' | 'blocked') {
  const doer = as[key(w.assigned_to)]!;
  const url = `/api/tasks/${w.task_id}`;
  n++;
  if (to === 'blocked') return doer.post(`${url}/progress`, { to: 'blocked', reason: 'Waiting for client documents' });
  await doer.post(`${url}/progress`, { to: 'in_progress' });
  let d = await doer.get(url);
  const need = d.checklist.filter((c: any) => c.required);
  for (const c of to === 'some' ? need.slice(0, 1) : need) await give(doer, `${c.label} ${w.group_name} ${w.period_key}`, { item_id: c.id });
  if (to === 'some') { for (const c of need.slice(1)) await doer.post(`/api/checklist/${c.id}`, { to: 'asked' }); return; }
  const figures = Object.fromEntries((d.template.figures ?? []).map((f: any) => [f.key, figure(f.key, n)]));
  if (w.task_type === 'GSTR-3B' && w.registration) {
    await purchases(doer, w, figures.itc!, to !== 'docs');
    const c = (await doer.get(url)).credit;
    if (c) { const itc = Math.round((c.igst + c.cgst + c.sgst) / 100); figures.cash = figures.output_tax! - (figures.itc = itc); }
  }
  if (to === 'docs') return;
  await doer.post(`${url}/submit`, { figures, minutes: 30 + (n % 4) * 15, note: 'Tallied with GSTR-2B and the books' });
  if (to === 'review') return;
  const checker = as[key(w.reviewer_id)]!;
  if (to === 'returned') {
    await checker.post(`${url}/review`, { version: 1, action: 'returned', comments: 'Input credit includes a blocked item (motor car, Rs 4,100). Remove it and resend.', shown: { figures } });
    if (figures.itc) await doer.post(`${url}/submit`, { figures: { ...figures, itc: figures.itc - 4100, cash: figures.cash! + 4100 }, note: 'Removed the car invoice' });
    return;
  }
  await checker.post(`${url}/review`, { version: 1, action: 'approved', shown: { figures } });
  if (to === 'approved') return;
  d = await checker.get(url);
  const ack = { ARN: `AA27${String(10000000000 + n)}`, CPIN: String(27120000000000 + n), CHALLAN: `0510308/${plus(-3)}/${10000 + n}`, TOKEN: String(100000000000000 + n), SRN: `AB${1000000 + n}`, ITR_ACK: String(200000000000000 + n) }[d.template.ack_type as string] ?? `REF-${n}`;
  // Most go in a day or two before the date. One in nine was late.
  const before = new Date(Date.parse(w.statutory_due) - (1 + (n % 2)) * 86400_000).toISOString().slice(0, 10);
  const filed_on = n % 9 === 0 || before > plus(-2) ? plus(-2) : before;
  if (d.item.status === 'approved') await doer.post(`${url}/file`, n % 7 === 0 ? { filed_on, staff_note: 'Client filed it from their own login' } : { filed_on, ack_value: ack });
}
const all: any[] = (await as.meera!.get('/api/work?slice=all&limit=500')).rows.filter((w: any) => w.task_id);
const periodOver = (w: any) => !w.period_key || (!/-[QH]\d$/.test(w.period_key) && (Number(w.period_key.slice(5)) > 12 || w.period_key < today.slice(0, 7)));
const signless = (w: any) => !w.requires_udin && !w.signer_id;
const past = all.filter((w) => w.statutory_due < today && signless(w)).sort((a, b) => a.id.localeCompare(b.id));
// One return is late, with everything ready except the answers about its purchases.
const late = past.find((w) => w.task_type === 'GSTR-3B' && w.group_name === 'Lotus Textiles') ?? past.at(-1);
for (const w of past) await advance(w, w === late ? 'docs' : 'filed');
const near = all.filter((w) => w.statutory_due >= today && w.statutory_due <= plus(40) && signless(w) && periodOver(w)).sort((a, b) => a.statutory_due.localeCompare(b.statutory_due) || a.id.localeCompare(b.id));
const plan = ['approved', 'review', 'some', 'returned', 'docs', 'none', 'blocked', 'some', 'review', 'none', 'approved', 'filed'] as const;
for (const [i, w] of near.entries()) { const p = plan[i % plan.length]!; if (p !== 'none') await advance(w, p); }

// --- the things that arrive by themselves
const sahyadri = await as.farah!.get(`/api/clients/${groups['Sahyadri Foods']}`);
await as.farah!.post('/api/tasks', { entity_id: sahyadri.entities.find((e: any) => e.entity_type === 'private_limited').id, task_type: 'NOTICE', title: 'Reply to GST scrutiny notice (ASMT-10)', reason: 'Mismatch between GSTR-1 and GSTR-3B for the last year', origin: 'client_request', due_on: plus(12), assigned_to: ids.kavya, reviewer_id: ids.farah, signer_id: ids.meera });
const lotus = await as.farah!.get(`/api/clients/${groups['Lotus Textiles']}`);
const cert = await as.farah!.post('/api/tasks', { entity_id: lotus.entities[0].id, task_type: 'CERTIFICATE', title: 'Turnover certificate for bank', reason: 'Working capital renewal', origin: 'client_request', due_on: plus(6), assigned_to: ids.kavya, reviewer_id: ids.farah, signer_id: ids.meera });
{
  const c = (await as.kavya!.get(`/api/tasks/${cert.id}`)).checklist;
  for (const i of c.filter((x: any) => x.required)) await give(as.kavya!, `${i.label} Lotus Textiles`, { item_id: i.id });
  await as.kavya!.post(`/api/tasks/${cert.id}/submit`, { figures: {} });
  await as.farah!.post(`/api/tasks/${cert.id}/review`, { version: 1, action: 'approved' });
}
await give(as.latha!, 'Bank statement November', { client_group_id: groups['Tara Jewels'] });
const openTask = near.find((w) => key(w.assigned_to) === 'kavya');
if (openTask) await as.kavya!.post(`/api/tasks/${openTask.task_id}/client-actions`, { kind: 'gst_evc', hours: 24, note: 'Called at 11. Owner will keep the phone ready at 4 pm' });
await as.meera!.post('/api/chase', { group_ids: [groups['Deccan Auto Parts'], groups['Tara Jewels']] });
await as.latha!.post('/api/dsc', { holder_name: 'Prakash Jadhav', client_group_id: groups['Sahyadri Foods'], expires_on: plus(19), custodian_id: ids.latha, location: 'Locker 2', portals: ['gst', 'incometax', 'mca'] });
await as.latha!.post('/api/dsc', { holder_name: 'Meera Deshpande', expires_on: plus(410), custodian_id: ids.latha, location: 'Locker 1', portals: ['incometax', 'mca'] });
for (const [name, amount, issued, due, paid] of [['Sahyadri Foods', 45000, -125, -95, 0], ['Lotus Textiles', 24000, -48, -18, 10000], ['Konkan Marine Exports', 60000, -12, 18, 0], ['Orchid Clinic', 15000, -30, 0, 17700]] as const) {
  const boss = as[CLIENTS.find((c) => c.n === name)!.p]!;
  const e = (await boss.get(`/api/clients/${groups[name]}`)).entities.find((x: any) => x.legal_name.startsWith(name)).id;
  const i = await boss.post('/api/invoices', { entity_id: e, issued_on: plus(issued), due_on: plus(due), lines: [{ description: 'Compliance services for the quarter', amount_paise: amount * 100 }] });
  await boss.post(`/api/invoices/${i.id}/issue`);
  if (paid) await boss.post(`/api/invoices/${i.id}/receipts`, { amount_paise: paid * 100, tds_paise: 0, received_on: plus(-3), mode: 'UPI' });
}
await as.meera!.post('/api/intakes', { name: 'Kulswamini Dairy', source: 'referral', referrer_name: 'Prakash Jadhav', partner_id: ids.meera, manager_id: ids.farah, quoted_fee_paise: 6000000, fee_basis: 'annual', details: { entities: [{ legal_name: 'Kulswamini Dairy', entity_type: 'proprietorship', state: 'Maharashtra', profile: { business_income: true }, registrations: [], services: ['gst', 'itr'] }], contacts: [], scope_note: 'Wants monthly GST and the yearly return. Books are in Tally.' } });
const lost = await as.rohan!.post('/api/intakes', { name: 'Pearl Interiors', source: 'digital', partner_id: ids.rohan, quoted_fee_paise: 4000000, fee_basis: 'annual', details: {} });
await as.rohan!.post(`/api/intakes/${lost.id}/stage`, { stage: 'lost', lost_reason: 'Fee' });

const { url } = await as.farah!.post(`/api/clients/${groups['Deccan Auto Parts']}/link`);
console.log(`Demo firm ready. Password for everyone: ${PASSWORD}
  ${mail('meera')}   managing partner and administrator
  ${mail('farah')}   manager
  ${mail('kavya')}   article assistant
  ${mail('latha')}   front desk
A client's upload page: ${url}`);
await app.close();
await stopJobs();
await pool.end();
