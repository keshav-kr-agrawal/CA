import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { intakeDetails } from '../domain/clients.ts';
import QRCode from 'qrcode';
import { z } from 'zod';
import { periodName } from '../engine/dates.ts';
import { fail, found } from '../errors.ts';
import { can, dayString, route } from '../http.ts';
import { logo } from '../logo.ts';
import { rupeesInWords } from '../words.ts';
import { rupees } from './billing.ts';

/** Printable pages. Everything interpolated goes through the h`` tag, which escapes it. */
class Html {
  readonly s: string;
  constructor(s: string) {
    this.s = s;
  }
}
const esc = (v: unknown): string => (v instanceof Html ? v.s : Array.isArray(v) ? v.map(esc).join('') : v === null || v === undefined ? '' : String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`));
const h = (p: TemplateStringsArray, ...v: unknown[]): Html => new Html(p.reduce((a, s, i) => a + s + (i < v.length ? esc(v[i]) : ''), ''));
const lines = (s: string | null | undefined): Html[] => (s ?? '').split('\n').map((l, i) => h`${i ? new Html('<br>') : ''}${l}`);
const longDate = (d: string): string => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const shortDate = (d: string): string => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

const SERVICE: Record<string, string> = {
  gst: 'GST returns and payments', tds: 'TDS and TCS payments, statements and certificates', itr: 'Income tax returns and advance tax', tax_audit: 'Tax audit', statutory_audit: 'Statutory audit', roc: 'Company and LLP filings with the Registrar',
  pt: 'Professional tax', certification: 'Certificates', advisory: 'Advice', notice: 'Representation in notices',
};
const BASIS: Record<string, string> = { annual: 'per year', quarterly: 'per quarter', monthly: 'per month', per_filing: 'per filing', hourly: 'per hour', one_time: 'one time' };

async function page(reply: FastifyReply, title: string, firm: any, mark: string | null, body: Html) {
  // The one script allowed to run here is this button's.
  const nonce = randomBytes(16).toString('base64');
  return reply.header('content-type', 'text/html; charset=utf-8').header('content-security-policy', `default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'nonce-${nonce}'`).send(h`<!doctype html><html lang="en-IN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><style>
    @page{size:A4;margin:16mm 15mm}body{font:14.5px/1.55 "IBM Plex Sans","Segoe UI",system-ui,sans-serif;color:#16211c;max-width:46rem;margin:2.5rem auto;padding:0 1.5rem;-webkit-print-color-adjust:exact;print-color-adjust:exact}h1{font-size:1.55rem;letter-spacing:-.01em;margin:0}h2{font-size:.95rem;margin:1.6rem 0 .3rem}p{margin:.5rem 0}
    header{display:flex;gap:1.1rem;align-items:center;border-bottom:1px solid #16211c;padding-bottom:1.1rem;margin-bottom:1.8rem}header img{max-height:62px;max-width:170px}header strong{font-size:1.2rem;letter-spacing:-.01em}table{width:100%;border-collapse:collapse;margin:1.2rem 0}td,th{padding:.55rem .5rem;border-bottom:1px solid #d9dfd9;text-align:left;vertical-align:top}th{font-size:.82rem;font-weight:600;color:#56635b}
    thead th{border-bottom:1px solid #16211c}.total td{font-weight:700;font-size:1.08rem;border-top:1px solid #16211c;border-bottom:0;background:#eff2ee}td:first-child,th:first-child{padding-left:.6rem}td:last-child,th:last-child{padding-right:.6rem}.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}.two{display:grid;grid-template-columns:1.25fr 1fr;gap:2rem}.k{color:#56635b;font-size:.82rem}dl{display:grid;grid-template-columns:max-content 1fr;gap:.25rem 1.2rem;margin:0}dt{color:#56635b}dd{margin:0;text-align:right;font-variant-numeric:tabular-nums}
    .pay{display:flex;gap:1.4rem;align-items:center;justify-content:space-between;margin-top:1.6rem;break-inside:avoid}.pay img{width:112px;height:112px}.pay figure{margin:0;text-align:center;font-size:.8rem;color:#56635b}.sig{margin-top:4.5rem;display:grid;grid-template-columns:1fr 1fr;gap:3rem;break-inside:avoid}.sig div{border-top:1px solid #16211c;padding-top:.4rem}.stamp{display:inline-block;border:2px solid #b3261e;color:#b3261e;border-radius:5px;padding:.1rem .6rem;font-weight:700;margin-left:.6rem;font-size:.9rem;vertical-align:middle}
    .tight{margin:.5rem 0 1.4rem;font-size:.9rem}.tight td,.tight th{padding:.35rem .5rem}.tight tr{break-inside:avoid}.tight td:last-child{overflow-wrap:anywhere}.nw{white-space:nowrap}.note{color:#56635b;font-size:.87rem}button{font:inherit;font-weight:600;color:#fff;background:#0b6349;border:0;border-radius:8px;padding:.5rem 1rem;cursor:pointer}.screen{margin:0 0 1.6rem}@media print{body{margin:0;padding:0;max-width:none}.screen{display:none}}</style>
    <p class="screen"><button id="p">Print or save as PDF</button></p><script nonce="${nonce}">document.getElementById('p').onclick=()=>print()</script>
    <header>${mark ? h`<img src="${mark}" alt="">` : ''}<div><strong>${firm.legal_name}</strong><br>Chartered Accountants${firm.frn ? h` · Firm registration no. ${firm.frn}` : ''}<br><span class="note">${lines(firm.address)}${firm.gstin ? h` · GSTIN ${firm.gstin}` : ''}${firm.settings.contact_phone ? h` · ${firm.settings.contact_phone}` : ''}</span></div></header>${body}</html>`.s);
}

export function printRoutes(app: FastifyInstance): void {
  route(app, 'GET', '/print/invoice/:id', { can: 'fees' }, async ({ t, params, reply }) => {
    const i = found(await t.one('select i.*, e.legal_name, e.address, e.pan from invoices i join entities e on e.id = i.entity_id where i.id=$1', [params.id]), 'Invoice not found');
    const firm = (await t.one('select * from firms'))!;
    const taxes = [['CGST 9%', i.cgst_paise], ['SGST 9%', i.sgst_paise], ['IGST 18%', i.igst_paise]].filter(([, v]) => v);
    const mark = await logo(t);
    const paid = (await t.one('select coalesce(sum(amount_paise + tds_paise),0)::bigint n from receipts where invoice_id=$1', [i.id]))!.n;
    const owed = Number(i.total_paise) - Number(paid);
    const { upi_id: upi, bank_details: bank } = firm.settings;
    // Any UPI app reads this and fills in who, how much and which invoice.
    const qr = upi && i.status === 'sent' && owed > 0 ? await QRCode.toDataURL(`upi://pay?${new URLSearchParams({ pa: upi, pn: firm.legal_name, am: (owed / 100).toFixed(2), cu: 'INR', tn: `Invoice ${i.number}` }).toString().replaceAll('+', '%20')}`, { margin: 0, width: 336 }) : null;
    const sac = firm.settings.sac || '9982';
    return () => page(reply, i.number ?? 'Draft invoice', firm, mark, h`<div class="two"><div><h1>${firm.gstin ? 'Tax invoice' : 'Invoice'}${i.status === 'draft' ? h`<span class="stamp">Draft</span>` : i.status === 'cancelled' ? h`<span class="stamp">Cancelled</span>` : ''}</h1><p><span class="k">To</span><br><strong>${i.legal_name}</strong>${i.address ? h`<br>${lines(i.address)}` : ''}${i.recipient_gstin ? h`<br>GSTIN ${i.recipient_gstin}` : ''}</p></div>
      <dl>${i.number && i.status !== 'draft' ? h`<dt>Invoice no.</dt><dd><strong>${i.number}</strong></dd>` : ''}<dt>Date</dt><dd>${longDate(i.issued_on)}</dd><dt>Due</dt><dd>${longDate(i.due_on)}</dd><dt>Place of supply</dt><dd>${i.place_of_supply}</dd>${firm.gstin ? h`<dt>Reverse charge</dt><dd>No</dd>` : ''}</dl></div>
      <table><thead><tr><th>Service</th><th>SAC</th><th class="n">Amount (₹)</th></tr></thead><tbody>${i.lines.map((l: any) => h`<tr><td>${l.description}</td><td>${sac}</td><td class="n">${rupees(l.amount_paise)}</td></tr>`)}
      ${taxes.length ? h`<tr><td colspan="2">Taxable value</td><td class="n">${rupees(i.taxable_paise)}</td></tr>` : ''}${taxes.map(([n, v]) => h`<tr><td colspan="2">${n}</td><td class="n">${rupees(v as number)}</td></tr>`)}
      <tr class="total"><td colspan="2">Total</td><td class="n">₹${rupees(i.total_paise)}</td></tr></tbody></table><p>${rupeesInWords(Number(i.total_paise))}</p>${Number(paid) > 0 && i.status === 'sent' ? h`<p>Received ₹${rupees(Number(paid))}. <strong>Balance ₹${rupees(owed)}.</strong></p>` : ''}
      ${bank || qr ? h`<div class="pay"><div>${bank ? h`<h2>Pay by bank transfer</h2><p>${lines(bank)}</p>` : ''}${upi ? h`<p>UPI: ${upi}</p>` : ''}</div>${qr ? h`<figure><img src="${qr}" alt="UPI payment code"><br>Scan with any UPI app</figure>` : ''}</div>` : ''}<div class="sig"><span></span><div>For ${firm.legal_name}<br><span class="note">Authorised signatory</span></div></div>`);
  });

  route(app, 'GET', '/print/proposal/:id', { can: 'add_clients' }, async ({ t, params, reply, user }) => {
    const i = found(await t.one('select i.*, p.name partner from intakes i join users p on p.id = i.partner_id where i.id=$1', [params.id]), 'Enquiry not found');
    const d = intakeDetails.parse(i.details);
    const firm = (await t.one('select * from firms'))!;
    const today = await t.today();
    const mark = await logo(t);
    return () => page(reply, `Proposal for ${i.name}`, firm, mark, h`<h1>Proposal for ${i.name}</h1><p>${longDate(today)}</p><p>Thank you for speaking with us. This is what we discussed and what it would cost.</p>
      <h2>Work included</h2><table>${d.entities.map((e) => h`<tr><td><strong>${e.legal_name}</strong></td><td>${e.services.map((s, n) => h`${n ? new Html('<br>') : ''}${SERVICE[s]}`)}</td></tr>`)}</table>${d.scope_note ? h`<p>${lines(d.scope_note)}</p>` : ''}
      <h2>Fee</h2><p>${!can(user, 'fees') ? 'To be added by someone who may see fees.' : i.quoted_fee_paise !== null ? h`<strong>Rs ${rupees(i.quoted_fee_paise)}</strong> ${BASIS[i.fee_basis] ?? ''}${firm.gstin ? ', plus GST' : ''}.` : 'To be agreed.'}</p><p>Work outside this list, such as replying to a notice or a new registration, is quoted separately before we start.</p>
      ${d.documents_promised ? h`<h2>What we need from you to begin</h2><p>${lines(d.documents_promised)}</p>` : ''}<div class="sig"><span></span><div>${i.partner}<br>${firm.legal_name}</div></div>`);
  });

  // What the firm filed for one client in a period, for the client, a bank or the next adviser. It says how each entry is known.
  route(app, 'GET', '/print/record/:id', { office: true, query: z.object({ from: dayString, to: dayString }) }, async ({ t, params, query, reply, user }) => {
    const { from, to } = query;
    if (to < from) fail(422, 'The first date comes after the last');
    if (Date.parse(to) - Date.parse(from) > 3 * 366 * 86400_000) fail(422, 'Choose at most three years');
    const e = found(await t.one('select * from entities where id=$1', [params.id]), 'Client entity not found');
    const [firm, today, mark] = [(await t.one('select * from firms'))!, await t.today(), await logo(t)];
    // The firm's own recurring work is not a filing. A date still ahead is not yet owed, so it appears only once it has been filed.
    const rows = await t.q(`select w.title, w.period_key, w.statutory_due, w.is_open, w.filed_on, w.filing_basis, w.ack_value, w.verification_status, w.task_type, r.identifier, r.state, d.service
        from work w join obligations o on o.id = w.obligation_id join due_rules d on d.id = o.rule_id left join registrations r on r.id = w.registration_id
       where w.entity_id=$1 and d.code not like 'OWN\\_%' and w.status <> 'cancelled' and w.statutory_due >= $2 and (w.statutory_due < app_today() or not w.is_open) and w.statutory_due <= $3
       order by array_position(array['gst','tds','itr','tax_audit','roc','pt'], d.service), r.identifier nulls first, w.statutory_due, w.title`, [e.id, from, to]);
    const done = rows.filter((w) => !w.is_open);
    const late = (w: any) => !!w.filed_on && w.filed_on > w.statutory_due;
    // "On time" is said only of what has a date, and of a return only once it is verified: until then the law treats it as not filed.
    const waiting = (w: any) => w.verification_status === 'pending';
    const [behind, unsure, undated] = [done.filter((w) => late(w)).length, done.filter((w) => !late(w) && waiting(w)).length, done.filter((w) => !w.filed_on).length];
    const kinds: [number, string][] = [[done.length - behind - unsure - undated, 'on time'], [behind, 'late'], [unsure, 'not verified yet'], [undated, 'with no date recorded']];
    const said = kinds.filter(([x]) => x);
    const sets = [...Map.groupBy(rows, (w) => `${w.service}|${w.identifier ?? ''}`).values()];
    await t.event('printed', 'entities', e.id, e.client_group_id, { what: 'filing record', from, to });
    const n = (x: number, one: string, many: string) => `${x} ${x === 1 ? one : many}`;
    return () => page(reply, `Filing record, ${e.legal_name}`, firm, mark, h`<h1>Filing record</h1><p><strong>${e.legal_name}</strong>${e.pan ? h` · PAN ${e.pan}` : ''}${e.cin ? h` · ${e.cin}` : ''}<br><span class="note">Due dates from ${longDate(from)} to ${longDate(to)}</span></p>
      <p>${rows.length ? h`${n(rows.length, 'filing or payment', 'filings and payments')} fell due in this time and ${done.length === rows.length ? (rows.length === 1 ? 'it was done' : 'all were done') : `${done.length} ${done.length === 1 ? 'was' : 'were'} done`}${said.length === 1 ? `, ${said[0]![1]}` : said.map(([x, w], i) => `${i === 0 ? ', ' : i === said.length - 1 ? ' and ' : ', '}${x} ${w}`).join('')}.${rows.length > done.length ? h` <strong>${n(rows.length - done.length, 'is', 'are')} still open.</strong>` : ''}` : 'Nothing recorded with this firm fell due in this time.'}</p>
      ${sets.map((list) => h`<h2>${SERVICE[list[0]!.service] ?? ''}${list[0]!.identifier ? h` <span class="note">${list[0]!.identifier}, ${list[0]!.state}</span>` : ''}</h2><table class="tight"><thead><tr><th>Filing</th><th>Period</th><th>Due</th><th>Done</th><th>Acknowledgement</th></tr></thead><tbody>${list.map((w) => h`<tr><td>${w.title}</td><td class="nw">${periodName(w.period_key)}</td><td class="nw">${shortDate(w.statutory_due)}</td><td class="nw">${w.filed_on ? h`${shortDate(w.filed_on)}${late(w) ? h`<br><span class="note">late</span>` : ''}` : w.is_open ? h`<strong>Open</strong>` : h`Yes<br><span class="note">date not recorded</span>`}</td><td>${w.is_open ? '' : w.filing_basis === 'staff' || !w.ack_value ? 'Reported done. No number held' : w.ack_value}${w.verification_status === 'pending' ? h`<br><strong>Not verified yet</strong>` : ''}</td></tr>`)}</tbody></table>`)}
      <p class="note">Taken from this firm’s records on ${longDate(today)}. It covers only what the firm was engaged to file and has recorded here. Acknowledgement numbers can be checked on the GST, Income Tax, TRACES and MCA portals. This is a list, not a certificate or an audit opinion, and it carries no UDIN.</p>
      <div class="sig"><span></span><div>${user.name}<br>For ${firm.legal_name}</div></div>`);
  });

  route(app, 'GET', '/print/letter/:id', { office: true }, async ({ t, params, reply }) => {
    const l = found(await t.one('select l.*, g.name client, p.name partner, p.icai_membership_no mno from engagement_letters l join client_groups g on g.id = l.client_group_id join users p on p.id = g.primary_partner_id where l.id=$1', [params.id]), 'Letter not found');
    const firm = (await t.one('select * from firms'))!;
    const scope = await t.q(`select e.legal_name, array_agg(g.type order by g.type) services from engagements g join entities e on e.id = g.entity_id where g.letter_id=$1 and g.status='active' group by 1 order by 1`, [l.id]);
    const fees = await t.q('select * from fee_arrangements where client_group_id=$1 and ends_on is null', [l.client_group_id]);
    const attest = scope.some((s) => s.services.some((x: string) => ['statutory_audit', 'tax_audit', 'certification'].includes(x)));
    const today = await t.today();
    const mark = await logo(t);
    return () => page(reply, `Engagement letter, ${l.client}`, firm, mark, h`<h1>Engagement letter</h1><p>${longDate(today)}</p><p>To: <strong>${l.client}</strong></p><p class="note">Draft for the partner to review before it is sent.</p>
      <h2>1. What we will do</h2><table>${scope.map((s) => h`<tr><td><strong>${s.legal_name}</strong></td><td>${s.services.map((x: string, n: number) => h`${n ? new Html('<br>') : ''}${SERVICE[x]}`)}</td></tr>`)}</table>
      ${attest ? h`<p class="note">Audit and certification work needs its own engagement letter with the wording required by SA 210. This letter does not replace it.</p>` : ''}
      <h2>2. What we need from you</h2><p>Complete and correct records, sent by the internal dates we give you. Returns are prepared from what you provide, and you remain responsible for it.</p><p>Some steps need you personally: one-time codes for GST returns and income tax verification, and your digital signature. We cannot file without them.</p>
      <h2>3. Authority to act</h2><p>You authorise us to act for you on the income tax, GST, MCA and TRACES portals for the work above. You can withdraw this at any time in writing.</p>
      <h2>4. Fees</h2>${fees.length ? h`<table>${fees.map((f) => h`<tr><td>${f.description}</td><td class="n">Rs ${rupees(f.amount_paise)} ${BASIS[f.basis]}</td></tr>`)}</table>` : h`<p>As agreed separately.</p>`}
      <h2>5. Confidentiality and your data</h2><p>We keep your information confidential and use it only for this work, as the Chartered Accountants Act and the Digital Personal Data Protection Act require. Some records must be kept for a fixed number of years even after you leave us. Our privacy notice has the details.</p>
      <h2>6. Ending the engagement</h2><p>Either of us can end this in writing. We will finish or hand over work in progress and return your original records.</p>
      <div class="sig"><div>${l.partner}${l.mno ? h`<br>Membership no. ${l.mno}` : ''}<br>${firm.legal_name}</div><div>Signed for ${l.client}<br>Name:<br>Date:</div></div>`);
  });
}
