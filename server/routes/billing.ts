import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { json, type Tx } from '../db.ts';
import { fail, found } from '../errors.ts';
import { INVOICE_BALANCES, UNPAID } from '../domain/tiles.ts';
import { fill, queue, recipient, template } from '../domain/messages.ts';
import { kickOutbox } from '../jobs.ts';
import { fyLabel, fyStart } from '../engine/dates.ts';
import { BILLABLE, clientsToBill, draftInvoices, issue, preview, type Run } from '../domain/fees.ts';
import { invoiceTax } from '../domain/tax.ts';
import { person, startJob, STEPS } from '../bulk.ts';
import { STATE_NAMES } from '../domain/identifiers.ts';
import { blank, can, dayString, onlyMine, route, text, uuid } from '../http.ts';

export const rupees = (paise: number): string => new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(paise / 100);
const csvCell = (v: unknown): string => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`; // a client's name must not run as a formula in Excel
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};
export const csv = (rows: unknown[][]): string => `\ufeff${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;

/** Tells the client an invoice has been raised, on the channel they agreed to. */
async function tellInvoice(t: Tx, ids: string[], by: string): Promise<{ told: number; no_contact: number }> {
  const { text: tpl, firm, settings } = await template(t, 'invoice');
  const out = { told: 0, no_contact: 0 };
  for (const i of await t.q('select i.*, g.name group_name, e.legal_name from invoices i join client_groups g on g.id = i.client_group_id join entities e on e.id = i.entity_id where i.id = any($1) order by i.number', [ids])) {
    const r = await recipient(t, i.client_group_id, 'payments');
    if (!r) { out.no_contact++; continue; }
    await queue(t, { groupId: i.client_group_id, contactId: r.contact.id, channel: r.channel, to: r.address, kind: 'invoice', by, subject: `Invoice ${i.number}`,
      body: fill(tpl, { name: r.contact.name, client: i.group_name, entity: i.legal_name, invoice: i.number, amount: rupees(i.total_paise), date: longDay(i.due_on), items: i.lines.map((l: any) => `- ${l.description}: Rs ${rupees(l.amount_paise)}`).join('\n'), bank: settings.bank_details ?? '', firm }).trim() });
    out.told++;
  }
  if (out.told) kickOutbox(t.ctx.firmId);
  return out;
}
const longDay = (d: string): string => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

// ---- raising and issuing for many clients, a batch at a time
const BILL = 200;
STEPS.bill = async (t, job) => {
  const user = await person(t, job.created_by, 'fees');
  const { run, issued_on, due_on } = job.params;
  const ids = await clientsToBill(t, user, run, job.cursor, BILL);
  const made = ids.length ? await draftInvoices(t, ids, run, { issued_on, due_on }, user.id) : 0;
  return { cursor: ids.at(-1) ?? job.cursor, done: ids.length, result: { invoices: (job.result.invoices ?? 0) + made }, finished: ids.length < BILL };
};
/** Only drafts that existed when the button was pressed: one saved a moment later has not been looked at. */
STEPS.issue = async (t, job) => {
  const user = await person(t, job.created_by, 'fees');
  if (job.params.tell) await person(t, job.created_by, 'message_clients');
  const rows = await t.q(`select id, fy from invoices i where status='draft' and created_at <= $1::timestamptz and ${onlyMine(user, 'i.client_group_id')} order by issued_on, id limit ${BILL} for update`, [job.params.before]);
  for (const i of rows) await issue(t, i);
  const told = job.params.tell && rows.length ? await tellInvoice(t, rows.map((i) => i.id), user.id) : { told: 0, no_contact: 0 };
  const was = job.result;
  return { cursor: null, done: rows.length, result: { invoices: (was.invoices ?? 0) + rows.length, told: (was.told ?? 0) + told.told, no_contact: (was.no_contact ?? 0) + told.no_contact }, finished: rows.length < BILL };
};

export function billingRoutes(app: FastifyInstance): void {
  route(app, 'GET', '/api/invoices', { can: 'fees', query: z.object({ over: z.coerce.number().int().min(0).optional(), status: z.enum(['draft', 'sent', 'cancelled', 'unpaid']).optional(), offset: z.coerce.number().int().min(0).default(0) }) }, async ({ t, query }) => {
    const rows = await t.q(`select * from (${INVOICE_BALANCES}) b where ($1::int is null or (status='sent' and balance_paise > 0 and days_over > $1))
        and ($2::text is null or ($2='unpaid' and status='sent' and balance_paise > 0) or status=$2) order by issued_on desc, number desc nulls first, id limit 100 offset $3`, [query.over ?? null, query.status ?? null, query.offset]);
    const ageing = await t.q(`select b.client_group_id, g.name group_name, sum(balance_paise)::bigint total,
          sum(balance_paise) filter (where days_over = 0)::bigint current, sum(balance_paise) filter (where days_over between 1 and 30)::bigint d30,
          sum(balance_paise) filter (where days_over between 31 and 60)::bigint d60, sum(balance_paise) filter (where days_over between 61 and 90)::bigint d90, sum(balance_paise) filter (where days_over > 90)::bigint older
        from (${UNPAID}) b join client_groups g on g.id = b.client_group_id where ($1::int is null or days_over > $1) group by 1,2 order by total desc, 2 limit 200`, [query.over ?? null]);
    const totals = await t.one(`select coalesce(sum(balance_paise),0)::bigint unpaid, count(distinct client_group_id)::int clients from (${UNPAID}) b where ($1::int is null or days_over > $1)`, [query.over ?? null]);
    return { rows, ageing, totals };
  });

  const invoiceInput = z.object({
    entity_id: uuid, issued_on: dayString, due_on: dayString, place_of_supply: z.enum(STATE_NAMES as [string, ...string[]]).optional(),
    lines: z.array(z.object({ description: text(300), amount_paise: z.number().int().min(1).max(1e12) })).min(1).max(50),
  });
  route(app, 'POST', '/api/invoices', { can: 'fees', body: invoiceInput }, async ({ t, body, user }) => {
    if (body.due_on < body.issued_on) fail(422, 'The due date is before the invoice date');
    const e = found(await t.one(`select e.*, (select identifier from registrations r where r.entity_id = e.id and r.type='GSTIN' and r.cancelled_on is null order by (r.state = e.state) desc limit 1) gstin from entities e where id=$1`, [body.entity_id]), 'Client entity not found');
    const f = (await t.one('select state, gstin from firms'))!;
    const pos = body.place_of_supply ?? e.state;
    const taxable = body.lines.reduce((s, l) => s + l.amount_paise, 0);
    const tax = invoiceTax(taxable, f.state, pos, !!f.gstin);
    const id = randomUUID();
    await t.insert('invoices', { id, client_group_id: e.client_group_id, entity_id: e.id, fy: fyLabel(fyStart(body.issued_on)), issued_on: body.issued_on, due_on: body.due_on, lines: json(body.lines), place_of_supply: pos,
      recipient_gstin: e.gstin, taxable_paise: taxable, ...tax, total_paise: taxable + tax.cgst_paise + tax.sgst_paise + tax.igst_paise, created_by: user.id });
    return { id };
  });
  route(app, 'POST', '/api/invoices/:id/issue', { can: 'fees' }, async ({ t, params }) => {
    const i = found(await t.one('select * from invoices where id=$1 for update', [params.id]), 'Invoice not found');
    if (i.status !== 'draft') fail(409, 'This invoice has already been issued');
    return { number: await issue(t, i as any) };
  });
  route(app, 'POST', '/api/invoices/:id/cancel', { can: 'fees', body: z.object({ reason: text(300) }) }, async ({ t, params, body }) => {
    const i = found(await t.one('select * from invoices where id=$1 for update', [params.id]), 'Invoice not found');
    if (await t.one('select 1 from receipts where invoice_id=$1', [i.id])) fail(409, 'Money has been received against this invoice');
    // A cancelled draft never had a number; an issued one keeps its number so the series stays complete.
    await t.update('invoices', i.id, { status: 'cancelled', cancelled_reason: body.reason, number: i.number ?? `DRAFT-${i.id.slice(0, 8)}` });
  });
  route(app, 'POST', '/api/invoices/:id/receipts', {
    can: 'fees', body: z.object({ received_on: dayString, amount_paise: z.number().int().min(0), tds_paise: z.number().int().min(0).default(0), mode: z.enum(['Bank transfer', 'UPI', 'Cheque', 'Cash', 'TDS only']), reference: blank(text(100)) }),
  }, async ({ t, params, body, user }) => {
    await t.one('select 1 from invoices where id=$1 for update', [params.id]);
    const i = found(await t.one(`select * from (${INVOICE_BALANCES}) b where id=$1`, [params.id]), 'Invoice not found');
    if (i.status !== 'sent') fail(409, 'Issue the invoice before recording a receipt');
    if (body.amount_paise + body.tds_paise > i.balance_paise) fail(422, `Only Rs ${rupees(i.balance_paise)} is outstanding on this invoice`);
    await t.insert('receipts', { id: randomUUID(), client_group_id: i.client_group_id, invoice_id: i.id, ...body, recorded_by: user.id });
  });
  route(app, 'POST', '/api/invoices/:id/remind', { can: 'fees' }, async ({ t, params, user }) => {
    const i = found(await t.one(`select * from (${INVOICE_BALANCES}) b where id=$1`, [params.id]), 'Invoice not found');
    if (i.status !== 'sent' || i.balance_paise <= 0) fail(409, 'Nothing is outstanding on this invoice');
    const r = (await recipient(t, i.client_group_id, 'payments')) ?? fail(409, 'No contact at this client has agreed to be written to');
    const { text: body, firm } = await template(t, 'fee');
    await queue(t, { groupId: i.client_group_id, contactId: r.contact.id, channel: r.channel, to: r.address, kind: 'fee', by: user.id, subject: `Invoice ${i.number}`, body: fill(body, { name: r.contact.name, client: i.group_name, invoice: i.number, amount: rupees(i.balance_paise), date: i.due_on, firm }) });
    kickOutbox(t.ctx.firmId);
    return { channel: r.channel };
  });

  // ---- one run for a whole month, quarter or year. Look first, then raise drafts, then issue them.
  const run = z.object({ basis: z.enum(BILLABLE), period: z.string().max(12).default('') });
  route(app, 'GET', '/api/billing/run', { can: 'fees', query: run }, ({ t, user, query }) => preview(t, user, query as Run));
  route(app, 'POST', '/api/billing/run', { can: 'fees', body: run.extend({ issued_on: dayString, due_on: dayString }) }, async ({ t, user, body }) => {
    const { issued_on, due_on, ...r } = body;
    if (due_on < issued_on) fail(422, 'The due date is before the invoice date');
    const p = await preview(t, user, r);
    if (!p.clients) fail(422, 'There is nothing left to bill for this period');
    return startJob(t, 'bill', `Preparing invoices for ${p.clients.toLocaleString('en-IN')} clients`, { run: r, issued_on, due_on }, p.clients);
  });
  route(app, 'GET', '/api/billing/drafts', { can: 'fees' }, async ({ t, user }) =>
    (await t.one(`select count(*)::int n, coalesce(sum(total_paise),0)::bigint total_paise, min(issued_on) first, max(issued_on) last from invoices i where status='draft' and ${onlyMine(user, 'i.client_group_id')}`))!);
  route(app, 'POST', '/api/billing/issue', { can: 'fees', body: z.object({ tell: z.boolean().default(false), expect: z.number().int().min(1) }) }, async ({ t, user, body }) => {
    if (body.tell && !can(user, 'message_clients')) fail(403, 'An administrator has not given you permission to write to clients');
    const d = (await t.one(`select count(*)::int n, clock_timestamp()::text now from invoices i where status='draft' and ${onlyMine(user, 'i.client_group_id')}`))!;
    if (!d.n) fail(422, 'There are no drafts to issue');
    if (d.n !== body.expect) fail(409, `There are now ${d.n.toLocaleString('en-IN')} drafts, not ${body.expect.toLocaleString('en-IN')}. Look at them before issuing.`);
    return startJob(t, 'issue', `Issuing ${d.n.toLocaleString('en-IN')} invoices`, { tell: body.tell, before: d.now }, d.n);
  });

  // A fee is never rewritten once it may have been billed: end it and add the new one.
  route(app, 'POST', '/api/fees/:id/end', { can: 'fees', body: z.object({ ends_on: dayString }) }, async ({ t, params, body }) => {
    const f = found(await t.one('select * from fee_arrangements where id=$1 for update', [params.id]), 'Fee not found');
    if (body.ends_on < f.starts_on) fail(422, 'The last day is before the fee starts');
    await t.update('fee_arrangements', f.id, { ends_on: body.ends_on });
  });

  // Work done against fees earned: which clients to reprice.
  route(app, 'GET', '/api/wip', { can: 'fees' }, ({ t }) => wip(t));

  route(app, 'GET', '/api/export/invoices.csv', { can: 'fees', fresh: true, query: z.object({ from: dayString, to: dayString }) }, async ({ t, query, reply }) => {
    const rows = await t.q(`select * from (${INVOICE_BALANCES}) b where status='sent' and issued_on between $1 and $2 order by number`, [query.from, query.to]);
    const p = (n: number) => (n / 100).toFixed(2);
    await t.event('export', 'invoices', null, null, query);
    return () => reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="invoices-${query.from}-to-${query.to}.csv"`).send(
      csv([['Invoice No', 'Date', 'Due date', 'Party', 'GSTIN', 'Place of supply', 'SAC', 'Taxable value', 'CGST', 'SGST', 'IGST', 'Total', 'Received incl. TDS', 'Balance'],
        ...rows.map((i) => [i.number, i.issued_on, i.due_on, i.entity_name, i.recipient_gstin, i.place_of_supply, '9982', p(i.taxable_paise), p(i.cgst_paise), p(i.sgst_paise), p(i.igst_paise), p(i.total_paise), p(i.paid_paise), p(i.balance_paise)])]));
  });
}

function wip(t: Tx) {
  return t.q(
    `with work as (
       select k.client_group_id, sum(coalesce(s.minutes, 0))::int logged,
              sum(case when s.minutes is null and k.status in ('approved','filed','verified','closed') then k.estimate_minutes else 0 end)::int assumed,
              sum(coalesce(s.minutes, case when k.status in ('approved','filed','verified','closed') then k.estimate_minutes else 0 end) * coalesce(u.hourly_rate_paise, 0) / 60)::bigint value_paise,
              count(*) filter (where k.status in ('approved','filed','verified','closed'))::int finished,
              count(*) filter (where k.obligation_id is null)::int adhoc
         from tasks k join users u on u.id = k.assigned_to left join (select task_id, sum(minutes)::int minutes from time_entries group by 1) s on s.task_id = k.id
        where k.status <> 'cancelled' and k.created_at >= app_today() - interval '1 year' group by 1),
     fees as (select client_group_id, sum(case basis when 'annual' then amount_paise when 'quarterly' then amount_paise*4 when 'monthly' then amount_paise*12 when 'one_time' then amount_paise else 0 end)::bigint quoted_paise
                from fee_arrangements where ends_on is null or ends_on >= app_today() group by 1),
     billed as (select client_group_id, sum(taxable_paise)::bigint billed_paise from invoices where status='sent' and issued_on >= app_today() - interval '1 year' group by 1)
     select g.id, g.name, coalesce(w.logged,0) logged_minutes, coalesce(w.assumed,0) assumed_minutes, coalesce(w.value_paise,0) value_paise, coalesce(w.finished,0) finished, coalesce(w.adhoc,0) adhoc,
            f.quoted_paise, coalesce(b.billed_paise,0) billed_paise, coalesce(w.value_paise,0) - coalesce(b.billed_paise,0) unbilled_paise
       from client_groups g left join work w on w.client_group_id = g.id left join fees f on f.client_group_id = g.id left join billed b on b.client_group_id = g.id
      where g.status <> 'exited' and (w.client_group_id is not null or f.client_group_id is not null or b.client_group_id is not null) order by unbilled_paise desc limit 200`);
}
