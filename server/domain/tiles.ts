import type { Tx } from '../db.ts';

/** Work that is waiting for papers, by the same rule as document_requests: asked for, or needed and due to be asked for. */
const WANTS = `k.status in ('not_started','in_progress','blocked') and (k.docs_asked > 0 or (k.docs_to_ask > 0 and (k.obligation_id is null or k.period_end < app_today() or k.due_on <= app_today() + 7)))`;
const wants = (days: number) => (days > 0 ? `${WANTS} and k.first_asked_at < now() - make_interval(days => ${Math.trunc(days)})` : WANTS);

/** Clients we still need documents from (0 = anything outstanding, else asked for more than `days` ago). Used by the tile, the list and the reminders. */
export async function outstandingCount(t: Tx, days = 0, mine = 'true'): Promise<number> {
  return (await t.one(`select count(distinct client_group_id)::int n from work k where ${mine} and ${wants(days)}`))!.n;
}
export async function outstandingIds(t: Tx, days: number, limit: number, offset: number, mine = 'true'): Promise<string[]> {
  return (await t.q(`select g.id from (select client_group_id id, min(due_on) due from work k where ${mine} and ${wants(days)} group by 1) x join client_groups g on g.id = x.id order by x.due, g.name, g.id limit $1 offset $2`, [limit, offset])).map((r) => r.id);
}
export function outstandingGroups(t: Tx, ids: string[], days = 0) {
  return t.q(
    `select g.id, g.name, count(*)::int items, min(d.asked_at) asked_since, min(d.due_on) next_due,
            json_agg(json_build_object('id', d.id, 'item_ids', d.item_ids, 'label', d.label, 'state', d.state, 'asked_at', d.asked_at, 'task_id', d.task_id, 'task', d.work,
              'entity', d.entity_name, 'registration', d.registration, 'period', d.period_key, 'due_on', d.due_on, 'reason', d.rejected_reason) order by d.due_on, d.entity_name, d.sort) as list
       from document_requests d join client_groups g on g.id = d.client_group_id
      where d.client_group_id = any($2) and ($1 = 0 or d.asked_at < now() - make_interval(days => $1))
      group by g.id, g.name order by min(d.due_on), g.name`, [days, ids]);
}

/** Issued invoices with their unpaid balance and age. Used by the tile, the ageing and the reminder job. */
export const INVOICE_BALANCES = `
  select i.*, g.name group_name, e.legal_name entity_name, coalesce(r.paid, 0)::bigint paid_paise, (i.total_paise - coalesce(r.paid, 0))::bigint balance_paise,
         greatest(app_today() - i.due_on, 0) days_over
    from invoices i join client_groups g on g.id = i.client_group_id join entities e on e.id = i.entity_id
    left join lateral (select sum(amount_paise + tds_paise) paid from receipts x where x.invoice_id = i.id) r on true`;
/** The same sum over every issued invoice at once, for totals. */
export const UNPAID = `
  select i.id, i.client_group_id, (i.total_paise - coalesce(r.paid, 0))::bigint balance_paise, greatest((select app_today()) - i.due_on, 0) days_over
    from invoices i left join (select invoice_id, sum(amount_paise + tds_paise) paid from receipts group by 1) r on r.invoice_id = i.id
   where i.status = 'sent' and i.total_paise > coalesce(r.paid, 0)`;

export async function dueMoneyCount(t: Tx, days: number): Promise<number> {
  const r = await t.one(`select count(distinct client_group_id)::int n from (${UNPAID}) b where days_over > $1`, [days]);
  return r!.n;
}
