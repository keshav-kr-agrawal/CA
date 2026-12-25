-- Harder to break into, and easier to work in together.

-- ---------- signing in ----------
-- When a code from the authenticator was last given in this session. Sensitive acts ask again after ten minutes.
alter table sessions add column confirmed_at timestamptz;
-- A new authenticator is kept with the session that is setting it up, and replaces the old one only when a code from it has been accepted.
alter table sessions add column new_totp_enc bytea;
alter table sessions add column may_enrol boolean not null default false;
update sessions set confirmed_at = created_at where mfa_ok;

create table recovery_codes (
  firm_id uuid not null references firms, user_id uuid not null references users,
  code_hash bytea primary key, created_at timestamptz not null default now(), used_at timestamptz
);
create index on recovery_codes (user_id);
-- Browsers a person has signed in from before. Anything else raises an alert.
create table known_devices (
  firm_id uuid not null references firms, user_id uuid not null references users,
  token_hash bytea not null, first_seen_at timestamptz not null default now(), last_seen_at timestamptz not null default now(),
  primary key (user_id, token_hash)
);

-- Empty means anywhere. Otherwise only these addresses, and people who are marked as working from outside.
alter table firms add column networks cidr[] not null default '{}';
alter table users add column any_network boolean not null default false;
alter table users add column digest boolean not null default true;

create function network_ok(p_user uuid, p_ip text) returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select cardinality(f.networks) = 0 or u.any_network or coalesce(p_ip::inet <<= any (f.networks), false)
    from users u join firms f on f.id = u.firm_id where u.id = p_user), false) $$;

drop function auth_session(bytea);
create function auth_session(p_hash bytea, p_ip text)
  returns table (id uuid, firm_id uuid, user_id uuid, mfa_ok boolean, shared_device boolean, last_seen_at timestamptz, confirmed_at timestamptz, may_enrol boolean, enrolled boolean)
  language sql stable security definer set search_path = public as $$
  select s.id, s.firm_id, s.user_id, s.mfa_ok, s.shared_device, s.last_seen_at, s.confirmed_at, s.may_enrol, u.mfa_enrolled
    from sessions s join users u on u.id = s.user_id join firms f on f.id = u.firm_id
   where s.token_hash = p_hash and s.revoked_at is null and s.expires_at > now() and u.status = 'active' and f.status = 'active' and network_ok(u.id, p_ip) $$;

-- Who may work from outside is the administrator's decision too.
drop trigger guard_people on users;
create trigger guard_people before update on users for each row
  when (current_user = 'ca_app' and (old.roles, old.overrides, old.status, old.firm_id, old.any_network) is distinct from (new.roles, new.overrides, new.status, new.firm_id, new.any_network)) execute function guard_people();
create function guard_networks() returns trigger language plpgsql as $$
begin
  if not app_admin() then raise exception 'Only an administrator can change this' using errcode = 'CA403'; end if;
  return new;
end $$;
create trigger guard_networks before update on firms for each row
  when (current_user = 'ca_app' and (old.networks, old.mfa_required, old.restrict_partners, old.front_desk_sees_all) is distinct from (new.networks, new.mfa_required, new.restrict_partners, new.front_desk_sees_all)) execute function guard_networks();
drop trigger audit_upd on users;
create trigger audit_upd after update of name, email, phone, roles, overrides, status, designation, weekly_capacity_minutes, hourly_rate_paise, password_hash, mfa_enrolled, any_network
  on users for each row execute function audit_row();

-- How many documents one person has opened today. An account someone has broken into is stopped before it has emptied the firm.
create table document_opens (
  firm_id uuid not null references firms, user_id uuid not null references users, day date not null, n int not null default 0,
  primary key (user_id, day)
);

-- ---------- telling people things ----------
create table notifications (
  id uuid primary key, firm_id uuid not null references firms, user_id uuid not null references users,
  kind text not null check (kind in ('assigned','assigned_many','to_review','returned','approved','comment','client_answer','client_sent','leave_asked','leave_decided','security')),
  task_id uuid, actor_id uuid references users, detail jsonb not null default '{}',
  created_at timestamptz not null default now(), read_at timestamptz,
  foreign key (user_id, firm_id) references users (id, firm_id)
);
create index on notifications (user_id, created_at desc);
create index notifications_unread on notifications (user_id) where read_at is null;

create table task_comments (
  id uuid primary key, firm_id uuid not null references firms, client_group_id uuid not null, task_id uuid not null,
  user_id uuid not null references users, body text not null check (length(body) between 1 and 4000), mentions uuid[] not null default '{}', created_at timestamptz not null default now(),
  foreign key (task_id, client_group_id, firm_id) references tasks (id, client_group_id, firm_id),
  foreign key (user_id, firm_id) references users (id, firm_id)
);
create index on task_comments (task_id, created_at);
create index on task_comments (client_group_id);

-- ---------- the client's yes, before filing ----------
create table client_approvals (
  id uuid primary key, firm_id uuid not null references firms, client_group_id uuid not null, task_id uuid not null,
  version int not null, shown jsonb not null, note text, document_id uuid, contact_id uuid,
  asked_by uuid not null references users, asked_at timestamptz not null default now(), expires_at timestamptz not null,
  status text not null default 'waiting' check (status in ('waiting','approved','changes','withdrawn')),
  -- Wrong tries at the PAN check. After five the link is dead.
  tries int not null default 0, opened_at timestamptz,
  answered_at timestamptz, answered_name text, answered_ip text, answered_ua text, comment text,
  check ((status in ('approved','changes')) = (answered_at is not null)),
  foreign key (task_id, client_group_id, firm_id) references tasks (id, client_group_id, firm_id) on update cascade,
  foreign key (document_id) references documents,
  foreign key (asked_by, firm_id) references users (id, firm_id)
);
create index on client_approvals (task_id, asked_at desc);
create index on client_approvals (client_group_id);
create unique index client_approvals_one on client_approvals (task_id) where status = 'waiting';

-- The answer is the client's. Nobody at the firm can write one, or change what was shown.
create function guard_answer() returns trigger language plpgsql as $$
begin
  if old.status <> 'waiting' then raise exception 'This has already been answered' using errcode = 'CA409'; end if;
  if (new.id, new.task_id, new.version, new.shown, new.note, new.document_id, new.asked_by, new.asked_at) is distinct from (old.id, old.task_id, old.version, old.shown, old.note, old.document_id, old.asked_by, old.asked_at) then
    raise exception 'What the client was shown cannot be changed' using errcode = 'CA409';
  end if;
  if new.status in ('approved','changes') and app_user() is not null then raise exception 'Only the client can answer this' using errcode = 'CA409'; end if;
  return new;
end $$;
create trigger guard_answer before update on client_approvals for each row execute function guard_answer();
create function guard_new_answer() returns trigger language plpgsql as $$
begin
  if new.status <> 'waiting' then raise exception 'Only the client can answer this' using errcode = 'CA409'; end if;
  return new;
end $$;
create trigger guard_new_answer before insert on client_approvals for each row when (current_user = 'ca_app') execute function guard_new_answer();

create function auth_approval(p_id uuid) returns table (firm_id uuid) language sql stable security definer set search_path = public as $$
  select a.firm_id from client_approvals a join client_groups g on g.id = a.client_group_id join firms f on f.id = a.firm_id
   where a.id = p_id and a.status <> 'withdrawn' and a.expires_at > now() and a.tries < 5 and g.status <> 'exited' and f.status = 'active' $$;

alter table messages drop constraint messages_kind_check;
alter table messages add constraint messages_kind_check check (kind in ('chase','filed','invoice','fee','notice','manual','approval'));

-- ---------- leave ----------
create table staff_leave (
  id uuid primary key, firm_id uuid not null references firms, user_id uuid not null references users,
  from_day date not null, to_day date not null, reason text,
  status text not null default 'asked' check (status in ('asked','approved','refused','cancelled')),
  decided_by uuid references users, decided_at timestamptz, created_at timestamptz not null default now(),
  check (to_day >= from_day and to_day - from_day <= 366),
  foreign key (user_id, firm_id) references users (id, firm_id)
);
create index on staff_leave (firm_id, to_day) where status in ('asked','approved');
create index on staff_leave (user_id, to_day);
create function guard_leave() returns trigger language plpgsql as $$
begin
  if new.status in ('approved','refused') and not (app_admin() or (app_can('assign_work') and new.user_id is distinct from app_user())) then
    raise exception 'Someone else has to agree to this' using errcode = 'CA409';
  end if;
  if tg_op = 'INSERT' and new.user_id is distinct from app_user() and not app_can('assign_work') then raise exception 'not allowed' using errcode = 'CA403'; end if;
  if tg_op = 'UPDATE' and (new.user_id, new.from_day, new.to_day) is distinct from (old.user_id, old.from_day, old.to_day) then raise exception 'Ask for new dates instead' using errcode = 'CA409'; end if;
  return new;
end $$;
create trigger guard_leave before insert or update on staff_leave for each row when (current_user = 'ca_app') execute function guard_leave();

-- The week from today, less the working days someone is away.
create function week_capacity(p_user uuid, p_full int, p_off int[]) returns int language sql stable security definer set search_path = public as $$
  select case when not exists (select 1 from staff_leave l where l.user_id = p_user and l.status = 'approved' and l.from_day <= app_today() + 6 and l.to_day >= app_today()) then p_full
    else (select coalesce(round(p_full * (1 - count(*) filter (where exists (select 1 from staff_leave l where l.user_id = p_user and l.status = 'approved' and d::date between l.from_day and l.to_day))::numeric / nullif(count(*), 0)))::int, p_full)
            from generate_series(app_today(), app_today() + 6, interval '1 day') d where not extract(dow from d)::int = any (p_off)) end $$;

create or replace function app_staff_load() returns table (
    user_id uuid, open_tasks bigint, due_7d bigint, blocked bigint, minutes_open bigint, minutes_7d bigint, capacity int, over_capacity boolean)
  language sql stable security definer set search_path = public as $$
  select u.id, coalesce(x.n, 0), coalesce(x.n7, 0), coalesce(x.b, 0), coalesce(x.m, 0), coalesce(x.m7, 0), c.cap, coalesce(x.m7, 0) > c.cap
    from users u join firms f on f.id = u.firm_id
    cross join lateral (select week_capacity(u.id, u.weekly_capacity_minutes, f.weekend_days::int[]) cap offset 0) c
    left join lateral (
      select count(*) n, count(*) filter (where w.due_on <= app_today() + 7) n7, count(*) filter (where w.status = 'blocked') b,
             sum(w.minutes_left)::bigint m, (sum(w.minutes_left) filter (where w.due_on <= app_today() + 7))::bigint m7
        from work w where w.assigned_to = u.id and w.is_open and w.status in ('not_started','in_progress','blocked')) x on true
   where u.firm_id = app_firm() and u.status = 'active' and app_all_tasks() $$;
create or replace function app_over_capacity() returns uuid[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(u.id), '{}') from users u join firms f on f.id = u.firm_id
    join (select w.assigned_to, sum(w.minutes_left) m from work w
           where w.firm_id = app_firm() and w.due_on <= app_today() + 7 and w.status in ('not_started','in_progress','blocked') group by 1) x on x.assigned_to = u.id
   where u.firm_id = app_firm() and x.m > week_capacity(u.id, u.weekly_capacity_minutes, f.weekend_days::int[]) $$;

-- ---------- who sees what ----------
do $$
declare t text;
begin
  foreach t in array array['recovery_codes','known_devices','document_opens','notifications','task_comments','client_approvals','staff_leave'] loop
    execute format('alter table %I enable row level security', t);
  end loop;
  foreach t in array array['task_comments','client_approvals'] loop
    execute format('create policy via_task on %I using (firm_id = (select app_firm()) and ((select app_sees_all()) or client_group_id in (select app_visible_groups()))
                      and ((select app_all_tasks()) or task_id in (select id from tasks)))', t);
    execute format('create trigger audit after insert or update on %I for each row execute function audit_row()', t);
  end loop;
  -- A person's own sign-in material. An administrator sees that it exists, never whose browser it is.
  foreach t in array array['recovery_codes','known_devices','document_opens'] loop
    execute format('create policy own on %I using (firm_id = (select app_firm()) and (user_id = (select app_user()) or (select app_admin())))', t);
  end loop;
end $$;
create policy own on notifications for select using (firm_id = (select app_firm()) and (user_id = (select app_user()) or (select app_system())));
create policy mark on notifications for update using (firm_id = (select app_firm()) and user_id = (select app_user()));
create policy tell on notifications for insert with check (firm_id = (select app_firm()));
create policy firm on staff_leave using (firm_id = (select app_firm()) and (user_id = (select app_user()) or status in ('asked','approved') or (select app_can('assign_work')))) with check (firm_id = (select app_firm()));
create trigger audit after insert or update on staff_leave for each row execute function audit_row();
create trigger append_only before update or delete on task_comments for each row execute function refuse_change();

grant select, insert, update on known_devices, document_opens, staff_leave, client_approvals, recovery_codes to ca_app;
grant delete on recovery_codes, known_devices to ca_app;
grant select, insert on task_comments, notifications to ca_app;
grant update (read_at) on notifications to ca_app;
create policy tidy on notifications for delete using (firm_id = (select app_firm()) and (select app_system()));
grant delete on notifications to ca_app;

-- ---------- a stranger guessing from many places must not shut the real person out ----------
create function known_device(p_email text, p_hash bytea) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from known_devices d join users u on u.id = d.user_id where lower(u.email) = lower(p_email) and d.token_hash = p_hash and d.last_seen_at > now() - interval '400 days') $$;
create table operator_devices (operator_id uuid not null references operators, token_hash bytea not null, created_at timestamptz not null default now(), primary key (operator_id, token_hash));
alter table operator_devices enable row level security;
revoke all on operator_devices from ca_app;
create function op_known(p_email text, p_hash bytea) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from operator_devices d join operators o on o.id = d.operator_id where lower(o.email) = lower(p_email) and d.token_hash = p_hash and d.created_at > now() - interval '400 days') $$;
create function op_remember(p_hash bytea, p_device bytea) returns void language plpgsql security definer set search_path = public as $$
declare who uuid := op_need(p_hash);
begin
  delete from operator_devices where operator_id = who and created_at < now() - interval '400 days';
  insert into operator_devices (operator_id, token_hash) values (who, p_device) on conflict do nothing;
end $$;
revoke execute on function op_known(text, bytea), op_remember(bytea, bytea) from public;
grant execute on function op_known(text, bytea), op_remember(bytea, bytea) to ca_app;
