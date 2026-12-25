-- A professional tax registration files monthly, every quarter (Karnataka) or once a year (Maharashtra), depending on the employer's size.
alter table registrations drop constraint registrations_scheme_check;
update registrations set scheme = 'regular' where type = 'PT' and scheme is null;
alter table registrations add constraint registrations_scheme_check check (case type
  when 'GSTIN' then scheme in ('regular','qrmp','composition') when 'PT' then scheme in ('regular','quarterly','yearly') else scheme is null end);

-- When a starting rule is corrected later, the firm that already confirmed or changed it is asked once. This remembers "keep ours".
alter table firms add column kept_rules jsonb not null default '{}';
