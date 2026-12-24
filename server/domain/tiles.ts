import type { Tx } from '../db.ts';

/** Clients with required documents asked for more than `days` ago (0 = anything outstanding). Used by the tile and by the Chase list. */
export function outstandingGroups(t: Tx, days = 0) {
  return t.q(
    `select g.id, g.name, count(*)::int items, min(c.asked_at) asked_since, min(k.due_on) next_due,
            json_agg(json_build_object('id', c.id, 'label', c.label, 'state', c.state, 'asked_at', c.asked_at, 'task_id', k.id, 'task', k.title,
              'entity', e.legal_name, 'period', o.period_key, 'due_on', k.due_on, 'reason', c.rejected_reason) order by k.due_on, c.sort) as list
       from checklist_items c join tasks k on k.id = c.task_id join client_groups g on g.id = c.client_group_id
       join entities e on e.id = k.entity_id left join obligations o on o.id = k.obligation_id
      where c.required and c.state in ('not_asked','asked','rejected') and k.status in ('not_started','in_progress','blocked')
        and ($1 = 0 or c.asked_at < now() - make_interval(days => $1))
      group by g.id, g.name order by min(k.due_on), g.name`, [days]);
}

/** Issued invoices with their unpaid balance and age. Used by the tile, the ageing and the reminder job. */
export const INVOICE_BALANCES = `
  select i.*, g.name group_name, e.legal_name entity_name, coalesce(r.paid, 0)::bigint paid_paise, (i.total_paise - coalesce(r.paid, 0))::bigint balance_paise,
         greatest(app_today() - i.due_on, 0) days_over
    from invoices i join client_groups g on g.id = i.client_group_id join entities e on e.id = i.entity_id
    left join lateral (select sum(amount_paise + tds_paise) paid from receipts x where x.invoice_id = i.id) r on true`;

export async function dueMoneyCount(t: Tx, days: number): Promise<number> {
  const r = await t.one(`select count(distinct client_group_id)::int n from (${INVOICE_BALANCES}) b where status='sent' and balance_paise > 0 and days_over > $1`, [days]);
  return r!.n;
}
