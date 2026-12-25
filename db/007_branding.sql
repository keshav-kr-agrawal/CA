-- A firm's logo, shown on its invoices, letters and the pages its clients open. Kept apart from firms so that reading the firm stays light.
create table firm_logos (
  firm_id uuid primary key references firms,
  mime text not null check (mime in ('image/png','image/jpeg')),
  image bytea not null check (octet_length(image) <= 200000),
  updated_at timestamptz not null default now()
);
alter table firm_logos enable row level security;
create policy firm on firm_logos using (firm_id = (select app_firm())) with check (firm_id = (select app_firm()) and (select app_admin()));
grant select, insert, update, delete on firm_logos to ca_app;
