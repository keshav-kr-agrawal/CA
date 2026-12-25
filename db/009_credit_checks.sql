-- A client's purchase register set against GSTR-2B: what the supplier reported, what the client booked, and what a person decided about each difference.
create table credit_checks (
  id uuid primary key, firm_id uuid not null references firms, client_group_id uuid not null, task_id uuid not null unique,
  registration_id uuid not null references registrations, period_key text not null,
  statement_id uuid not null references documents, register_id uuid not null references documents,
  header int not null, columns jsonb not null, headings jsonb not null,
  made_on date, warnings jsonb not null default '[]', skipped jsonb not null default '[]', unregistered jsonb not null default '{}',
  run_by uuid not null references users, run_at timestamptz not null default now(),
  foreign key (task_id, client_group_id, firm_id) references tasks (id, client_group_id, firm_id) on update cascade
);
create index on credit_checks (registration_id, period_key);
create table credit_lines (
  id uuid primary key, firm_id uuid not null references firms, client_group_id uuid not null, task_id uuid not null,
  check_id uuid not null references credit_checks on delete cascade, registration_id uuid not null, period_key text not null, n int not null,
  result text not null check (result in ('agree','likely','differs','again','portal_only','books_only','apart','barred')),
  gstin text not null, supplier text not null, portal jsonb, books jsonb, reason text,
  key text not null,                              -- supplier, sign and number, for finding the same bill in another month
  amount bigint not null,                         -- the tax in question, in paise
  igst bigint not null, cgst bigint not null, sgst bigint not null, cess bigint not null,   -- what would be claimed if it is taken
  decision text check (decision in ('take','leave')), note text, decided_by uuid references users, decided_at timestamptz,
  settled_by uuid references credit_checks on delete set null,    -- the later month that found the other side of it
  foreign key (task_id, client_group_id, firm_id) references tasks (id, client_group_id, firm_id) on update cascade
);
create index on credit_lines (check_id, result, n);
create index credit_lines_open on credit_lines (registration_id, period_key) where result in ('portal_only','books_only') and settled_by is null;
create index credit_lines_key on credit_lines (registration_id, key) where result in ('agree','likely','differs');
create index on credit_lines (settled_by) where settled_by is not null;
do $$
declare t text;
begin
  foreach t in array array['credit_checks','credit_lines'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy via_task on %I using (firm_id = (select app_firm()) and ((select app_sees_all()) or client_group_id in (select app_visible_groups()))
                      and ((select app_all_tasks()) or task_id in (select id from tasks)))', t);
    execute format('grant select, insert, update, delete on %I to ca_app', t);
  end loop;
end $$;
