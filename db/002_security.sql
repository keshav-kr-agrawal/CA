-- Tenant and client isolation, append-only audit, and the invariants from README section 7.2.
-- The application connects as ca_app, which owns nothing and cannot bypass row-level security.

-- ---------- request context, set per transaction by server/db.ts ----------
create function app_firm() returns uuid language sql stable as
  $$ select nullif(current_setting('app.firm_id', true), '')::uuid $$;
create function app_user() returns uuid language sql stable as
  $$ select nullif(current_setting('app.user_id', true), '')::uuid $$;
create function app_system() returns boolean language sql stable as
  $$ select coalesce(current_setting('app.system', true), '') = 'on' $$;
create function app_today() returns date language sql stable as
  $$ select coalesce(nullif(current_setting('app.today', true), '')::date, (now() at time zone 'Asia/Kolkata')::date) $$;

create function app_roles() returns text[] language sql stable security definer set search_path = public as
  $$ select coalesce((select roles from users where id = app_user() and firm_id = app_firm() and status = 'active'), '{}') $$;

-- Who may see which client. This one function is the whole confidentiality rule.
-- It runs several times in every request, so each lookup is made once and by index.
create function app_visible_groups() returns setof uuid language plpgsql stable security definer set search_path = public as $$
declare me uuid := app_user(); firm uuid := app_firm(); r text[]; everyone boolean;
begin
  if app_system() then
    return query select g.id from client_groups g where g.firm_id = firm;
    return;
  end if;
  select u.roles, ('partner' = any(u.roles) and not f.restrict_partners) or ('admin' = any(u.roles) and f.front_desk_sees_all)
    into r, everyone from users u join firms f on f.id = u.firm_id
   where u.id = me and u.firm_id = firm and u.status = 'active';
  if not found then return; end if;
  if 'principal' = any(r) then
    return query select g.id from client_groups g where g.firm_id = firm;
    return;
  end if;
  return query
    select g.id from client_groups g
     where g.firm_id = firm
       and (everyone or g.primary_partner_id = me or g.primary_manager_id = me or g.id = any (array(
             select a.client_group_id from access_grants a where a.user_id = me and a.mode = 'allow' and a.revoked_at is null and (a.expires_at is null or a.expires_at > now())
             -- Having open work on a client is what gives an assistant access; reassigning it takes access away.
             -- Filed but unverified is still open work.
             union select t.client_group_id from tasks t where t.assigned_to = me and t.firm_id = firm and (t.status not in ('filed','verified','closed','cancelled') or (t.status = 'filed' and t.needs_verification))
             union select t.client_group_id from tasks t where t.reviewer_id = me and t.firm_id = firm and (t.status not in ('filed','verified','closed','cancelled') or (t.status = 'filed' and t.needs_verification))
             union select t.client_group_id from tasks t where t.signer_id = me and t.firm_id = firm and (t.status not in ('filed','verified','closed','cancelled') or (t.status = 'filed' and t.needs_verification)))))
       and not (g.id = any (array(
             select d.client_group_id from access_grants d where d.user_id = me and d.mode = 'deny' and d.revoked_at is null and (d.expires_at is null or d.expires_at > now()))));
end $$;
create function app_all_tasks() returns boolean language sql stable as
  $$ select app_system() or app_roles() && array['principal','partner','manager','admin'] $$;
create function app_money() returns boolean language sql stable as
  $$ select app_system() or app_roles() && array['principal','partner','admin'] $$;
create function app_admin() returns boolean language sql stable as
  $$ select app_system() or app_roles() && array['principal'] $$;

-- ---------- policies ----------
do $$
declare t text;
begin
  -- client-owned tables
  foreach t in array array['access_grants','entities','registrations','contacts','portal_connections','engagement_letters','engagements',
      'rule_overrides','upload_links','uploads','privacy_acceptances'] loop
    execute format('create policy client on %I using (firm_id = (select app_firm()) and client_group_id in (select app_visible_groups()))', t);
  end loop;
  -- client-owned rows that hang off a task: an assistant sees only their own tasks, so only these rows too
  foreach t in array array['time_entries','checklist_items','work_versions','review_events','filing_records','udins','client_actions'] loop
    execute format('create policy via_task on %I using (firm_id = (select app_firm()) and client_group_id in (select app_visible_groups())
                      and ((select app_all_tasks()) or task_id in (select id from tasks)))', t);
  end loop;
  -- money
  foreach t in array array['fee_arrangements','invoices','receipts'] loop
    execute format('create policy money on %I using (firm_id = (select app_firm()) and (select app_money()) and client_group_id in (select app_visible_groups()))', t);
  end loop;
  -- firm-wide tables with no client data in them
  foreach t in array array['users','sessions','user_tokens','due_rules','holidays','extensions','task_templates','invoice_counters','privacy_notices','job_runs'] loop
    execute format('create policy firm on %I using (firm_id = (select app_firm()))', t);
  end loop;
end $$;

create policy firm on firms using (id = (select app_firm()));
create policy read on client_groups for select using (firm_id = (select app_firm()) and id in (select app_visible_groups()));
create policy change on client_groups for update using (firm_id = (select app_firm()) and id in (select app_visible_groups()));
create policy add on client_groups for insert with check (firm_id = (select app_firm()) and (select app_system()));
create policy work on tasks using (firm_id = (select app_firm()) and client_group_id in (select app_visible_groups())
  and ((select app_all_tasks()) or (select app_user()) in (assigned_to, reviewer_id, signer_id)))
  with check (firm_id = (select app_firm()) and client_group_id in (select app_visible_groups()));
create policy work on obligations using (firm_id = (select app_firm()) and client_group_id in (select app_visible_groups())
  and ((select app_all_tasks()) or id in (select obligation_id from tasks)));
create policy work on due_date_changes using (firm_id = (select app_firm()) and client_group_id in (select app_visible_groups()));
create policy docs on documents using (firm_id = (select app_firm()) and (
  client_group_id in (select app_visible_groups()) or (client_group_id is null and (select app_money()))));
create policy docs on document_text using (firm_id = (select app_firm()) and client_group_id in (select app_visible_groups()));
create policy talk on messages using (firm_id = (select app_firm()) and client_group_id in (select app_visible_groups())
  and ((select app_all_tasks()) or task_id in (select id from tasks)));
create policy dsc on dsc_tokens using (firm_id = (select app_firm()) and (client_group_id is null or client_group_id in (select app_visible_groups())));
create policy dsc on dsc_log using (firm_id = (select app_firm()) and (client_group_id is null or client_group_id in (select app_visible_groups())));
create policy pipeline on intakes using (firm_id = (select app_firm()) and ((select app_admin())
  or ((select app_money()) and (partner_id = (select app_user()) or created_by = (select app_user()) or 'admin' = any((select app_roles())::text[])
      or not (select restrict_partners from firms)))));
create policy firm_admin on imports using (firm_id = (select app_firm()) and (select app_money()));
create policy firm_admin on deletion_log using (firm_id = (select app_firm()) and (select app_admin()));
create policy firm_admin on audit_log for select using (firm_id = (select app_firm()) and (select app_admin()));
create policy firm_admin on audit_chain for select using (firm_id = (select app_firm()) and (select app_admin()));

do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' and tablename <> 'schema_migrations' loop
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;

-- ---------- grants ----------
grant usage on schema public to ca_app;
grant select, insert, update on all tables in schema public to ca_app;
revoke all on audit_log, audit_chain from ca_app;
grant select on audit_log, audit_chain to ca_app;
revoke update on review_events, work_versions, dsc_log, due_date_changes, deletion_log from ca_app;
grant delete on holidays, uploads, user_tokens, document_text to ca_app;
revoke all on schema_migrations from ca_app;

-- ---------- login happens before the firm is known ----------
create function auth_user_by_email(p_email text)
  returns table (id uuid, firm_id uuid, password_hash text, failed_attempts int, locked_until timestamptz, mfa_required boolean, mfa_enrolled boolean)
  language sql stable security definer set search_path = public as $$
  select u.id, u.firm_id, u.password_hash, u.failed_attempts, u.locked_until, f.mfa_required, u.mfa_enrolled
    from users u join firms f on f.id = u.firm_id where lower(u.email) = lower(p_email) and u.status = 'active' $$;
create function auth_session(p_hash bytea)
  returns table (id uuid, firm_id uuid, user_id uuid, mfa_ok boolean, shared_device boolean, last_seen_at timestamptz)
  language sql stable security definer set search_path = public as $$
  select s.id, s.firm_id, s.user_id, s.mfa_ok, s.shared_device, s.last_seen_at from sessions s join users u on u.id = s.user_id
   where s.token_hash = p_hash and s.revoked_at is null and s.expires_at > now() and u.status = 'active' $$;
create function auth_token(p_hash bytea) returns table (firm_id uuid, user_id uuid)
  language sql stable security definer set search_path = public as $$
  select t.firm_id, t.user_id from user_tokens t join users u on u.id = t.user_id
   where t.token_hash = p_hash and t.used_at is null and t.expires_at > now() and u.status = 'active' $$;
create function auth_upload_link(p_id uuid) returns table (firm_id uuid, client_group_id uuid, task_id uuid)
  language sql stable security definer set search_path = public as $$
  select l.firm_id, l.client_group_id, l.task_id from upload_links l join client_groups g on g.id = l.client_group_id
   where l.id = p_id and l.revoked_at is null and l.expires_at > now() and g.status <> 'exited' $$;
create function all_firm_ids() returns setof uuid language sql stable security definer set search_path = public as
  $$ select id from firms $$;

-- Load is visible as numbers to people who assign work, without naming other partners' clients.
create function app_staff_load() returns table (
    user_id uuid, open_tasks bigint, due_7d bigint, blocked bigint, minutes_open bigint, minutes_7d bigint, capacity int, over_capacity boolean)
  language sql stable security definer set search_path = public as $$
  select u.id, count(t.id), count(t.id) filter (where t.due_on <= app_today() + 7), count(t.id) filter (where t.status = 'blocked'),
         coalesce(sum(r.left_min), 0)::bigint, coalesce(sum(r.left_min) filter (where t.due_on <= app_today() + 7), 0)::bigint,
         u.weekly_capacity_minutes,
         coalesce(sum(r.left_min) filter (where t.due_on <= app_today() + 7), 0) > u.weekly_capacity_minutes
    from users u
    left join tasks t on t.assigned_to = u.id and t.status in ('not_started','in_progress','blocked')
    left join lateral (select greatest(t.estimate_minutes - coalesce((select sum(minutes) from time_entries e where e.task_id = t.id), 0), 0) as left_min) r on true
   where u.firm_id = app_firm() and u.status = 'active' and app_all_tasks()
   group by u.id $$;

-- Tells the person that a PAN is already on file without telling them whose client it is.
create function app_identifier_lookup(p_pan text) returns table (entity_id uuid, legal_name text, client_group_id uuid, visible boolean)
  language sql stable security definer set search_path = public as $$
  select case when v then e.id end, case when v then e.legal_name end, case when v then e.client_group_id end, v
    from entities e, lateral (select e.client_group_id in (select app_visible_groups()) as v) x
   where e.firm_id = app_firm() and e.pan = p_pan and e.status = 'active' $$;

-- ---------- audit ----------
create function audit_event(p_action text, p_type text, p_id uuid, p_group uuid, p_detail jsonb default null)
  returns void language sql security definer set search_path = public as $$
  insert into audit_log (firm_id, actor_user_id, actor_label, action, object_type, object_id, client_group_id, detail, ip, user_agent)
  values (app_firm(), app_user(), nullif(current_setting('app.actor', true), ''), p_action, p_type, p_id, p_group, p_detail,
          nullif(current_setting('app.ip', true), ''), nullif(current_setting('app.ua', true), '')) $$;

create function audit_row() returns trigger language plpgsql security definer set search_path = public as $$
declare b jsonb; a jsonb; r jsonb; cols text[];
begin
  -- A bulk calendar run writes one summary entry instead of one per generated row.
  if tg_op = 'INSERT' and coalesce(current_setting('app.bulk', true), '') = 'on' then return null; end if;
  if tg_op <> 'INSERT' then b := to_jsonb(old) - 'tsv'; end if;
  if tg_op <> 'DELETE' then a := to_jsonb(new) - 'tsv'; end if;
  if tg_op = 'UPDATE' then
    select array_agg(k order by k) into cols from jsonb_object_keys(a) k where a -> k is distinct from b -> k;
    if cols is null then return null; end if;
  end if;
  r := coalesce(a, b);
  -- hashes and column names only: the log must not become a second copy of client data
  insert into audit_log (firm_id, actor_user_id, actor_label, action, object_type, object_id, client_group_id, before_hash, after_hash, changed, ip, user_agent)
  values (coalesce((r ->> 'firm_id')::uuid, (r ->> 'id')::uuid), app_user(), nullif(current_setting('app.actor', true), ''), lower(tg_op), tg_table_name,
          (r ->> 'id')::uuid, case when tg_table_name = 'client_groups' then (r ->> 'id')::uuid else (r ->> 'client_group_id')::uuid end,
          case when b is not null then encode(sha256(convert_to(b::text, 'UTF8')), 'hex') end,
          case when a is not null then encode(sha256(convert_to(a::text, 'UTF8')), 'hex') end,
          cols, nullif(current_setting('app.ip', true), ''), nullif(current_setting('app.ua', true), ''));
  return null;
end $$;

create function audit_canonical(e audit_log) returns text language sql stable as $$
  select concat_ws('|', e.id, e.firm_id, coalesce(e.actor_user_id::text, '-'), coalesce(e.actor_label, '-'), e.action, e.object_type,
    coalesce(e.object_id::text, '-'), coalesce(e.client_group_id::text, '-'), coalesce(e.before_hash, '-'), coalesce(e.after_hash, '-'),
    coalesce(array_to_string(e.changed, ','), '-'), coalesce(e.detail::text, '-'), coalesce(e.ip, '-'), coalesce(e.user_agent, '-'),
    extract(epoch from e.created_at)::text) $$;

-- Runs at commit, so the per-firm lock is held only while the chain rows are written and cannot deadlock with row locks.
create function audit_seal() returns trigger language plpgsql security definer set search_path = public as $$
declare p record; h text;
begin
  perform pg_advisory_xact_lock(hashtextextended('audit:' || new.firm_id::text, 0));
  select seq, hash into p from audit_chain where firm_id = new.firm_id order by seq desc limit 1;
  h := coalesce(p.hash, 'genesis');
  insert into audit_chain values (new.firm_id, coalesce(p.seq, 0) + 1, new.id, h,
    encode(sha256(convert_to(h || '|' || audit_canonical(new), 'UTF8')), 'hex'));
  return null;
end $$;
create constraint trigger audit_seal after insert on audit_log deferrable initially deferred for each row execute function audit_seal();

-- Recomputes the chain. broken_at is null when nothing has been altered.
create function audit_verify() returns table (entries bigint, head text, broken_at bigint)
  language plpgsql stable security definer set search_path = public as $$
declare r record; prev text := 'genesis'; n bigint := 0;
begin
  if not app_admin() then raise exception 'not allowed' using errcode = 'CA403'; end if;
  for r in select c.seq, c.prev_hash, c.hash, audit_canonical(l) as body
             from audit_chain c join audit_log l on l.id = c.entry_id where c.firm_id = app_firm() order by c.seq loop
    n := n + 1;
    if r.seq <> n or r.prev_hash <> prev or r.hash <> encode(sha256(convert_to(prev || '|' || r.body, 'UTF8')), 'hex') then
      return query select n, prev, r.seq; return;
    end if;
    prev := r.hash;
  end loop;
  if n <> (select count(*) from audit_log where firm_id = app_firm()) then return query select n, prev, n + 1; return; end if;
  return query select n, prev, null::bigint;
end $$;

create function refuse_change() returns trigger language plpgsql as $$
begin raise exception '% is append-only', tg_table_name using errcode = 'CA409'; end $$;

do $$
declare t text;
begin
  foreach t in array array['firms','client_groups','access_grants','entities','registrations','contacts','portal_connections','documents','engagement_letters',
      'engagements','fee_arrangements','due_rules','holidays','extensions','rule_overrides','task_templates','obligations','tasks','time_entries','checklist_items',
      'upload_links','work_versions','review_events','filing_records','dsc_tokens','dsc_log','udins','client_actions','messages','invoices','receipts',
      'intakes','privacy_notices','privacy_acceptances'] loop
    execute format('create trigger audit after insert or update or delete on %I for each row execute function audit_row()', t);
  end loop;
  -- users: login bookkeeping is not a change worth logging row by row; auth writes its own events
  execute 'create trigger audit_ins after insert on users for each row execute function audit_row()';
  execute 'create trigger audit_upd after update of name, email, phone, roles, status, designation, weekly_capacity_minutes, hourly_rate_paise, password_hash, mfa_enrolled
           on users for each row execute function audit_row()';
  foreach t in array array['audit_log','audit_chain','review_events','work_versions','dsc_log','due_date_changes','deletion_log'] loop
    execute format('create trigger append_only before update or delete on %I for each row execute function refuse_change()', t);
    execute format('create trigger no_truncate before truncate on %I for each statement execute function refuse_change()', t);
  end loop;
end $$;

-- ---------- invariants ----------
create function check_gstin() returns trigger language plpgsql as $$
declare p text;
begin
  if new.type = 'GSTIN' then
    select pan into p from entities where id = new.entity_id;
    if p is not null and substr(new.identifier, 3, 10) <> p then
      raise exception 'GSTIN % belongs to PAN %, not to this entity', new.identifier, substr(new.identifier, 3, 10) using errcode = 'CA409';
    end if;
  end if;
  return new;
end $$;
create trigger check_gstin before insert or update on registrations for each row execute function check_gstin();

create function check_task_state() returns trigger language plpgsql as $$
begin
  if new.status = old.status then return new; end if;
  if new.status in ('filed','verified') or (new.status = 'closed' and new.requires_filing) then
    if not exists (select 1 from filing_records where task_id = new.id and superseded_at is null) then
      raise exception 'Record the filing first: an acknowledgement number, or a note of who filed it by hand' using errcode = 'CA409';
    end if;
  end if;
  if new.status = 'verified' and not exists (select 1 from filing_records where task_id = new.id and superseded_at is null and verification_status = 'verified') then
    raise exception 'This return has not been verified yet' using errcode = 'CA409';
  end if;
  if new.status in ('filed','verified','closed') and new.requires_udin
     and not exists (select 1 from udins where task_id = new.id and revoked_at is null) then
    raise exception 'A UDIN is required before this can be completed' using errcode = 'CA409';
  end if;
  new.status_changed_at := now();
  return new;
end $$;
create trigger check_task_state before update of status on tasks for each row execute function check_task_state();

create function check_review() returns trigger language plpgsql as $$
begin
  if new.action <> 'review_skipped' and exists (
      select 1 from work_versions where task_id = new.task_id and version = new.version and submitted_by = new.reviewer_id) then
    raise exception 'The person who submitted this version cannot review it' using errcode = 'CA409';
  end if;
  return new;
end $$;
create trigger check_review before insert on review_events for each row execute function check_review();

-- Documents are immutable. Only filing details, retention and the purge marker may change.
create function check_document() returns trigger language plpgsql as $$
begin
  if (new.sha256, new.storage_key, new.filename, new.size, new.mime, new.received_at, new.version, new.firm_id, new.source)
     is distinct from (old.sha256, old.storage_key, old.filename, old.size, old.mime, old.received_at, old.version, old.firm_id, old.source) then
    raise exception 'Documents cannot be altered; upload a new version' using errcode = 'CA409';
  end if;
  if new.purged_at is not null and old.purged_at is null
     and (old.retention_until is null or old.retention_until >= app_today()
          or exists (select 1 from client_groups g where g.id = old.client_group_id and (g.legal_hold_reason is not null or g.status <> 'exited'))) then
    raise exception 'This document must still be kept (until %)', coalesce(old.retention_until::text, 'a date is set') using errcode = 'CA409';
  end if;
  return new;
end $$;
create trigger check_document before update on documents for each row execute function check_document();
