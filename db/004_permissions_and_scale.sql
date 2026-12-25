-- Permissions set per person by an administrator, and the structures that keep a firm with lakhs of clients fast.

-- ---------- who may do what ----------
-- 'principal' is shown as "Admin" everywhere. An admin always has every permission. For everyone else the role gives
-- a starting point and an admin can switch any single permission on or off for that person.
alter table users add column overrides jsonb not null default '{}' check (jsonb_typeof(overrides) = 'object');
alter table firms add column status text not null default 'active' check (status in ('active','suspended'));

create function role_allows(p_roles text[], p text, p_restrict boolean, p_desk boolean) returns boolean language sql immutable as $$
  select 'principal' = any(p_roles) or case p
    when 'see_all_clients' then ('partner' = any(p_roles) and not p_restrict) or ('admin' = any(p_roles) and p_desk)
    when 'add_clients'     then p_roles && array['partner','admin']
    when 'edit_clients'    then p_roles && array['partner','manager','admin']
    when 'share_clients'   then false
    when 'fees'            then p_roles && array['partner','admin']
    when 'assign_work'     then p_roles && array['partner','manager','admin']
    when 'approve_work'    then p_roles && array['partner','manager']
    when 'message_clients' then p_roles && array['partner','manager','admin']
    when 'export'          then p_roles && array['partner']
    when 'due_dates'       then false
    else false end $$;

create function user_can(p_user uuid, p text) returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select 'principal' = any(u.roles) or coalesce((u.overrides ->> p)::boolean, role_allows(u.roles, p, f.restrict_partners, f.front_desk_sees_all))
    from users u join firms f on f.id = u.firm_id where u.id = p_user and u.firm_id = app_firm() and u.status = 'active'), false) $$;
create function app_can(p text) returns boolean language sql stable as $$ select app_system() or user_can(app_user(), p) $$;

create or replace function app_money() returns boolean language sql stable as $$ select app_can('fees') $$;
create or replace function app_all_tasks() returns boolean language sql stable as
  $$ select app_system() or app_roles() && array['principal','partner','manager','admin'] or app_can('see_all_clients') or app_can('assign_work') $$;

-- True when no client in the firm is hidden from this person, so the policies need not list the clients at all.
create function app_sees_all() returns boolean language sql stable security definer set search_path = public as $$
  select app_system() or app_admin() or (user_can(app_user(), 'see_all_clients') and not exists (
    select 1 from access_grants d where d.user_id = app_user() and d.mode = 'deny' and d.revoked_at is null and (d.expires_at is null or d.expires_at > now()))) $$;

create or replace function app_visible_groups() returns setof uuid language plpgsql stable security definer set search_path = public as $$
declare me uuid := app_user(); firm uuid := app_firm(); everyone boolean;
begin
  if app_system() or app_admin() then
    return query select g.id from client_groups g where g.firm_id = firm;
    return;
  end if;
  if not exists (select 1 from users u where u.id = me and u.firm_id = firm and u.status = 'active') then return; end if;
  everyone := user_can(me, 'see_all_clients');
  return query
    select g.id from client_groups g
     where g.firm_id = firm and everyone and not (g.id = any (array(
       select d.client_group_id from access_grants d where d.user_id = me and d.mode = 'deny' and d.revoked_at is null and (d.expires_at is null or d.expires_at > now()))))
    union
    select x.id from (
      select g.id from client_groups g where g.firm_id = firm and g.primary_partner_id = me
      union select g.id from client_groups g where g.firm_id = firm and g.primary_manager_id = me
      union select a.client_group_id from access_grants a where a.firm_id = firm and a.user_id = me and a.mode = 'allow' and a.revoked_at is null and (a.expires_at is null or a.expires_at > now())
      -- Having open work on a client is what gives an assistant access; reassigning it takes access away.
      -- Filed but unverified is still open work.
      union select t.client_group_id from tasks t where t.assigned_to = me and t.firm_id = firm and (t.status not in ('filed','verified','closed','cancelled') or (t.status = 'filed' and t.needs_verification))
      union select t.client_group_id from tasks t where t.reviewer_id = me and t.firm_id = firm and (t.status not in ('filed','verified','closed','cancelled') or (t.status = 'filed' and t.needs_verification))
      union select t.client_group_id from tasks t where t.signer_id = me and t.firm_id = firm and (t.status not in ('filed','verified','closed','cancelled') or (t.status = 'filed' and t.needs_verification))
    ) x where not everyone and not (x.id = any (array(
       select d.client_group_id from access_grants d where d.user_id = me and d.mode = 'deny' and d.revoked_at is null and (d.expires_at is null or d.expires_at > now()))));
end $$;

-- What a person may do is changed by an admin and nobody else, whatever the application asks for.
create function guard_people() returns trigger language plpgsql as $$
begin
  if not app_admin() then raise exception 'Only an administrator can change what a person may do' using errcode = 'CA403'; end if;
  return new;
end $$;
create trigger guard_new_people before insert on users for each row when (current_user = 'ca_app') execute function guard_people();
create trigger guard_people before update on users for each row
  when (current_user = 'ca_app' and (old.roles, old.overrides, old.status, old.firm_id) is distinct from (new.roles, new.overrides, new.status, new.firm_id)) execute function guard_people();
create function guard_access() returns trigger language plpgsql as $$
begin
  if not app_can('share_clients') then raise exception 'Only an administrator can change who sees a client' using errcode = 'CA403'; end if;
  return new;
end $$;
create trigger guard_access before insert or update on access_grants for each row when (current_user = 'ca_app') execute function guard_access();
create trigger guard_owner before update on client_groups for each row
  when (current_user = 'ca_app' and (old.primary_partner_id, old.primary_manager_id) is distinct from (new.primary_partner_id, new.primary_manager_id)) execute function guard_access();

drop trigger audit_upd on users;
create trigger audit_upd after update of name, email, phone, roles, overrides, status, designation, weekly_capacity_minutes, hourly_rate_paise, password_hash, mfa_enrolled
  on users for each row execute function audit_row();

create function guard_firm() returns trigger language plpgsql as $$
begin raise exception 'Only the operator can suspend or resume a firm' using errcode = 'CA403'; end $$;
create trigger guard_firm before update on firms for each row when (current_user = 'ca_app' and old.status is distinct from new.status) execute function guard_firm();

-- ---------- a suspended firm cannot sign in, take uploads or run jobs ----------
create or replace function auth_user_by_email(p_email text)
  returns table (id uuid, firm_id uuid, password_hash text, failed_attempts int, locked_until timestamptz, mfa_required boolean, mfa_enrolled boolean)
  language sql stable security definer set search_path = public as $$
  select u.id, u.firm_id, u.password_hash, u.failed_attempts, u.locked_until, f.mfa_required, u.mfa_enrolled
    from users u join firms f on f.id = u.firm_id where lower(u.email) = lower(p_email) and u.status = 'active' and f.status = 'active' $$;
create or replace function auth_session(p_hash bytea)
  returns table (id uuid, firm_id uuid, user_id uuid, mfa_ok boolean, shared_device boolean, last_seen_at timestamptz)
  language sql stable security definer set search_path = public as $$
  select s.id, s.firm_id, s.user_id, s.mfa_ok, s.shared_device, s.last_seen_at from sessions s join users u on u.id = s.user_id join firms f on f.id = u.firm_id
   where s.token_hash = p_hash and s.revoked_at is null and s.expires_at > now() and u.status = 'active' and f.status = 'active' $$;
create or replace function auth_token(p_hash bytea) returns table (firm_id uuid, user_id uuid)
  language sql stable security definer set search_path = public as $$
  select t.firm_id, t.user_id from user_tokens t join users u on u.id = t.user_id join firms f on f.id = u.firm_id
   where t.token_hash = p_hash and t.used_at is null and t.expires_at > now() and u.status = 'active' and f.status = 'active' $$;
create or replace function auth_upload_link(p_id uuid) returns table (firm_id uuid, client_group_id uuid, task_id uuid)
  language sql stable security definer set search_path = public as $$
  select l.firm_id, l.client_group_id, l.task_id from upload_links l join client_groups g on g.id = l.client_group_id join firms f on f.id = l.firm_id
   where l.id = p_id and l.revoked_at is null and l.expires_at > now() and g.status <> 'exited' and f.status = 'active' $$;
create or replace function all_firm_ids() returns setof uuid language sql stable security definer set search_path = public as
  $$ select id from firms where status = 'active' $$;

-- ---------- one short row per piece of work ----------
-- Kept by triggers and always rebuilt from the source rows, never adjusted, so it cannot drift from them.
-- Counts, lists and the status board read this instead of joining the firm's whole history each time.
create table work (
  key uuid primary key,                       -- the obligation, or the task when it is ad hoc
  id uuid not null,                           -- what the application calls it: the task if there is one
  firm_id uuid not null, client_group_id uuid not null, entity_id uuid not null, registration_id uuid,
  task_id uuid, obligation_id uuid,
  title text not null, task_type text not null, origin text not null, period_key text, period_end date, rule_code text,
  statutory_due date not null, due_on date not null, extended boolean not null,
  status text not null, review_stage text, priority int, blocked_reason text, hold_reason text, portal_status text not null,
  assigned_to uuid, reviewer_id uuid, signer_id uuid, estimate_minutes int, minutes_left int not null, current_version int,
  requires_udin boolean, needs_verification boolean, created_at timestamptz, status_changed_at timestamptz,
  docs_missing int not null, asked_since timestamptz,             -- required documents not in hand
  docs_asked int not null, docs_to_ask int not null, first_asked_at timestamptz,
  filing_basis text, ack_type text, ack_value text, filed_on date, verification_status text,
  is_open boolean not null
);
create unique index work_task on work (task_id) where task_id is not null;
create index work_open_due on work (firm_id, due_on, statutory_due, key) where is_open;
create index work_statutory on work (firm_id, statutory_due, key);
create index work_open_statutory on work (firm_id, statutory_due, key) where is_open;
create index work_client on work (client_group_id);
create index work_entity on work (entity_id);
create index work_status on work (firm_id, status, statutory_due) where status in ('blocked','in_review');
create index work_unverified on work (firm_id, statutory_due) where status = 'filed' and verification_status = 'pending';
create index work_held on work (firm_id, statutory_due) where is_open and task_id is null;
create index work_assigned on work (assigned_to, due_on) include (minutes_left, status) where is_open;
create index work_reviewer on work (reviewer_id) where status = 'in_review';
create index work_signer on work (signer_id) where status = 'in_review';
create index work_load on work (firm_id, due_on) include (assigned_to, minutes_left) where status in ('not_started','in_progress','blocked');
create index work_asked on work (firm_id, first_asked_at) where first_asked_at is not null and status in ('not_started','in_progress','blocked');
create index work_basis on work (firm_id, statutory_due) where filing_basis = 'staff';
create index work_notice on work (firm_id, created_at) where task_type = 'NOTICE';

create function work_rebuild(p_keys uuid[]) returns void language sql security definer set search_path = public as $$
  delete from work w where w.key = any(p_keys)
    and not exists (select 1 from obligations o where o.id = w.key and o.status <> 'cancelled')
    and not exists (select 1 from tasks t where coalesce(t.obligation_id, t.id) = w.key and (t.obligation_id = w.key or t.id = w.key) and t.status <> 'cancelled');
  insert into work
  select coalesce(o.id, t.id), coalesce(t.id, o.id), coalesce(t.firm_id, o.firm_id), coalesce(t.client_group_id, o.client_group_id), coalesce(t.entity_id, o.entity_id), o.registration_id,
    t.id, o.id, coalesce(o.name, t.title), coalesce(t.task_type, o.obligation_type), coalesce(t.origin, 'calendar'), o.period_key, o.period_end, o.rule_code,
    coalesce(o.statutory_due, t.statutory_due, t.due_on), coalesce(t.due_on, o.internal_due), o.id is not null and o.base_due is distinct from o.statutory_due,
    coalesce(t.status, 'not_started'), t.review_stage, t.priority, t.blocked_reason, o.hold_reason, coalesce(o.status, 'not_started'),
    t.assigned_to, t.reviewer_id, t.signer_id, t.estimate_minutes, greatest(coalesce(t.estimate_minutes, 0) - coalesce(m.logged, 0), 0), t.current_version,
    t.requires_udin, t.needs_verification, t.created_at, t.status_changed_at,
    coalesce(d.missing, 0), d.asked_since, coalesce(d.asked, 0), coalesce(d.to_ask, 0), d.first_asked,
    f.basis, f.ack_type, f.ack_value, f.filed_on, f.verification_status,
    coalesce(t.status, 'not_started') not in ('filed','verified','closed','cancelled')
  from (
    select o.id as oid, t.id as tid from obligations o left join tasks t on t.obligation_id = o.id and t.status <> 'cancelled'
     where o.id = any(p_keys) and (o.status <> 'cancelled' or t.id is not null)
    union all
    select null, t.id from tasks t where t.id = any(p_keys) and t.obligation_id is null and t.status <> 'cancelled'
  ) k
  left join obligations o on o.id = k.oid
  left join tasks t on t.id = k.tid
  left join lateral (
    select count(*) filter (where c.required and c.state in ('not_asked','asked','rejected'))::int as missing,
           min(c.asked_at) filter (where c.required and c.state in ('not_asked','asked','rejected')) as asked_since,
           count(*) filter (where c.state in ('asked','rejected'))::int as asked,
           count(*) filter (where c.required and c.state = 'not_asked')::int as to_ask,
           min(c.asked_at) filter (where c.state in ('asked','rejected')) as first_asked
      from checklist_items c where c.task_id = t.id) d on true
  left join lateral (select sum(e.minutes)::int as logged from time_entries e where e.task_id = t.id) m on true
  left join filing_records f on f.task_id = t.id and f.superseded_at is null
  on conflict (key) do update set (id, firm_id, client_group_id, entity_id, registration_id, task_id, obligation_id, title, task_type, origin, period_key, period_end, rule_code,
      statutory_due, due_on, extended, status, review_stage, priority, blocked_reason, hold_reason, portal_status, assigned_to, reviewer_id, signer_id, estimate_minutes, minutes_left,
      current_version, requires_udin, needs_verification, created_at, status_changed_at, docs_missing, asked_since, docs_asked, docs_to_ask, first_asked_at,
      filing_basis, ack_type, ack_value, filed_on, verification_status, is_open)
    = (excluded.id, excluded.firm_id, excluded.client_group_id, excluded.entity_id, excluded.registration_id, excluded.task_id, excluded.obligation_id, excluded.title, excluded.task_type,
      excluded.origin, excluded.period_key, excluded.period_end, excluded.rule_code, excluded.statutory_due, excluded.due_on, excluded.extended, excluded.status, excluded.review_stage,
      excluded.priority, excluded.blocked_reason, excluded.hold_reason, excluded.portal_status, excluded.assigned_to, excluded.reviewer_id, excluded.signer_id, excluded.estimate_minutes,
      excluded.minutes_left, excluded.current_version, excluded.requires_udin, excluded.needs_verification, excluded.created_at, excluded.status_changed_at, excluded.docs_missing,
      excluded.asked_since, excluded.docs_asked, excluded.docs_to_ask, excluded.first_asked_at, excluded.filing_basis, excluded.ack_type, excluded.ack_value, excluded.filed_on,
      excluded.verification_status, excluded.is_open)
$$;
revoke execute on function work_rebuild(uuid[]) from public;

create function work_touch() returns trigger language plpgsql security definer set search_path = public as $$
declare keys uuid[];
begin
  if tg_table_name = 'obligations' then select array_agg(id) into keys from changed;
  elsif tg_table_name = 'tasks' then select array_agg(coalesce(obligation_id, id)) into keys from changed;
  else select array_agg(distinct coalesce(t.obligation_id, t.id)) into keys from changed c join tasks t on t.id = c.task_id;
  end if;
  if keys is not null then perform work_rebuild(keys); end if;
  return null;
end $$;
do $$
declare t text;
begin
  foreach t in array array['obligations','tasks','checklist_items','time_entries','filing_records'] loop
    execute format('create trigger work_ins after insert on %I referencing new table as changed for each statement execute function work_touch()', t);
    execute format('create trigger work_upd after update on %I referencing new table as changed for each statement execute function work_touch()', t);
  end loop;
end $$;
do $$
declare ids uuid[];
begin
  select array_agg(id) into ids from obligations; perform work_rebuild(ids);
  select array_agg(id) into ids from tasks where obligation_id is null; perform work_rebuild(ids);
end $$;

-- ---------- policies, restated so that people who see everything skip the client list ----------
do $$
declare t text; p record;
begin
  for p in select policyname, tablename from pg_policies where schemaname = 'public' and qual like '%app_visible_groups%' loop
    execute format('drop policy %I on %I', p.policyname, p.tablename);
  end loop;
  drop policy pipeline on intakes; drop policy firm_admin on imports;
  foreach t in array array['access_grants','entities','registrations','contacts','portal_connections','engagement_letters','engagements',
      'rule_overrides','upload_links','uploads','privacy_acceptances','due_date_changes','document_text'] loop
    execute format('create policy client on %I using (firm_id = (select app_firm()) and ((select app_sees_all()) or client_group_id in (select app_visible_groups())))', t);
  end loop;
  foreach t in array array['time_entries','checklist_items','work_versions','review_events','filing_records','udins','client_actions','messages'] loop
    execute format('create policy via_task on %I using (firm_id = (select app_firm()) and ((select app_sees_all()) or client_group_id in (select app_visible_groups()))
                      and ((select app_all_tasks()) or task_id in (select id from tasks)))', t);
  end loop;
  foreach t in array array['fee_arrangements','invoices','receipts'] loop
    execute format('create policy money on %I using (firm_id = (select app_firm()) and (select app_money()) and ((select app_sees_all()) or client_group_id in (select app_visible_groups())))', t);
  end loop;
  foreach t in array array['dsc_tokens','dsc_log'] loop
    execute format('create policy dsc on %I using (firm_id = (select app_firm()) and (client_group_id is null or (select app_sees_all()) or client_group_id in (select app_visible_groups())))', t);
  end loop;
end $$;
create policy read on client_groups for select using (firm_id = (select app_firm()) and ((select app_sees_all()) or id in (select app_visible_groups())));
create policy change on client_groups for update using (firm_id = (select app_firm()) and ((select app_sees_all()) or id in (select app_visible_groups())));
create policy work on tasks using (firm_id = (select app_firm()) and ((select app_sees_all()) or client_group_id in (select app_visible_groups()))
  and ((select app_all_tasks()) or (select app_user()) in (assigned_to, reviewer_id, signer_id)))
  with check (firm_id = (select app_firm()) and ((select app_sees_all()) or client_group_id in (select app_visible_groups())));
create policy work on obligations using (firm_id = (select app_firm()) and ((select app_sees_all()) or client_group_id in (select app_visible_groups()))
  and ((select app_all_tasks()) or id in (select obligation_id from tasks)));
create policy docs on documents using (firm_id = (select app_firm()) and (case when client_group_id is null then (select app_can('add_clients'))
  else (select app_sees_all()) or client_group_id in (select app_visible_groups()) end));
create policy pipeline on intakes using (firm_id = (select app_firm()) and ((select app_admin()) or ((select app_can('add_clients'))
  and (partner_id = (select app_user()) or created_by = (select app_user()) or (select app_can('see_all_clients'))))));
create policy imports on imports using (firm_id = (select app_firm()) and (select app_can('add_clients')) and ((select app_admin()) or created_by = (select app_user())));

alter table work enable row level security;
create policy work on work for select using (firm_id = (select app_firm()) and ((select app_sees_all()) or client_group_id in (select app_visible_groups()))
  and ((select app_all_tasks()) or (select app_user()) in (assigned_to, reviewer_id, signer_id)));
grant select on work to ca_app;

-- ---------- load ----------
create or replace function app_staff_load() returns table (
    user_id uuid, open_tasks bigint, due_7d bigint, blocked bigint, minutes_open bigint, minutes_7d bigint, capacity int, over_capacity boolean)
  language sql stable security definer set search_path = public as $$
  select u.id, coalesce(x.n, 0), coalesce(x.n7, 0), coalesce(x.b, 0), coalesce(x.m, 0), coalesce(x.m7, 0), u.weekly_capacity_minutes, coalesce(x.m7, 0) > u.weekly_capacity_minutes
    from users u left join lateral (
      select count(*) n, count(*) filter (where w.due_on <= app_today() + 7) n7, count(*) filter (where w.status = 'blocked') b,
             sum(w.minutes_left)::bigint m, (sum(w.minutes_left) filter (where w.due_on <= app_today() + 7))::bigint m7
        from work w where w.assigned_to = u.id and w.is_open and w.status in ('not_started','in_progress','blocked')) x on true
   where u.firm_id = app_firm() and u.status = 'active' and app_all_tasks() $$;
create function app_over_capacity() returns uuid[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(u.id), '{}') from users u
    join (select w.assigned_to, sum(w.minutes_left) m from work w
           where w.firm_id = app_firm() and w.due_on <= app_today() + 7 and w.status in ('not_started','in_progress','blocked') group by 1) x on x.assigned_to = u.id
   where u.firm_id = app_firm() and x.m > u.weekly_capacity_minutes $$;

-- ---------- the views everything reads ----------
drop view work_items;
create view work_items with (security_invoker = true) as
select w.*, g.name as group_name, g.primary_partner_id, g.primary_manager_id, e.legal_name as entity_name, r.identifier as registration,
  ua.name as assignee, ur.name as reviewer, us.name as signer, x.at_risk,
  case when not x.at_risk then '{}'::text[] else array_remove(array[
    case when w.statutory_due < (select app_today()) then 'Past the due date' end,
    case when w.task_id is null then 'Not opened: ' || w.hold_reason end,
    case when w.status = 'blocked' then 'Blocked: ' || w.blocked_reason end,
    case when w.status in ('not_started','in_progress') and w.docs_missing > 0 and w.due_on <= (select app_today()) + 3
      then w.docs_missing || case when w.docs_missing = 1 then ' document' else ' documents' end || ' still missing' end,
    case when w.status = 'not_started' and w.task_id is not null and w.due_on <= (select app_today()) then 'Not started, internal date reached' end,
    case when w.status = 'in_progress' and w.due_on < (select app_today()) then 'Internal date passed' end,
    case when w.status = 'in_review' and w.status_changed_at < now() - interval '2 days' then 'In review for over two days' end,
    case when w.status in ('not_started','in_progress') and w.due_on <= (select app_today()) + 7 and w.assigned_to = any((select app_over_capacity())::uuid[]) then ua.name || ' is over capacity' end
  ], null) end as risk_reasons
from work w
left join client_groups g on g.id = w.client_group_id
left join entities e on e.id = w.entity_id
left join registrations r on r.id = w.registration_id
left join users ua on ua.id = w.assigned_to
left join users ur on ur.id = w.reviewer_id
left join users us on us.id = w.signer_id
cross join lateral (select w.is_open and (
     w.statutory_due < (select app_today())
  or (w.task_id is null and w.hold_reason is not null)
  or w.status = 'blocked'
  or (w.status in ('not_started','in_progress') and w.docs_missing > 0 and w.due_on <= (select app_today()) + 3)
  or (w.status = 'not_started' and w.task_id is not null and w.due_on <= (select app_today()))
  or (w.status = 'in_progress' and w.due_on < (select app_today()))
  or (w.status = 'in_review' and w.status_changed_at < now() - interval '2 days')
  or (w.status in ('not_started','in_progress') and w.due_on <= (select app_today()) + 7 and w.assigned_to = any((select app_over_capacity())::uuid[]))) as at_risk) x;
grant select on work_items to ca_app;

-- ---------- search that stays quick with lakhs of names ----------
create extension if not exists pg_trgm;
create index client_groups_name_trgm on client_groups using gin (name gin_trgm_ops);
create index entities_name_trgm on entities using gin (legal_name gin_trgm_ops);
create index entities_pan_trgm on entities using gin (pan gin_trgm_ops);
create index entities_tan on entities (firm_id, tan) where tan is not null;
create index entities_cin on entities (firm_id, cin) where cin is not null;
create index registrations_trgm on registrations using gin (identifier gin_trgm_ops);
create index registrations_trade_trgm on registrations using gin (trade_name gin_trgm_ops) where trade_name is not null;
create index client_groups_list on client_groups (firm_id, status, name, id);
create index entities_firm on entities (firm_id, id) where status = 'active';
create index documents_recent on documents (firm_id, received_at desc);
create index messages_recent on messages (firm_id, created_at desc);
create index invoices_recent on invoices (firm_id, issued_on desc);
create index audit_log_firm_id on audit_log (firm_id, id desc);
create index audit_log_person on audit_log (actor_user_id, id desc);
create index invoices_client on invoices (client_group_id);
create index invoices_due on invoices (firm_id, due_on) where status = 'sent';
create index receipts_invoice on receipts (invoice_id);
create index tasks_udin on tasks (firm_id, status_changed_at) where requires_udin and status = 'approved';
create index udins_task on udins (task_id);
create index udins_recent on udins (firm_id, signed_on desc);
create index dsc_tokens_expiry on dsc_tokens (firm_id, status, expires_on);
create index documents_filename_trgm on documents using gin (filename gin_trgm_ops);
create index changes_extension on due_date_changes (extension_id) where extension_id is not null;
create index messages_chase on messages (client_group_id, created_at desc) where kind = 'chase';

-- A name search cannot use an index from underneath a row-level policy, so it runs here, and returns only what the caller may see.
create function app_search(p text, p_limit int default 3000) returns table (entity_id uuid, client_group_id uuid) language plpgsql stable security definer set search_path = public as $$
declare pat text := '%' || replace(replace(replace(trim(p), '\', '\\'), '%', '\%'), '_', '\_') || '%'; code text := upper(regexp_replace(p, '\s', '', 'g')); firm uuid := app_firm(); everything boolean := app_sees_all(); mine uuid[];
begin
  if length(trim(p)) < 2 then return; end if;
  if not everything then mine := array(select app_visible_groups()); end if;
  return query
    select distinct h.e, h.g from (
      select e.id e, e.client_group_id g from entities e where e.firm_id = firm and e.legal_name ilike pat
      union all select e.id, e.client_group_id from entities e where e.firm_id = firm and e.pan like '%' || code || '%' and code ~ '^[A-Z0-9]+$'
      union all select e.id, e.client_group_id from entities e where e.firm_id = firm and (e.tan = code or e.cin = code)
      union all select r.entity_id, r.client_group_id from registrations r where r.firm_id = firm and (r.identifier ilike pat or r.trade_name ilike pat)
      union all select e.id, c.id from client_groups c left join entities e on e.client_group_id = c.id where c.firm_id = firm and c.name ilike pat
    ) h where everything or h.g = any(mine) limit p_limit;
end $$;

create function app_document_search(p text, p_limit int default 500) returns setof uuid language plpgsql stable security definer set search_path = public as $$
declare pat text := '%' || replace(replace(replace(trim(p), '\', '\\'), '%', '\%'), '_', '\_') || '%'; firm uuid := app_firm(); everything boolean := app_sees_all(); mine uuid[];
begin
  if length(trim(p)) < 2 then return; end if;
  if not everything then mine := array(select app_visible_groups()); end if;
  return query select h.id from (
      select d.id, d.client_group_id g, d.received_at at from documents d where d.firm_id = firm and d.filename ilike pat
      union select d.id, d.client_group_id, d.received_at from document_text x join documents d on d.id = x.document_id where x.firm_id = firm and x.tsv @@ websearch_to_tsquery('simple', p)
    ) h where h.g is not null and (everything or h.g = any(mine)) order by h.at desc limit p_limit;
end $$;
create function app_message_search(p text, p_limit int default 500) returns setof uuid language plpgsql stable security definer set search_path = public as $$
declare firm uuid := app_firm(); everything boolean := app_sees_all(); mine uuid[];
begin
  if not everything then mine := array(select app_visible_groups()); end if;
  return query select m.id from messages m where m.firm_id = firm and m.tsv @@ websearch_to_tsquery('simple', p) and (everything or m.client_group_id = any(mine)) order by m.created_at desc limit p_limit;
end $$;

-- ---------- long jobs, done in the background a batch at a time ----------
create table bulk_jobs (
  id uuid primary key,
  firm_id uuid not null references firms,
  kind text not null check (kind in ('calendar','import','allocate','assign','chase')),
  label text not null,
  params jsonb not null default '{}',
  state text not null default 'queued' check (state in ('queued','running','done','failed')),
  total int not null default 0, done int not null default 0,
  cursor text, result jsonb not null default '{}', error text,
  created_by uuid, created_at timestamptz not null default now(), touched_at timestamptz not null default now(), finished_at timestamptz
);
create index on bulk_jobs (firm_id, created_at) where state in ('queued','running');
alter table bulk_jobs enable row level security;
create policy jobs on bulk_jobs using (firm_id = (select app_firm()) and ((select app_admin()) or created_by = (select app_user())));
grant select, insert, update on bulk_jobs to ca_app;

-- ---------- audit: checking lakhs of entries on every page view would be slow ----------
create table audit_checks (firm_id uuid primary key references firms, entries bigint not null, head text not null, broken_at bigint, checked_at timestamptz not null default now());
alter table audit_checks enable row level security;
create policy firm_admin on audit_checks using (firm_id = (select app_firm()) and (select app_admin()));
grant select, insert, update on audit_checks to ca_app;
drop function audit_verify();
create function audit_verify(p_last bigint default null) returns table (entries bigint, head text, broken_at bigint)
  language plpgsql stable security definer set search_path = public as $$
declare r record; prev text := 'genesis'; n bigint := 0; top bigint;
begin
  if not app_admin() then raise exception 'not allowed' using errcode = 'CA403'; end if;
  select coalesce(max(seq), 0) into top from audit_chain where firm_id = app_firm();
  if p_last is not null and top > p_last then
    n := top - p_last;
    select hash into prev from audit_chain where firm_id = app_firm() and seq = n;
  end if;
  for r in select c.seq, c.prev_hash, c.hash, audit_canonical(l) as body
             from audit_chain c join audit_log l on l.id = c.entry_id where c.firm_id = app_firm() and c.seq > n order by c.seq loop
    n := n + 1;
    if r.seq <> n or r.prev_hash <> prev or r.hash <> encode(sha256(convert_to(prev || '|' || r.body, 'UTF8')), 'hex') then
      return query select n, prev, r.seq; return;
    end if;
    prev := r.hash;
  end loop;
  if p_last is null and n <> (select count(*) from audit_log where firm_id = app_firm()) then return query select n, prev, n + 1; return; end if;
  return query select n, prev, null::bigint;
end $$;
