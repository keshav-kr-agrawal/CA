-- One row per piece of work owed: every obligation, with its task if one is open, plus ad hoc tasks.
-- The morning screen's counts and the lists behind them are both read from here with the same predicate.
create view work_items with (security_invoker = true) as
select w.*,
  (w.is_open and cardinality(w.risk_reasons) > 0) as at_risk
from (
  select
    coalesce(t.id, o.id) as id, t.id as task_id, o.id as obligation_id,
    coalesce(t.firm_id, o.firm_id) as firm_id,
    g.id as client_group_id, g.name as group_name, g.primary_partner_id, g.primary_manager_id,
    e.id as entity_id, e.legal_name as entity_name, r.identifier as registration,
    coalesce(o.name, t.title) as title, coalesce(t.task_type, o.obligation_type) as task_type,
    coalesce(t.origin, 'calendar') as origin, o.period_key, o.rule_code,
    coalesce(o.statutory_due, t.statutory_due, t.due_on) as statutory_due,
    coalesce(t.due_on, o.internal_due) as due_on,
    o.base_due is distinct from o.statutory_due and o.id is not null as extended,
    coalesce(t.status, 'not_started') as status, t.review_stage, t.priority, t.blocked_reason, o.hold_reason,
    coalesce(o.status, 'not_started') as portal_status,
    t.assigned_to, ua.name as assignee, t.reviewer_id, ur.name as reviewer, t.signer_id, us.name as signer,
    t.estimate_minutes, t.current_version, t.requires_udin, t.needs_verification, t.created_at, t.status_changed_at,
    coalesce(d.missing, 0) as docs_missing, d.asked_since,
    f.basis as filing_basis, f.ack_type, f.ack_value, f.filed_on, f.verification_status,
    coalesce(t.status, 'not_started') not in ('filed','verified','closed','cancelled') as is_open,
    array_remove(array[
      case when coalesce(o.statutory_due, t.statutory_due, t.due_on) < app_today() then 'Past the due date' end,
      case when t.id is null then 'Not opened: ' || o.hold_reason end,
      case when t.status = 'blocked' then 'Blocked: ' || t.blocked_reason end,
      case when t.status in ('not_started','in_progress') and coalesce(d.missing, 0) > 0 and t.due_on <= app_today() + 3
        then d.missing || case when d.missing = 1 then ' document' else ' documents' end || ' still missing' end,
      case when t.status = 'not_started' and t.due_on <= app_today() then 'Not started, internal date reached' end,
      case when t.status = 'in_progress' and t.due_on < app_today() then 'Internal date passed' end,
      case when t.status = 'in_review' and t.status_changed_at < now() - interval '2 days' then 'In review for over two days' end,
      case when t.status in ('not_started','in_progress') and l.over_capacity and t.due_on <= app_today() + 7 then ua.name || ' is over capacity' end
    ], null) as risk_reasons
  from (select * from obligations where status <> 'cancelled') o
  full join (select * from tasks where status <> 'cancelled') t on t.obligation_id = o.id
  join entities e on e.id = coalesce(t.entity_id, o.entity_id)
  join client_groups g on g.id = e.client_group_id
  left join registrations r on r.id = o.registration_id
  left join users ua on ua.id = t.assigned_to
  left join users ur on ur.id = t.reviewer_id
  left join users us on us.id = t.signer_id
  left join app_staff_load() l on l.user_id = t.assigned_to
  left join filing_records f on f.task_id = t.id and f.superseded_at is null
  left join lateral (
    select count(*) as missing, min(c.asked_at) as asked_since from checklist_items c
     where c.task_id = t.id and c.required and c.state in ('not_asked','asked','rejected')) d on true
) w;
grant select on work_items to ca_app;

-- What to ask a client for, one row per real document. Two returns that need the same register for the same
-- period share a request, and nothing is asked for before its period is over (or a week before the work is due).
create view document_requests with (security_invoker = true) as
select (array_agg(c.id order by k.due_on, c.id))[1] as id, array_agg(c.id) as item_ids,
  c.firm_id, c.client_group_id, k.entity_id, e.legal_name as entity_name, r.identifier as registration,
  c.label, min(c.sort) as sort, o.period_key, (array_agg(k.id order by k.due_on, k.id))[1] as task_id,
  string_agg(distinct coalesce(o.name, k.title), ' and ') as work, min(k.due_on) as due_on,
  case when bool_or(c.state = 'rejected') then 'rejected' when bool_or(c.state = 'asked') then 'asked' else 'not_asked' end as state,
  min(c.asked_at) as asked_at, max(c.rejected_reason) as rejected_reason
from checklist_items c
join tasks k on k.id = c.task_id
join entities e on e.id = k.entity_id
left join obligations o on o.id = k.obligation_id
left join registrations r on r.id = o.registration_id
where k.status in ('not_started','in_progress','blocked')
  and (c.state in ('asked','rejected') or (c.state = 'not_asked' and c.required and (o.id is null or o.period_end < app_today() or k.due_on <= app_today() + 7)))
group by c.firm_id, c.client_group_id, k.entity_id, e.legal_name, r.identifier, c.label, o.period_key, case when o.id is null then k.id end;
grant select on document_requests to ca_app;
