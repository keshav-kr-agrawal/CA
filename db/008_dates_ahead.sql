-- The first screen counts what falls due on each of the next forty days, by type of work. This lets it do so without reading the work itself.
create index work_ahead on work (firm_id, statutory_due, title) include (client_group_id, assigned_to, reviewer_id, signer_id) where is_open;
