import { randomUUID } from 'node:crypto';
import { json, type Tx } from '../db.ts';
import { fail } from '../errors.ts';
import { onlyMine, type User } from '../http.ts';
import { periodName, periodsEnding, fyLabel, fyStart } from '../engine/dates.ts';
import { invoiceTax } from './tax.ts';

export const BILLABLE = ['monthly', 'quarterly', 'annual', 'one_time', 'per_filing'] as const;
export interface Run { basis: (typeof BILLABLE)[number]; period: string }

/** What the period covers. One-time fees have none: they are billed once, whenever the run is made. */
export function span(r: Run): { start: string; end: string } {
  if (r.basis === 'one_time') return { start: '1900-01-01', end: '2999-12-31' };
  const freq = r.basis === 'per_filing' ? 'monthly' : r.basis;
  const y = Number(r.period.slice(0, 4));
  return periodsEnding(freq, `${y}-01-01`, `${y + 1}-12-31`).find((p) => p.key === r.period) ?? fail(422, 'Choose a period');
}

/**
 * Every charge this run would make and has not been made before: $1 basis, $2 start, $3 end, $4 period.
 * A fee "per filing" is charged for each filing recorded as filed in that month, for the service it is tied to or for all of them.
 */
const CHARGES = `
  select f.id fee_id, f.client_group_id, f.description, f.amount_paise, $4::text period_key, null::uuid entity_id, null::text what
    from fee_arrangements f join client_groups g on g.id = f.client_group_id
   where $1 <> 'per_filing' and f.basis = $1 and f.amount_paise > 0 and g.status <> 'exited' and f.starts_on <= $3::date and (f.ends_on is null or f.ends_on >= $2::date)
     and not exists (select 1 from billed_fees b where b.fee_id = f.id and b.period_key = $4)
  union all
  select f.id, f.client_group_id, f.description, f.amount_paise, r.task_id::text, k.entity_id, k.title || coalesce('|' || o.period_key, '')
    from fee_arrangements f join client_groups g on g.id = f.client_group_id
    join filing_records r on r.client_group_id = f.client_group_id and r.superseded_at is null and r.filed_on between $2::date and $3::date
    join tasks k on k.id = r.task_id left join obligations o on o.id = k.obligation_id
   where $1 = 'per_filing' and f.basis = 'per_filing' and f.amount_paise > 0 and g.status <> 'exited' and f.starts_on <= r.filed_on and (f.ends_on is null or f.ends_on >= r.filed_on)
     and (f.engagement_id is null or f.engagement_id = o.engagement_id)
     and not exists (select 1 from billed_fees b where b.fee_id = f.id and b.period_key = r.task_id::text)`;
const args = (r: Run) => { const s = span(r); return [r.basis, s.start, s.end, r.basis === 'one_time' ? 'once' : r.period]; };

export async function preview(t: Tx, user: User, r: Run) {
  const mine = onlyMine(user, 'c.client_group_id');
  return (await t.one(`select count(distinct c.client_group_id)::int clients, count(*)::int fees, coalesce(sum(c.amount_paise),0)::bigint amount_paise from (${CHARGES}) c where ${mine}`, args(r)))!;
}
export const clientsToBill = (t: Tx, user: User, r: Run, after: string | null, limit: number): Promise<string[]> =>
  t.q(`select distinct c.client_group_id id from (${CHARGES}) c where ${onlyMine(user, 'c.client_group_id')} and ($5::uuid is null or c.client_group_id > $5) order by 1 limit ${limit}`, [...args(r), after]).then((x) => x.map((c) => c.id));

/** One draft for each client, or for each entity where fees belong to different ones, with a line for every charge. */
export async function draftInvoices(t: Tx, groups: string[], r: Run, dates: { issued_on: string; due_on: string }, by: string): Promise<number> {
  const charges = await t.q(`select c.*, coalesce(c.entity_id, (select g.entity_id from fee_arrangements f join engagements g on g.id = f.engagement_id where f.id = c.fee_id)) entity from (${CHARGES}) c where c.client_group_id = any($5) order by c.client_group_id, c.description, c.what`, [...args(r), groups]);
  const entities = await t.q(`select e.id, e.client_group_id, e.state, (select identifier from registrations r where r.entity_id = e.id and r.type='GSTIN' and r.cancelled_on is null order by (r.state = e.state) desc, r.identifier limit 1) gstin
      from entities e where e.client_group_id = any($1) and e.status = 'active' order by e.created_at, e.id`, [groups]);
  const firm = (await t.one('select state, gstin from firms'))!;
  const byId = new Map(entities.map((e) => [e.id, e]));
  const first = new Map<string, any>();
  for (const e of entities) if (!first.has(e.client_group_id)) first.set(e.client_group_id, e);
  let made = 0;
  for (const [, list] of Map.groupBy(charges, (c) => (byId.get(c.entity) ?? first.get(c.client_group_id))?.id)) {
    // A client can have more charges than one invoice holds.
    for (let i = 0; i < list.length; i += 50) {
      const part = list.slice(i, i + 50);
      const e = byId.get(part[0].entity) ?? first.get(part[0].client_group_id);
      if (!e) continue;
      const id = randomUUID();
      const taxable = part.reduce((s, c) => s + c.amount_paise, 0);
      const tax = invoiceTax(taxable, firm.state, e.state, !!firm.gstin);
      const lines = part.map((c) => {
        const [title, period] = (c.what ?? '').split('|');
        const covers = r.basis === 'per_filing' ? `${title}${period ? ` ${periodName(period)}` : ''}` : r.basis === 'one_time' ? '' : periodName(r.period);
        return { description: `${c.description}${covers ? `, ${covers}` : ''}`.slice(0, 300), amount_paise: c.amount_paise };
      });
      await t.insert('invoices', { id, client_group_id: e.client_group_id, entity_id: e.id, fy: fyLabel(fyStart(dates.issued_on)), ...dates, lines: json(lines), place_of_supply: e.state,
        recipient_gstin: e.gstin, taxable_paise: taxable, ...tax, total_paise: taxable + tax.cgst_paise + tax.sgst_paise + tax.igst_paise, created_by: by });
      await t.insertMany('billed_fees', part.map((c) => ({ client_group_id: c.client_group_id, fee_id: c.fee_id, period_key: c.period_key, invoice_id: id })));
      made++;
    }
  }
  return made;
}

/** The number is taken only when an invoice is issued, so the series has no gaps. */
export async function issue(t: Tx, i: { id: string; fy: string }): Promise<string> {
  const n = (await t.one('insert into invoice_counters (firm_id, fy, last) values ($1,$2,1) on conflict (firm_id, fy) do update set last = invoice_counters.last + 1 returning last', [t.ctx.firmId, i.fy]))!.last;
  const number = `${i.fy}/${String(n).padStart(4, '0')}`;
  await t.update('invoices', i.id, { status: 'sent', number });
  return number;
}
