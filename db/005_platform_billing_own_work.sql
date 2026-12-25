-- Firms asking to join, the console for whoever runs the platform, raising invoices in bulk, and work types a firm makes for itself.

-- ---------- the platform: above all firms, and blind to what is inside them ----------
-- The application has no rights on these tables. It reaches them only through the functions below, and every
-- function that shows or changes a firm needs the key of an operator's session that has passed both sign-in steps.
create table operators (
  id uuid primary key default gen_random_uuid(),
  name text not null, email text not null,
  password_hash text, totp_secret_enc bytea, totp_last_step bigint not null default 0, mfa_enrolled boolean not null default false,
  failed_attempts int not null default 0, locked_until timestamptz,
  setup_hash bytea unique, setup_expires_at timestamptz,
  created_at timestamptz not null default now(), last_login_at timestamptz
);
create unique index operators_email_uq on operators (lower(email));
create table operator_sessions (
  id uuid primary key default gen_random_uuid(),
  operator_id uuid not null references operators, token_hash bytea not null unique,
  mfa_ok boolean not null default false, ip text,
  created_at timestamptz not null default now(), last_seen_at timestamptz not null default now(), expires_at timestamptz not null, revoked_at timestamptz
);
create table firm_requests (
  id uuid primary key default gen_random_uuid(),
  firm_name text not null, state text not null, frn text, admin_name text not null, admin_email text not null, phone text, note text,
  status text not null default 'waiting' check (status in ('waiting','approved','refused')),
  ip text, created_at timestamptz not null default now(),
  decided_by uuid references operators, decided_at timestamptz, reason text, firm_id uuid references firms
);
create unique index firm_requests_one on firm_requests (lower(admin_email)) where status = 'waiting';
create table operator_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(), operator_id uuid references operators, action text not null, firm_id uuid, detail jsonb, ip text
);
create trigger append_only before update or delete on operator_log for each row execute function refuse_change();
create trigger no_truncate before truncate on operator_log for each statement execute function refuse_change();
alter table operators enable row level security;
alter table operator_sessions enable row level security;
alter table firm_requests enable row level security;
alter table operator_log enable row level security;
revoke all on operators, operator_sessions, firm_requests, operator_log from ca_app;

-- Anyone may ask. The answer is always the same, so asking does not reveal who is already a customer.
create function request_firm(p_firm text, p_state text, p_frn text, p_name text, p_email text, p_phone text, p_note text, p_ip text) returns void
  language plpgsql security definer set search_path = public as $$
begin
  if (select count(*) from firm_requests where status = 'waiting') >= 2000 then
    raise exception 'We cannot take more requests right now. Please write to us instead.' using errcode = 'CA409';
  end if;
  insert into firm_requests (firm_name, state, frn, admin_name, admin_email, phone, note, ip)
    values (p_firm, p_state, p_frn, p_name, p_email, p_phone, p_note, p_ip) on conflict do nothing;
end $$;

-- ---- signing in
create function op_by_email(p_email text) returns table (id uuid, password_hash text, mfa_enrolled boolean)
  language sql stable security definer set search_path = public as $$
  select o.id, o.password_hash, o.mfa_enrolled from operators o where lower(o.email) = lower(p_email) $$;
-- Counts one try at the authenticator code, before the code is looked at: eight, then four in each quarter of an hour until one is right.
create function op_try(p_id uuid) returns boolean language plpgsql security definer set search_path = public as $$
begin
  update operators set failed_attempts = failed_attempts + 1,
      locked_until = case when failed_attempts >= 7 and failed_attempts % 4 = 3 then now() + interval '15 minutes' end
   where id = p_id and (locked_until is null or locked_until < now());
  return found;
end $$;
create function op_failed(p_id uuid, p_what text, p_ip text) returns void language plpgsql security definer set search_path = public as $$
begin
  insert into operator_log (operator_id, action, detail, ip) values (p_id, 'login_failed', jsonb_build_object('what', p_what), p_ip);
end $$;
create function op_start(p_id uuid, p_hash bytea, p_ip text) returns void language plpgsql security definer set search_path = public as $$
begin
  insert into operator_sessions (operator_id, token_hash, ip, expires_at) values (p_id, p_hash, p_ip, now() + interval '10 hours');
end $$;
-- Thirty minutes without use ends it. There is no "keep me signed in" here.
create function op_session(p_hash bytea) returns table (operator_id uuid, name text, email text, mfa_ok boolean, mfa_enrolled boolean, totp_secret_enc bytea, totp_last_step bigint)
  language plpgsql security definer set search_path = public as $$
begin
  update operator_sessions set last_seen_at = now() where token_hash = p_hash and revoked_at is null and expires_at > now() and last_seen_at between now() - interval '30 minutes' and now() - interval '1 minute';
  return query select o.id, o.name, o.email, s.mfa_ok, o.mfa_enrolled, o.totp_secret_enc, o.totp_last_step
    from operator_sessions s join operators o on o.id = s.operator_id
   where s.token_hash = p_hash and s.revoked_at is null and s.expires_at > now() and s.last_seen_at > now() - interval '30 minutes';
end $$;
create function op_need(p_hash bytea) returns uuid language plpgsql stable security definer set search_path = public as $$
declare who uuid;
begin
  select s.operator_id into who from operator_sessions s
   where s.token_hash = p_hash and s.mfa_ok and s.revoked_at is null and s.expires_at > now() and s.last_seen_at > now() - interval '30 minutes';
  if who is null then raise exception 'not signed in as an operator' using errcode = 'CA403'; end if;
  return who;
end $$;
create function op_enrol(p_hash bytea, p_secret bytea) returns boolean language sql security definer set search_path = public as $$
  update operators o set totp_secret_enc = p_secret, totp_last_step = 0 from operator_sessions s
   where s.token_hash = p_hash and s.revoked_at is null and s.expires_at > now() and o.id = s.operator_id and not o.mfa_enrolled returning true $$;
create function op_passed(p_hash bytea, p_step bigint, p_ip text) returns boolean language plpgsql security definer set search_path = public as $$
declare who uuid;
begin
  -- A code works once: two requests with the same code cannot both move the step forward.
  update operators o set totp_last_step = p_step, mfa_enrolled = true, failed_attempts = 0, locked_until = null, last_login_at = now() from operator_sessions s
   where s.token_hash = p_hash and s.revoked_at is null and s.expires_at > now() and o.id = s.operator_id and o.totp_last_step < p_step returning o.id into who;
  if who is null then return false; end if;
  update operator_sessions set mfa_ok = true where token_hash = p_hash;
  insert into operator_log (operator_id, action, ip) values (who, 'login', p_ip);
  return true;
end $$;
create function op_logout(p_hash bytea) returns void language sql security definer set search_path = public as $$
  update operator_sessions set revoked_at = now() where token_hash = p_hash and revoked_at is null $$;
create function op_setup(p_hash bytea, p_password text) returns boolean language plpgsql security definer set search_path = public as $$
declare who uuid;
begin
  update operators set password_hash = p_password, setup_hash = null, setup_expires_at = null, failed_attempts = 0, locked_until = null
   where setup_hash = p_hash and setup_expires_at > now() returning id into who;
  if who is null then return false; end if;
  update operator_sessions set revoked_at = now() where operator_id = who and revoked_at is null;
  insert into operator_log (operator_id, action) values (who, 'password_set');
  return true;
end $$;

-- ---- what an operator can see and do: names and sizes of firms, never a client
create function op_requests(p_hash bytea, p_status text) returns setof jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform op_need(p_hash);
  return query select to_jsonb(r) - 'decided_by' || jsonb_build_object('decided_by_name', o.name, 'email_taken', exists (select 1 from users u where lower(u.email) = lower(r.admin_email)))
    from firm_requests r left join operators o on o.id = r.decided_by where r.status = p_status order by case when p_status = 'waiting' then r.created_at end, r.decided_at desc limit 200;
end $$;
create function op_firms(p_hash bytea, p_q text, p_offset int) returns setof jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform op_need(p_hash);
  return query select jsonb_build_object('id', f.id, 'name', f.legal_name, 'state', f.state, 'status', f.status, 'created_at', f.created_at, 'total', f.total,
      'people', (select count(*) from users u where u.firm_id = f.id and u.status = 'active'),
      'admins', (select count(*) from users u where u.firm_id = f.id and u.status = 'active' and 'principal' = any(u.roles)),
      'clients', (select count(*) from client_groups g where g.firm_id = f.id and g.status = 'active'),
      'last_login', (select max(u.last_login_at) from users u where u.firm_id = f.id),
      'contact', (select jsonb_build_object('name', r.admin_name, 'email', r.admin_email, 'phone', r.phone) from firm_requests r where r.firm_id = f.id limit 1))
    from (select x.*, count(*) over () total from firms x where p_q is null or x.legal_name ilike '%' || p_q || '%' order by x.legal_name, x.id limit 50 offset p_offset) f order by f.legal_name, f.id;
end $$;
create function op_log_list(p_hash bytea) returns setof jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform op_need(p_hash);
  return query select jsonb_build_object('id', l.id, 'at', l.at, 'who', o.name, 'action', l.action, 'firm', f.legal_name, 'detail', l.detail, 'ip', l.ip)
    from operator_log l left join operators o on o.id = l.operator_id left join firms f on f.id = l.firm_id order by l.id desc limit 200;
end $$;
create function op_create_firm(p_hash bytea, p_id uuid, p_name text, p_state text, p_key bytea, p_request uuid, p_ip text) returns void language plpgsql security definer set search_path = public as $$
declare who uuid := op_need(p_hash);
begin
  insert into firms (id, legal_name, state, states_of_practice, data_key_wrapped) values (p_id, p_name, p_state, array[p_state], p_key);
  if p_request is not null then
    update firm_requests set status = 'approved', decided_by = who, decided_at = now(), firm_id = p_id where id = p_request and status = 'waiting';
    if not found then raise exception 'This request has already been dealt with' using errcode = 'CA409'; end if;
  end if;
  insert into operator_log (operator_id, action, firm_id, detail, ip) values (who, 'firm_created', p_id, jsonb_build_object('name', p_name), p_ip);
end $$;
create function op_refuse(p_hash bytea, p_request uuid, p_reason text, p_ip text) returns boolean language plpgsql security definer set search_path = public as $$
declare who uuid := op_need(p_hash);
begin
  update firm_requests set status = 'refused', decided_by = who, decided_at = now(), reason = p_reason where id = p_request and status = 'waiting';
  if not found then return false; end if;
  insert into operator_log (operator_id, action, detail, ip) values (who, 'request_refused', jsonb_build_object('request', p_request, 'reason', p_reason), p_ip);
  return true;
end $$;
create function op_set_status(p_hash bytea, p_firm uuid, p_status text, p_reason text, p_ip text) returns boolean language plpgsql security definer set search_path = public as $$
declare who uuid := op_need(p_hash);
begin
  update firms set status = p_status where id = p_firm and status <> p_status;
  if not found then return false; end if;
  if p_status = 'suspended' then update sessions set revoked_at = now() where firm_id = p_firm and revoked_at is null; end if;
  -- The firm's own log says so too.
  insert into audit_log (firm_id, actor_label, action, object_type, object_id, detail, ip) values (p_firm, 'operator', 'firm_' || p_status, 'firms', p_firm, jsonb_build_object('reason', p_reason), p_ip);
  insert into operator_log (operator_id, action, firm_id, detail, ip) values (who, 'firm_' || p_status, p_firm, jsonb_build_object('reason', p_reason), p_ip);
  return true;
end $$;
-- A first link can be lost. Once anyone in the firm has set a password this finds nobody, so it is never a way in.
create function op_first_admin(p_hash bytea, p_firm uuid, p_ip text) returns uuid language plpgsql security definer set search_path = public as $$
declare who uuid := op_need(p_hash); admin uuid;
begin
  if exists (select 1 from users where firm_id = p_firm and (password_hash is not null or last_login_at is not null)) then return null; end if;
  select id into admin from users where firm_id = p_firm and status = 'active' and 'principal' = any(roles) order by created_at limit 1;
  if admin is not null then insert into operator_log (operator_id, action, firm_id, ip) values (who, 'setup_link', p_firm, p_ip); end if;
  return admin;
end $$;

do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and (p.proname like 'op\_%' or p.proname = 'request_firm') loop
    execute format('revoke execute on function %s from public', f.sig);
    execute format('grant execute on function %s to ca_app', f.sig);
  end loop;
end $$;

-- ---------- raising invoices for a whole period ----------
-- One row for each fee charged for each period. The key is what stops the same month being billed twice.
create table billed_fees (
  firm_id uuid not null, client_group_id uuid not null,
  fee_id uuid not null references fee_arrangements, period_key text not null, invoice_id uuid not null,
  primary key (fee_id, period_key),
  foreign key (invoice_id, client_group_id) references invoices (id, client_group_id) on update cascade
);
create index on billed_fees (invoice_id);
alter table billed_fees enable row level security;
create policy money on billed_fees using (firm_id = (select app_firm()) and (select app_money()) and ((select app_sees_all()) or client_group_id in (select app_visible_groups())));
grant select, insert, delete on billed_fees to ca_app;
create index fee_arrangements_client on fee_arrangements (client_group_id);
create index fee_arrangements_basis on fee_arrangements (firm_id, basis, client_group_id);
create index invoices_drafts on invoices (firm_id, id) where status = 'draft';
create index filing_records_filed on filing_records (firm_id, filed_on) where superseded_at is null;
-- A cancelled invoice frees its periods, so they can be billed again correctly.
create function free_billed_fees() returns trigger language plpgsql security definer set search_path = public as $$
begin delete from billed_fees where invoice_id = new.id; return null; end $$;
create trigger free_billed_fees after update of status on invoices for each row when (new.status = 'cancelled' and old.status <> 'cancelled') execute function free_billed_fees();

alter table bulk_jobs drop constraint bulk_jobs_kind_check;
alter table bulk_jobs add constraint bulk_jobs_kind_check check (kind in ('calendar','import','allocate','assign','chase','bill','issue'));

alter table messages drop constraint messages_kind_check;
alter table messages add constraint messages_kind_check check (kind in ('chase','filed','invoice','fee','notice','manual'));

-- ---------- steps the client has not done in time ----------
create index client_actions_late on client_actions (firm_id, escalate_at) where status = 'requested';

-- ---------- closing gaps found in a security review ----------
-- An invoice or a fee reminder carries an amount, so it is hidden from people who may not see fees.
drop policy via_task on messages;
create policy via_task on messages using (firm_id = (select app_firm()) and ((select app_sees_all()) or client_group_id in (select app_visible_groups()))
  and ((select app_all_tasks()) or task_id in (select id from tasks)) and (kind not in ('fee','invoice') or (select app_money())));
create index if not exists uploads_recent on uploads (firm_id, created_at) include (link_id, size);

-- Someone allowed to share clients out, or to choose who prepares the work, cannot turn a look at a client into keeping it.
create function guard_self() returns trigger language plpgsql as $$
declare me uuid := app_user();
begin
  if me is null or user_can(me, 'see_all_clients') or me in (old.primary_partner_id, old.primary_manager_id) or old.default_preparer_id is not distinct from me then return new; end if;
  if me in (new.primary_partner_id, new.primary_manager_id) or new.default_preparer_id is not distinct from me then
    raise exception 'Only an administrator can put you in charge of a client you do not already handle' using errcode = 'CA409';
  end if;
  return new;
end $$;
create trigger guard_self before update of primary_partner_id, primary_manager_id, default_preparer_id on client_groups
  for each row when (current_user = 'ca_app') execute function guard_self();
create function guard_own_access() returns trigger language plpgsql as $$
begin
  if new.user_id = app_user() and new.mode = 'allow' and new.revoked_at is null and not (app_roles() && array['principal']) then
    raise exception 'Only an administrator can give you a client' using errcode = 'CA409';
  end if;
  return new;
end $$;
create trigger guard_own_access before insert or update on access_grants for each row when (current_user = 'ca_app') execute function guard_own_access();
