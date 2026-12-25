import type { FastifyInstance, FastifyReply } from 'fastify';
import { intakeDetails } from '../domain/clients.ts';
import { found } from '../errors.ts';
import { can, route } from '../http.ts';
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

const SERVICE: Record<string, string> = {
  gst: 'GST returns and payments', tds: 'TDS and TCS payments, statements and certificates', itr: 'Income tax returns and advance tax', tax_audit: 'Tax audit', statutory_audit: 'Statutory audit', roc: 'Company and LLP filings with the Registrar',
  pt: 'Professional tax', certification: 'Certificates', advisory: 'Advice', notice: 'Representation in notices',
};
const BASIS: Record<string, string> = { annual: 'per year', quarterly: 'per quarter', monthly: 'per month', per_filing: 'per filing', hourly: 'per hour', one_time: 'one time' };

function page(reply: FastifyReply, title: string, firm: any, body: Html) {
  return reply.header('content-type', 'text/html; charset=utf-8').header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'").send(h`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><style>
    body{font:15px/1.55 system-ui,sans-serif;color:#14202e;max-width:44rem;margin:2.5rem auto;padding:0 1.5rem}h1{font-size:1.4rem;margin:2rem 0 1rem}h2{font-size:1rem;margin:1.6rem 0 .3rem}
    header{border-bottom:2px solid #14202e;padding-bottom:.8rem}header strong{font-size:1.15rem}table{width:100%;border-collapse:collapse;margin:1rem 0}td,th{padding:.45rem .3rem;border-bottom:1px solid #ccd3db;text-align:left;vertical-align:top}
    .n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}.two{display:grid;grid-template-columns:1fr 1fr;gap:2rem}.sig{margin-top:4rem;display:grid;grid-template-columns:1fr 1fr;gap:3rem}.sig div{border-top:1px solid #14202e;padding-top:.4rem}
    .note{color:#55606d;font-size:.88rem}@media print{body{margin:0;max-width:none}.screen{display:none}}</style>
    <p class="note screen">Use your browser's Print to save this as a PDF.</p>
    <header><strong>${firm.legal_name}</strong><br>Chartered Accountants${firm.frn ? h` · Firm registration no. ${firm.frn}` : ''}<br><span class="note">${lines(firm.address)}${firm.gstin ? h` · GSTIN ${firm.gstin}` : ''}</span></header>${body}</html>`.s);
}

export function printRoutes(app: FastifyInstance): void {
  route(app, 'GET', '/print/invoice/:id', { can: 'fees' }, async ({ t, params, reply }) => {
    const i = found(await t.one('select i.*, e.legal_name, e.address, e.pan from invoices i join entities e on e.id = i.entity_id where i.id=$1', [params.id]), 'Invoice not found');
    const firm = (await t.one('select * from firms'))!;
    const taxes = [['CGST 9%', i.cgst_paise], ['SGST 9%', i.sgst_paise], ['IGST 18%', i.igst_paise]].filter(([, v]) => v);
    return () => page(reply, i.number ?? 'Draft invoice', firm, h`<h1>${i.status === 'draft' ? 'Draft invoice' : i.status === 'cancelled' ? 'Cancelled invoice' : firm.gstin ? 'Tax invoice' : 'Invoice'}</h1>
      <div class="two"><div><strong>${i.legal_name}</strong><br>${lines(i.address)}${i.recipient_gstin ? h`<br>GSTIN ${i.recipient_gstin}` : ''}</div>
      <div>${i.number && i.status !== 'draft' ? h`Invoice no. <strong>${i.number}</strong><br>` : ''}Date ${longDate(i.issued_on)}<br>Due ${longDate(i.due_on)}<br>Place of supply ${i.place_of_supply}</div></div>
      <table><tr><th>Service</th><th>SAC</th><th class="n">Amount (Rs)</th></tr>${i.lines.map((l: any) => h`<tr><td>${l.description}</td><td>9982</td><td class="n">${rupees(l.amount_paise)}</td></tr>`)}
      <tr><td colspan="2">Taxable value</td><td class="n">${rupees(i.taxable_paise)}</td></tr>${taxes.map(([n, v]) => h`<tr><td colspan="2">${n}</td><td class="n">${rupees(v as number)}</td></tr>`)}
      <tr><th colspan="2">Total</th><th class="n">${rupees(i.total_paise)}</th></tr></table>
      ${firm.settings.bank_details ? h`<h2>Payment</h2><p>${lines(firm.settings.bank_details)}</p>` : ''}<p class="note">Reverse charge: no. SAC 9982 covers legal and accounting services; use the 6-digit code if your turnover requires it.</p><div class="sig"><span></span><div>For ${firm.legal_name}</div></div>`);
  });

  route(app, 'GET', '/print/proposal/:id', { can: 'add_clients' }, async ({ t, params, reply, user }) => {
    const i = found(await t.one('select i.*, p.name partner from intakes i join users p on p.id = i.partner_id where i.id=$1', [params.id]), 'Enquiry not found');
    const d = intakeDetails.parse(i.details);
    const firm = (await t.one('select * from firms'))!;
    const today = await t.today();
    return () => page(reply, `Proposal for ${i.name}`, firm, h`<h1>Proposal for ${i.name}</h1><p>${longDate(today)}</p><p>Thank you for speaking with us. This is what we discussed and what it would cost.</p>
      <h2>Work included</h2><table>${d.entities.map((e) => h`<tr><td><strong>${e.legal_name}</strong></td><td>${e.services.map((s, n) => h`${n ? new Html('<br>') : ''}${SERVICE[s]}`)}</td></tr>`)}</table>${d.scope_note ? h`<p>${lines(d.scope_note)}</p>` : ''}
      <h2>Fee</h2><p>${!can(user, 'fees') ? 'To be added by someone who may see fees.' : i.quoted_fee_paise !== null ? h`<strong>Rs ${rupees(i.quoted_fee_paise)}</strong> ${BASIS[i.fee_basis] ?? ''}${firm.gstin ? ', plus GST' : ''}.` : 'To be agreed.'}</p><p>Work outside this list, such as replying to a notice or a new registration, is quoted separately before we start.</p>
      ${d.documents_promised ? h`<h2>What we need from you to begin</h2><p>${lines(d.documents_promised)}</p>` : ''}<div class="sig"><span></span><div>${i.partner}<br>${firm.legal_name}</div></div>`);
  });

  route(app, 'GET', '/print/letter/:id', { office: true }, async ({ t, params, reply }) => {
    const l = found(await t.one('select l.*, g.name client, p.name partner, p.icai_membership_no mno from engagement_letters l join client_groups g on g.id = l.client_group_id join users p on p.id = g.primary_partner_id where l.id=$1', [params.id]), 'Letter not found');
    const firm = (await t.one('select * from firms'))!;
    const scope = await t.q(`select e.legal_name, array_agg(g.type order by g.type) services from engagements g join entities e on e.id = g.entity_id where g.letter_id=$1 and g.status='active' group by 1 order by 1`, [l.id]);
    const fees = await t.q('select * from fee_arrangements where client_group_id=$1 and ends_on is null', [l.client_group_id]);
    const attest = scope.some((s) => s.services.some((x: string) => ['statutory_audit', 'tax_audit', 'certification'].includes(x)));
    const today = await t.today();
    return () => page(reply, `Engagement letter, ${l.client}`, firm, h`<h1>Engagement letter</h1><p>${longDate(today)}</p><p>To: <strong>${l.client}</strong></p><p class="note">Draft for the partner to review before it is sent.</p>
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
