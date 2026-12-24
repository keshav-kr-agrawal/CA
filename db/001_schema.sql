-- Tables. Every client-owned row carries firm_id AND client_group_id so that the
-- row-level security policies in 002 never need a join to decide visibility.
-- Composite foreign keys stop a row from pointing at another firm's or another client's parent.

create table firms (
  id uuid primary key,
  legal_name text not null,
  frn text, pan text, tan text, gstin text,
  address text, state text not null,
  states_of_practice text[] not null default '{}',
  timezone text not null default 'Asia/Kolkata',
  lead_days int not null default 7 check (lead_days between 0 and 60),
  weekend_days int[] not null default '{0}',           -- 0 = Sunday
  restrict_partners boolean not null default true,     -- a partner cannot read another partner's clients
  front_desk_sees_all boolean not null default true,
  mfa_required boolean not null default true,
  settings jsonb not null default '{}',
  data_key_wrapped bytea not null,
  created_at timestamptz not null default now()
);

create table users (
  id uuid primary key,
  firm_id uuid not null references firms,
  name text not null,
  email text not null,
  phone text,
  roles text[] not null check (cardinality(roles) > 0 and roles <@ array['principal','partner','manager','article','admin']),
  icai_membership_no text check (icai_membership_no ~ '^[0-9]{6}$'),
  designation text,
  date_of_joining date,
  status text not null default 'active' check (status in ('active','left')),
  left_on date,
  weekly_capacity_minutes int not null default 2400 check (weekly_capacity_minutes between 0 and 6000),
  hourly_rate_paise bigint not null default 0,
  password_hash text,
  totp_secret_enc bytea,
  totp_last_step bigint not null default 0,
  mfa_enrolled boolean not null default false,
  failed_attempts int not null default 0,
  locked_until timestamptz,
  last_login_at timestamptz,
  created_at timestamptz not null default now(),
  unique (id, firm_id)
);
create unique index users_email_uq on users (lower(email));

create table sessions (
  id uuid primary key,
  firm_id uuid not null references firms,
  user_id uuid not null references users,
  token_hash bytea not null unique,
  mfa_ok boolean not null default false,
  shared_device boolean not null default false,
  ip text, user_agent text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz
);
create index on sessions (user_id) where revoked_at is null;

create table user_tokens (
  token_hash bytea primary key,
  firm_id uuid not null references firms,
  user_id uuid not null references users,
  expires_at timestamptz not null,
  used_at timestamptz
);

create table client_groups (
  id uuid primary key,
  firm_id uuid not null references firms,
  name text not null,
  primary_partner_id uuid not null,
  primary_manager_id uuid not null,
  default_preparer_id uuid,
  source text not null default 'other' check (source in ('referral','walk_in','digital','existing_client','other')),
  referred_by_group_id uuid,
  referrer_name text,
  status text not null default 'active' check (status in ('active','dormant','exited')),
  onboarded_on date not null default current_date,
  exited_on date,
  data_posture text not null default 'both' check (data_posture in ('fiduciary','processor','both')),
  legal_hold_reason text,
  import_id uuid,
  created_at timestamptz not null default now(),
  unique (id, firm_id),
  foreign key (primary_partner_id, firm_id) references users (id, firm_id),
  foreign key (primary_manager_id, firm_id) references users (id, firm_id),
  foreign key (default_preparer_id, firm_id) references users (id, firm_id),
  foreign key (referred_by_group_id, firm_id) references client_groups (id, firm_id)
);
create index on client_groups (firm_id, primary_partner_id);
create index on client_groups (firm_id, primary_manager_id);

create table access_grants (
  id uuid primary key,
  firm_id uuid not null references firms,
  client_group_id uuid not null,
  user_id uuid not null,
  mode text not null check (mode in ('allow','deny')),
  reason text not null check (length(trim(reason)) > 0),
  granted_by uuid not null,
  granted_at timestamptz not null default now(),
  expires_at timestamptz,
  revoked_at timestamptz,
  foreign key (client_group_id, firm_id) references client_groups (id, firm_id),
  foreign key (user_id, firm_id) references users (id, firm_id)
);
create unique index access_grants_one on access_grants (client_group_id, user_id) where revoked_at is null;
create index on access_grants (user_id) where revoked_at is null;

create table entities (
  id uuid primary key,
  firm_id uuid not null references firms,
  client_group_id uuid not null,
  legal_name text not null check (length(trim(legal_name)) > 0),
  entity_type text not null check (entity_type in
    ('individual','proprietorship','huf','partnership','llp','private_limited','public_limited','opc','trust','society','aop')),
  pan text check (pan ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'),
  tan text check (tan ~ '^[A-Z]{4}[0-9]{5}[A-Z]$'),
  cin text check (cin ~ '^([LUF][0-9]{5}[A-Z]{2}[0-9]{4}[A-Z]{3}[0-9]{6}|[A-Z]{3}-[0-9]{4})$'),
  incorporated_on date,
  address text,
  state text not null,
  turnover_band text not null default 'lt_2cr' check (turnover_band in ('lt_2cr','2cr_5cr','5cr_10cr','gt_10cr')),
  profile jsonb not null default '{}',        -- facts that decide which rules apply
  track_from date not null default current_date, -- the firm is answerable for due dates on or after this day
  extra_lead_days int not null default 0 check (extra_lead_days between 0 and 180),
  status text not null default 'active' check (status in ('active','closed')),
  created_at timestamptz not null default now(),
  unique (id, client_group_id, firm_id),
  foreign key (client_group_id, firm_id) references client_groups (id, firm_id)
);
-- PAN identifies a legal person. A proprietorship shares its owner's PAN, so it is one entity, not two.
create unique index entities_pan_uq on entities (firm_id, pan) where status = 'active';
create index on entities (client_group_id);

create table registrations (
  id uuid primary key,
  firm_id uuid not null, client_group_id uuid not null, entity_id uuid not null,
  type text not null check (type in ('GSTIN','PT','IEC','S&E','OTHER')),
  identifier text not null,
  state text,
  trade_name text,
  scheme text check (scheme in ('regular','qrmp','composition')),
  registered_on date, cancelled_on date,
  created_at timestamptz not null default now(),
  check (type <> 'GSTIN' or (identifier ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$' and scheme is not null and state is not null)),
  unique (firm_id, type, identifier),
  unique (id, entity_id),
  foreign key (entity_id, client_group_id, firm_id) references entities (id, client_group_id, firm_id) on update cascade
);
create index on registrations (entity_id);

create table contacts (
  id uuid primary key,
  firm_id uuid not null, client_group_id uuid not null,
  entity_id uuid,
  name text not null,
  role text,
  phone text, email text, whatsapp text,
  primary_for text[] not null default '{}' check (primary_for <@ array['documents','approvals','payments']),
  preferred_channel text not null default 'whatsapp' check (preferred_channel in ('whatsapp','email','phone')),
  consent jsonb not null default '{}',        -- {"email": {"on": "2026-04-01", "by": "Name"}, ...}
  created_at timestamptz not null default now(),
  foreign key (client_group_id, firm_id) references client_groups (id, firm_id),
  foreign key (entity_id, client_group_id, firm_id) references entities (id, client_group_id, firm_id)
);
create index on contacts (client_group_id);

create table portal_connections (
  id uuid primary key,
  firm_id uuid not null, client_group_id uuid not null, entity_id uuid not null,
  registration_id uuid,
  portal text not null check (portal in ('incometax','gst','mca','traces')),
  mode text not null default 'manual' check (mode in ('manual','api')),
  credential_reference text,                  -- where the secret lives, never the secret
  authorised_by_name text not null, authorised_on date not null,
  recorded_by uuid not null, expires_on date, withdrawn_at timestamptz,
  last_polled_at timestamptz, last_status text, health text not null default 'manual',
  created_at timestamptz not null default now(),
  foreign key (entity_id, client_group_id, firm_id) references entities (id, client_group_id, firm_id) on update cascade,
  foreign key (registration_id, entity_id) references registrations (id, entity_id),
  check (portal <> 'gst' or registration_id is not null)  -- GST authorisation is per GSTIN
);
create unique index portal_connections_one on portal_connections
  (entity_id, portal, coalesce(registration_id, '00000000-0000-0000-0000-000000000000')) where withdrawn_at is null;

create table documents (
  id uuid primary key,
  firm_id uuid not null references firms,
  client_group_id uuid, entity_id uuid, task_id uuid, checklist_item_id uuid,
  uploaded_by uuid, upload_link_id uuid,
  source text not null check (source in ('upload','client_link','email','whatsapp','portal','import','share')),
  filename text not null, mime text not null, size bigint not null,
  storage_key text not null, sha256 text not null,
  version int not null default 1, supersedes_id uuid references documents,
  received_at timestamptz not null default now(),
  retention_until date, retention_basis text,
  is_client_visible boolean not null default false,
  text_status text not null default 'pending' check (text_status in ('pending','done','none','failed')),
  purged_at timestamptz,
  foreign key (client_group_id, firm_id) references client_groups (id, firm_id),
  foreign key (entity_id, client_group_id, firm_id) references entities (id, client_group_id, firm_id)
);
create index on documents (client_group_id, received_at desc);
create index on documents (task_id);
create index on documents (firm_id, text_status) where text_status = 'pending';
-- The same bytes for the same entity are one document, however many times they are sent.
create unique index documents_dedupe on documents
  (client_group_id, coalesce(entity_id, '00000000-0000-0000-0000-000000000000'), sha256) where purged_at is null;

create table document_text (
  document_id uuid primary key references documents,
  firm_id uuid not null, client_group_id uuid,
  body text not null,
  tsv tsvector generated always as (to_tsvector('simple', left(body, 500000))) stored
);
create index on document_text using gin (tsv);

create table engagement_letters (
  id uuid primary key,
  firm_id uuid not null, client_group_id uuid not null,
  status text not null default 'draft' check (status in ('draft','sent','signed','on_record')),
  body text,
  document_id uuid references documents,
  sent_on date, signed_on date, signed_by_name text, recorded_by uuid,
  created_at timestamptz not null default now(),
  check (status not in ('signed','on_record') or (signed_by_name is not null and recorded_by is not null)),
  unique (id, client_group_id),
  foreign key (client_group_id, firm_id) references client_groups (id, firm_id)
);

create table engagements (
  id uuid primary key,
  firm_id uuid not null, client_group_id uuid not null, entity_id uuid not null,
  letter_id uuid,
  type text not null check (type in ('gst','tds','itr','tax_audit','statutory_audit','roc','pt','certification','advisory','notice')),
  starts_on date not null default current_date, ends_on date,
  status text not null default 'active' check (status in ('active','ended')),
  created_at timestamptz not null default now(),
  foreign key (entity_id, client_group_id, firm_id) references entities (id, client_group_id, firm_id) on update cascade,
  foreign key (letter_id, client_group_id) references engagement_letters (id, client_group_id)
);
create unique index engagements_one on engagements (entity_id, type) where status = 'active';

-- Fees sit apart from engagements so that the people who may not see money cannot read them at all.
create table fee_arrangements (
  id uuid primary key,
  firm_id uuid not null, client_group_id uuid not null,
  engagement_id uuid references engagements,
  description text not null,
  basis text not null check (basis in ('annual','quarterly','monthly','per_filing','hourly','one_time')),
  amount_paise bigint not null check (amount_paise >= 0),
  starts_on date not null default current_date, ends_on date,
  foreign key (client_group_id, firm_id) references client_groups (id, firm_id)
);

create table due_rules (
  id uuid primary key,
  firm_id uuid not null references firms,
  code text not null, version int not null,
  name text not null,
  obligation_type text not null,
  service text not null, portal text,
  definition jsonb not null,
  effective_from date not null,               -- first period start this version governs
  source_note text not null,
  active boolean not null default true,
  confirmed_by uuid, confirmed_at timestamptz,
  created_by uuid, created_at timestamptz not null default now(),
  unique (firm_id, code, version)
);

create table holidays (
  firm_id uuid not null references firms, day date not null, name text not null,
  primary key (firm_id, day)
);

create table extensions (
  id uuid primary key,
  firm_id uuid not null references firms,
  rule_codes text[] not null check (cardinality(rule_codes) > 0),
  period_key text not null,
  states text[], entity_types text[],
  new_due_date date not null,
  reason text not null check (length(trim(reason)) > 0),
  notification_ref text not null check (length(trim(notification_ref)) > 0),
  created_by uuid not null, created_at timestamptz not null default now(),
  revoked_by uuid, revoked_at timestamptz
);

create table rule_overrides (
  id uuid primary key,
  firm_id uuid not null, client_group_id uuid not null, entity_id uuid not null,
  rule_code text not null,
  lead_days int check (lead_days between 0 and 180),
  excluded boolean not null default false,
  reason text not null check (length(trim(reason)) > 0),
  created_by uuid not null, created_at timestamptz not null default now(),
  unique (entity_id, rule_code),
  foreign key (entity_id, client_group_id, firm_id) references entities (id, client_group_id, firm_id) on update cascade
);

create table task_templates (
  id uuid primary key,
  firm_id uuid not null references firms,
  task_type text not null,                    -- an obligation type, or an ad hoc type
  title text not null,
  adhoc boolean not null default false,
  checklist jsonb not null default '[]',      -- [{"label": "...", "required": true, "entity_types": [...]?}]
  figures jsonb not null default '[]',        -- [{"key": "...", "label": "..."}]
  estimate_minutes int not null default 60,
  requires_signer boolean not null default false,
  requires_udin boolean not null default false,
  requires_dsc boolean not null default false,
  needs_verification boolean not null default false,
  ack_type text,                              -- which evidence a filing of this type produces
  unique (firm_id, task_type)
);

create table obligations (
  id uuid primary key,
  firm_id uuid not null, client_group_id uuid not null, entity_id uuid not null,
  registration_id uuid, engagement_id uuid references engagements,
  rule_id uuid not null references due_rules,
  rule_code text not null, obligation_type text not null, name text not null,
  portal text,
  period_key text not null, period_start date not null, period_end date not null,
  base_due date not null,                     -- what the rule says
  statutory_due date not null,                -- after any extension
  internal_due date not null,
  status text not null default 'not_started' check (status in
    ('not_started','in_preparation','prepared','under_review','approved','filed','verified','defect_raised','notice_received','cancelled')),
  hold_reason text,                           -- why no task has been opened
  filed_on date,
  cancelled_reason text,
  created_at timestamptz not null default now(),
  unique (id, client_group_id, firm_id),
  check (status <> 'cancelled' or cancelled_reason is not null),
  foreign key (entity_id, client_group_id, firm_id) references entities (id, client_group_id, firm_id) on update cascade,
  foreign key (registration_id, entity_id) references registrations (id, entity_id)
);
-- One obligation per type and period. Each GSTIN is its own filer, so the registration is part of the key.
create unique index obligations_one on obligations
  (entity_id, obligation_type, period_key, coalesce(registration_id, '00000000-0000-0000-0000-000000000000'))
  where status <> 'cancelled';
create index on obligations (firm_id, statutory_due);
create index on obligations (client_group_id);

create table due_date_changes (
  id uuid primary key default gen_random_uuid(),
  firm_id uuid not null, client_group_id uuid not null, obligation_id uuid not null references obligations,
  old_statutory date not null, new_statutory date not null,
  old_internal date not null, new_internal date not null,
  cause text not null check (cause in ('extension','extension_revoked','rule','client')),
  extension_id uuid references extensions,
  note text not null, changed_by uuid, changed_at timestamptz not null default now()
);
create index on due_date_changes (obligation_id);

create table tasks (
  id uuid primary key,
  firm_id uuid not null, client_group_id uuid not null, entity_id uuid not null,
  obligation_id uuid,
  origin text not null check (origin in ('calendar','client_request','internal')),
  adhoc_reason text,
  task_type text not null, title text not null,
  assigned_to uuid not null, reviewer_id uuid, signer_id uuid,
  status text not null default 'not_started' check (status in
    ('not_started','in_progress','blocked','in_review','approved','filed','verified','closed','cancelled')),
  review_stage text check (review_stage in ('review','sign')),
  priority int not null default 0 check (priority between 0 and 2),
  estimate_minutes int not null default 60 check (estimate_minutes >= 0),
  blocked_reason text, blocked_since timestamptz,
  due_on date not null,
  statutory_due date,
  current_version int not null default 0,
  requires_udin boolean not null default false,
  requires_dsc boolean not null default false,
  needs_verification boolean not null default false,
  requires_filing boolean not null default true,
  cancelled_reason text,
  created_by uuid, created_at timestamptz not null default now(),
  status_changed_at timestamptz not null default now(),
  completed_at timestamptz,
  unique (id, client_group_id, firm_id),
  check (obligation_id is not null or (adhoc_reason is not null and length(trim(adhoc_reason)) > 0)),
  check (status <> 'blocked' or blocked_reason is not null),
  check (status <> 'cancelled' or cancelled_reason is not null),
  check ((status = 'in_review') = (review_stage is not null)),
  foreign key (entity_id, client_group_id, firm_id) references entities (id, client_group_id, firm_id) on update cascade,
  foreign key (obligation_id, client_group_id, firm_id) references obligations (id, client_group_id, firm_id) on update cascade,
  foreign key (assigned_to, firm_id) references users (id, firm_id),
  foreign key (reviewer_id, firm_id) references users (id, firm_id),
  foreign key (signer_id, firm_id) references users (id, firm_id)
);
create unique index tasks_one_live on tasks (obligation_id) where status <> 'cancelled';
create index on tasks (firm_id, assigned_to) where status not in ('filed','verified','closed','cancelled');
create index on tasks (client_group_id);
create index on tasks (reviewer_id);
create index on tasks (signer_id) where signer_id is not null;
create index on tasks (assigned_to);
create index on tasks (firm_id, due_on);

alter table documents add foreign key (task_id) references tasks;

create table time_entries (
  id uuid primary key,
  firm_id uuid not null, client_group_id uuid not null, task_id uuid not null,
  user_id uuid not null, minutes int not null check (minutes between 1 and 1440),
  worked_on date not null, created_at timestamptz not null default now(),
  foreign key (task_id, client_group_id, firm_id) references tasks (id, client_group_id, firm_id) on update cascade
);
create index on time_entries (task_id);

create table checklist_items (
  id uuid primary key,
  firm_id uuid not null, client_group_id uuid not null, task_id uuid not null,
  label text not null, required boolean not null default true, sort int not null default 0,
  state text not null default 'not_asked' check (state in ('not_asked','asked','received','rejected','waived')),
  asked_at timestamptz, received_at timestamptz,
  received_document_id uuid references documents,
  rejected_reason text,
  waived_by uuid, waived_at timestamptz, waived_reason text,
  check (state <> 'rejected' or rejected_reason is not null),
  check (state <> 'waived' or (waived_by is not null and length(trim(waived_reason)) > 0)),
  foreign key (task_id, client_group_id, firm_id) references tasks (id, client_group_id, firm_id) on update cascade
);
create index on checklist_items (task_id);
create index on checklist_items (client_group_id) where state in ('asked','rejected','not_asked');
alter table documents add foreign key (checklist_item_id) references checklist_items;

create table upload_links (
  id uuid primary key,
  firm_id uuid not null, client_group_id uuid not null, task_id uuid references tasks,
  created_by uuid, created_at timestamptz not null default now(),
  expires_at timestamptz not null, revoked_at timestamptz,
  last_opened_at timestamptz, open_count int not null default 0,
  foreign key (client_group_id, firm_id) references client_groups (id, firm_id)
);
create index on upload_links (client_group_id);

create table uploads (                        -- resumable, chunked; becomes a document when complete
  id uuid primary key,
  firm_id uuid not null, client_group_id uuid not null,
  entity_id uuid, task_id uuid, checklist_item_id uuid, supersedes_id uuid,
  link_id uuid references upload_links, user_id uuid,
  source text not null, filename text not null,
  size bigint not null check (size > 0), received bigint not null default 0,
  parts int not null default 0,
  created_at timestamptz not null default now(),
  document_id uuid references documents
);

create table work_versions (
  id uuid primary key,
  firm_id uuid not null, client_group_id uuid not null, task_id uuid not null,
  version int not null, figures jsonb not null default '{}', note text,
  document_ids uuid[] not null default '{}',
  checklist jsonb not null default '[]',
  submitted_by uuid not null, submitted_at timestamptz not null default now(),
  unique (task_id, version),
  foreign key (task_id, client_group_id, firm_id) references tasks (id, client_group_id, firm_id) on update cascade
);

create table review_events (
  id uuid primary key,
  firm_id uuid not null, client_group_id uuid not null, task_id uuid not null,
  version int not null, stage text not null check (stage in ('review','sign')),
  reviewer_id uuid not null,
  action text not null check (action in ('approved','returned','review_skipped')),
  comments text,
  shown jsonb not null default '{}',          -- what the review screen displayed when the decision was made
  created_at timestamptz not null default now(),
  check (action = 'approved' or length(trim(comments)) > 0),
  foreign key (task_id, version) references work_versions (task_id, version)
);
create index on review_events (task_id);

create table filing_records (
  id uuid primary key,
  firm_id uuid not null, client_group_id uuid not null,
  task_id uuid not null, obligation_id uuid references obligations,
  portal text,
  ack_type text, ack_value text,
  filed_on date not null, recorded_by uuid not null,
  basis text not null check (basis in ('portal','evidence','staff')), -- how we know
  staff_note text,
  evidence_document_id uuid references documents,
  verification_status text not null default 'not_required' check (verification_status in ('not_required','pending','verified')),
  verification_method text, verified_on date, verified_by uuid,
  superseded_at timestamptz,
  created_at timestamptz not null default now(),
  check (basis = 'staff' or ack_value is not null),
  check (basis <> 'staff' or length(trim(staff_note)) > 0),
  check (verification_status <> 'verified' or (verified_on is not null and verification_method is not null)),
  foreign key (task_id, client_group_id, firm_id) references tasks (id, client_group_id, firm_id) on update cascade
);
create unique index filing_records_one on filing_records (task_id) where superseded_at is null;

create table dsc_tokens (
  id uuid primary key,
  firm_id uuid not null references firms,
  client_group_id uuid,                       -- null when the holder is a member of the firm
  holder_name text not null, holder_user_id uuid,
  class text not null default 'Class 3', serial text, provider text,
  expires_on date not null,
  custodian_id uuid, location text,
  portals text[] not null default '{}',
  status text not null default 'active' check (status in ('active','returned','lost','expired','revoked')),
  created_at timestamptz not null default now(),
  foreign key (client_group_id, firm_id) references client_groups (id, firm_id),
  foreign key (custodian_id, firm_id) references users (id, firm_id)
);
create table dsc_log (
  id uuid primary key,
  firm_id uuid not null, client_group_id uuid, token_id uuid not null references dsc_tokens,
  action text not null check (action in ('received','handed_over','used','returned','lost','revoked')),
  user_id uuid not null, to_user_id uuid, task_id uuid references tasks,
  note text, at timestamptz not null default now()
);
create index on dsc_log (token_id);

create table udins (
  id uuid primary key,
  firm_id uuid not null, client_group_id uuid not null, task_id uuid not null,
  udin text not null check (udin ~ '^[0-9]{8}[A-Z0-9]{10}$'),
  document_type text not null, document_id uuid references documents,
  signed_on date not null, generated_on date not null,
  signer_id uuid not null, dsc_id uuid references dsc_tokens,
  revoked_at timestamptz, created_at timestamptz not null default now(),
  check (generated_on >= signed_on),
  unique (firm_id, udin),
  foreign key (task_id, client_group_id, firm_id) references tasks (id, client_group_id, firm_id) on update cascade,
  foreign key (signer_id, firm_id) references users (id, firm_id)
);

create table client_actions (                 -- the steps only the client's phone or token can do. Never stores a code.
  id uuid primary key,
  firm_id uuid not null, client_group_id uuid not null, task_id uuid not null,
  kind text not null check (kind in ('gst_evc','aadhaar_otp','dsc_sign','approval','other')),
  contact_id uuid references contacts,
  status text not null default 'requested' check (status in ('requested','done','failed')),
  requested_by uuid not null, requested_at timestamptz not null default now(),
  escalate_at timestamptz not null,
  completed_by uuid, completed_at timestamptz, note text,
  foreign key (task_id, client_group_id, firm_id) references tasks (id, client_group_id, firm_id) on update cascade
);
create index on client_actions (task_id);

create table messages (
  id uuid primary key,
  firm_id uuid not null, client_group_id uuid not null,
  contact_id uuid references contacts, task_id uuid references tasks,
  channel text not null check (channel in ('email','whatsapp','phone')),
  direction text not null check (direction in ('in','out')),
  kind text not null default 'manual' check (kind in ('chase','filed','fee','notice','manual')),
  from_address text, to_address text, subject text, body text not null,
  status text not null check (status in ('to_send','sending','sent','sent_by_hand','failed','received','dismissed')),
  error text, provider_message_id text,
  document_ids uuid[] not null default '{}',
  created_by uuid, created_at timestamptz not null default now(),
  sent_at timestamptz, sent_by uuid, read_at timestamptz,
  tsv tsvector generated always as (to_tsvector('simple', coalesce(subject,'') || ' ' || body)) stored,
  foreign key (client_group_id, firm_id) references client_groups (id, firm_id)
);
create index on messages (client_group_id, created_at desc);
create index on messages (firm_id, status) where status = 'to_send';
create index on messages using gin (tsv);
create unique index messages_provider_uq on messages (firm_id, provider_message_id) where provider_message_id is not null;

create table invoices (
  id uuid primary key,
  firm_id uuid not null, client_group_id uuid not null, entity_id uuid not null,
  number text, fy text not null,
  issued_on date not null, due_on date not null,
  lines jsonb not null, place_of_supply text not null, recipient_gstin text,
  taxable_paise bigint not null, cgst_paise bigint not null, sgst_paise bigint not null, igst_paise bigint not null,
  total_paise bigint not null,
  status text not null default 'draft' check (status in ('draft','sent','cancelled')),
  cancelled_reason text, created_by uuid, created_at timestamptz not null default now(),
  check (total_paise = taxable_paise + cgst_paise + sgst_paise + igst_paise),
  check (status = 'draft' or number is not null),
  unique (firm_id, number),
  unique (id, client_group_id),
  foreign key (entity_id, client_group_id, firm_id) references entities (id, client_group_id, firm_id) on update cascade
);
create table invoice_counters (firm_id uuid not null references firms, fy text not null, last int not null, primary key (firm_id, fy));
create table receipts (
  id uuid primary key,
  firm_id uuid not null, client_group_id uuid not null, invoice_id uuid not null,
  received_on date not null, amount_paise bigint not null check (amount_paise >= 0),
  tds_paise bigint not null default 0 check (tds_paise >= 0),
  mode text not null, reference text, recorded_by uuid not null, created_at timestamptz not null default now(),
  check (amount_paise + tds_paise > 0),
  foreign key (invoice_id, client_group_id) references invoices (id, client_group_id) on update cascade
);

create table intakes (                        -- the pipeline is a by-product of this form
  id uuid primary key,
  firm_id uuid not null references firms,
  name text not null,
  stage text not null default 'enquiry' check (stage in ('enquiry','proposal_sent','won','lost')),
  source text not null, referred_by_group_id uuid, referrer_name text,
  partner_id uuid not null, manager_id uuid, preparer_id uuid,
  details jsonb not null,                     -- entities, contacts, scope, documents promised
  quoted_fee_paise bigint, fee_basis text,
  lost_reason text, client_group_id uuid,
  created_by uuid not null, created_at timestamptz not null default now(), stage_changed_at timestamptz not null default now(),
  check (stage <> 'lost' or lost_reason is not null),
  foreign key (partner_id, firm_id) references users (id, firm_id)
);

create table privacy_notices (
  id uuid primary key, firm_id uuid not null references firms, version int not null, body text not null,
  published_by uuid not null, published_at timestamptz not null default now(), unique (firm_id, version)
);
create table privacy_acceptances (
  id uuid primary key, firm_id uuid not null, client_group_id uuid not null, notice_id uuid not null references privacy_notices,
  accepted_by_name text not null, accepted_at timestamptz not null default now(), channel text not null,
  withdrawn_at timestamptz, recorded_by uuid,
  foreign key (client_group_id, firm_id) references client_groups (id, firm_id)
);

create table imports (
  id uuid primary key, firm_id uuid not null references firms, filename text not null,
  document_id uuid references documents, mapping jsonb, result jsonb,
  created_by uuid not null, created_at timestamptz not null default now()
);

create table deletion_log (
  id uuid primary key, firm_id uuid not null, client_group_id uuid, document_id uuid, sha256 text, filename_hash text,
  reason text not null, retention_until date, deleted_at timestamptz not null default now()
);

create table job_runs (
  firm_id uuid not null references firms, job text not null, day date not null,
  finished_at timestamptz, result jsonb, primary key (firm_id, job, day)
);

create table audit_log (
  id bigint generated always as identity primary key,
  firm_id uuid not null, actor_user_id uuid, actor_label text,
  action text not null, object_type text not null, object_id uuid, client_group_id uuid,
  before_hash text, after_hash text, changed text[], detail jsonb,
  ip text, user_agent text, created_at timestamptz not null default clock_timestamp()
);
create index on audit_log (firm_id, created_at desc);
create index on audit_log (client_group_id, created_at desc);
create table audit_chain (
  firm_id uuid not null, seq bigint not null, entry_id bigint not null references audit_log,
  prev_hash text not null, hash text not null, primary key (firm_id, seq)
);
