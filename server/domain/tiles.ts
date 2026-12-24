import type { Tx } from '../db.ts';

/** Clients we still need documents from (0 = anything outstanding, else asked for more than `days` ago). Used by the tile, the list and the reminders. */
export function outstandingGroups(t: Tx, days = 0) {
  return t.q(
    `select g.id, g.name, count(*)::int items, min(d.asked_at) asked_since, min(d.due_on) next_due,
            json_agg(json_build_object('id', d.id, 'item_ids', d.item_ids, 'label', d.label, 'state', d.state, 'asked_at', d.asked_at, 'task_id', d.task_id, 'task', d.work,
              'entity', d.entity_name, 'registration', d.registration, 'period', d.period_key, 'due_on', d.due_on, 'reason', d.rejected_reason) order by d.due_on, d.entity_name, d.sort) as list
       from document_requests d join client_groups g on g.id = d.client_group_id
      where $1 = 0 or d.asked_at < now() - make_interval(days => $1)
      group by g.id, g.name order by min(d.due_on), g.name`, [days]);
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
