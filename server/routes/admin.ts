import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { Zip, ZipPassThrough } from 'fflate';
import { PassThrough } from 'node:stream';
import { z } from 'zod';
import { issueSetupLink } from '../auth.ts';
import { config } from '../config.ts';
import { STATE_NAMES } from '../domain/identifiers.ts';
import { fail, found } from '../errors.ts';
import { address, blank, dayString, needFresh, PERMISSIONS, PERMS, route, text, uuid, type Perm, type Role } from '../http.ts';
import * as storage from '../storage.ts';
import { tx, type Tx } from '../db.ts';
import { saveCheck } from '../jobs.ts';
import { admins, tell } from '../tell.ts';
import { csv } from './billing.ts';
import { imageType, logo } from '../logo.ts';
import { DOCUMENTS_A_DAY } from './documents.ts';

const ADMIN: Role[] = ['principal'];
const userInput = z.object({
  name: text(120), email: z.email(), phone: blank(text(20)), roles: z.array(z.enum(['principal', 'partner', 'manager', 'article', 'admin'])).min(1),
  icai_membership_no: blank(z.string().regex(/^\d{6}$/, 'A membership number is 6 digits')), designation: blank(text(80)), date_of_joining: blank(dayString),
  overrides: z.partialRecord(z.enum(PERMS as [Perm, ...Perm[]]), z.boolean()).default({}),
  any_network: z.boolean().default(false),
  weekly_capacity_minutes: z.number().int().min(0).max(6000).default(2400), hourly_rate_paise: z.number().int().min(0).default(0),
});
const OPEN = `status not in ('filed','verified','closed','cancelled')`;

/**
 * An email address signs in to one firm only. If it is taken elsewhere, the answer does not say so, the attempt is
 * written in the log, and after ten in a day there are no more: this must not become a way to look people up.
 */
async function emailFree(t: Tx, reply: FastifyReply, email: string | undefined, save: () => Promise<unknown>) {
  const tried = `select count(*)::int n from audit_log where action='email_refused' and created_at > now() - interval '1 day'`;
  if (email && (await t.one(tried))!.n >= 10) fail(429, 'Too many email addresses were refused today. Try again tomorrow.');
  await t.q('savepoint email');
  try { await save(); return undefined; } catch (e: any) {
    if (e.code !== '23505') throw e;
    await t.q('rollback to savepoint email');
    await t.event('email_refused', 'users', null, null, { email });
    // Sent after the note above is saved.
    return () => reply.code(409).send({ error: 'This email address cannot be used. Check the spelling, or use another one.' });
  }
}

async function notLockedOut(t: Tx, userId: string, req: FastifyRequest): Promise<void> {
  if (!(await t.one('select network_ok($1,$2) ok', [userId, address(req)]))!.ok) fail(409, `This would lock you out: you are signed in from ${address(req) ?? 'an unknown address'}, which would no longer be allowed.`);
}

export function adminRoutes(app: FastifyInstance): void {
  route(app, 'GET', '/api/users', { roles: ADMIN }, ({ t }) =>
    t.q(`select id, name, email, phone, roles, overrides, any_network, icai_membership_no, designation, date_of_joining, status, left_on, weekly_capacity_minutes, hourly_rate_paise, mfa_enrolled, last_login_at, password_hash is not null as has_password,
           array(select p from unnest($1::text[]) p, firms f where role_allows(u.roles, p, f.restrict_partners, f.front_desk_sees_all)) role_perms,
           array(select p from unnest($1::text[]) p where user_can(u.id, p)) perms,
           (select count(*)::int from sessions s where s.user_id = u.id and s.revoked_at is null and s.expires_at > now()) sessions from users u order by status, name`, [PERMS]));
  route(app, 'GET', '/api/permissions', { roles: ADMIN }, async () => PERMISSIONS);
  route(app, 'POST', '/api/users', { roles: ADMIN, fresh: true, body: userInput }, async ({ t, body, reply }) => {
    const id = randomUUID();
    return (await emailFree(t, reply, body.email, () => t.insert('users', { id, ...body }))) ?? { id, setup_link: await issueSetupLink(t, id) };
  });
  route(app, 'PATCH', '/api/users/:id', { roles: ADMIN, fresh: true, body: userInput.partial() }, async ({ t, params, body, user, reply, req }) => {
    if (params.id === user.id && body.roles && !body.roles.includes('principal')) fail(409, 'You cannot remove your own administrator role');
    if (params.id === user.id) delete body.overrides;
    let n = 0;
    const taken = await emailFree(t, reply, body.email, async () => { n = await t.update('users', params.id!, body); });
    if (!taken && !n) fail(404, 'User not found');
    await notLockedOut(t, user.id, req);
    return taken;
  });
  route(app, 'POST', '/api/users/:id/reset', { roles: ADMIN, fresh: true, body: z.object({ authenticator: z.boolean().default(false) }) }, async ({ t, params, body }) => {
    const u = found(await t.one(`select id from users where id=$1 and status='active'`, [params.id]), 'User not found');
    // Without the authenticator the password alone would be enough to set up a new one, so it goes too: only the link gets back in.
    if (body.authenticator) await t.q('update users set mfa_enrolled=false, totp_secret_enc=null, password_hash=null where id=$1', [u.id]);
    if (body.authenticator) await t.q('delete from recovery_codes where user_id=$1', [u.id]);
    await t.q('update sessions set revoked_at=now() where user_id=$1 and revoked_at is null', [u.id]);
    return { setup_link: await issueSetupLink(t, u.id) };
  });
  // Leaving ends access the same moment and moves the open work, so nothing is left without an owner.
  route(app, 'POST', '/api/users/:id/leave', { roles: ADMIN, fresh: true, body: z.object({ hand_to: uuid }) }, async ({ t, params, body, user }) => {
    const id = params.id!;
    if (id === user.id) fail(409, 'You cannot remove yourself');
    if (id === body.hand_to) fail(422, 'Choose someone else to take over');
    const u = found(await t.one(`select * from users where id=$1 and status='active' for update`, [id]), 'User not found');
    const to = found(await t.one(`select * from users where id=$1 and status='active'`, [body.hand_to]), 'Choose an active member of staff to take over');
    if (!to.roles.some((r: string) => r === 'partner' || r === 'principal') && (await t.one('select 1 from client_groups where primary_partner_id=$1', [id]))) fail(422, "These clients have to go to another CA or an admin");
    const moved = await t.run(`update tasks set assigned_to=$2, reviewer_id=nullif(reviewer_id,$2) where assigned_to=$1 and ${OPEN}`, [id, to.id]);
    await t.q(`update tasks set reviewer_id=case when assigned_to=$2 then null else $2 end where reviewer_id=$1 and ${OPEN}`, [id, to.id]);
    await t.q(`update tasks set signer_id=$2 where signer_id=$1 and ${OPEN}`, [id, to.id]);
    for (const c of ['primary_partner_id', 'primary_manager_id', 'default_preparer_id']) await t.q(`update client_groups set ${c}=$2 where ${c}=$1`, [id, to.id]);
    await t.q('update access_grants set revoked_at=now() where user_id=$1 and revoked_at is null', [id]);
    const tokens = await t.q(`select id, client_group_id from dsc_tokens where custodian_id=$1 and status='active'`, [id]);
    for (const d of tokens) {
      await t.q('update dsc_tokens set custodian_id=$2 where id=$1', [d.id, to.id]);
      await t.insert('dsc_log', { id: randomUUID(), client_group_id: d.client_group_id, token_id: d.id, action: 'handed_over', user_id: user.id, to_user_id: to.id, note: `${u.name} left the firm. Check the token was physically handed over.` });
    }
    await t.q('update sessions set revoked_at=now() where user_id=$1 and revoked_at is null', [id]);
    await t.q('delete from recovery_codes where user_id=$1', [id]);
    await t.q(`update users set status='left', left_on=app_today(), password_hash=null, totp_secret_enc=null, mfa_enrolled=false where id=$1`, [id]);
    return { tasks_moved: moved, tokens_moved: tokens.length };
  });

  route(app, 'GET', '/api/firm', { roles: ADMIN }, async ({ t }) => {
    const { data_key_wrapped: _k, ...firm } = (await t.one('select * from firms'))!;
    return { firm, logo: await logo(t), region: config.hostingRegion, notices: await t.q('select n.*, u.name published_by_name from privacy_notices n join users u on u.id = n.published_by order by version desc'),
      jobs: await t.q('select job, day, finished_at, result from job_runs order by day desc, job limit 30') };
  });
  route(app, 'PATCH', '/api/firm', {
    roles: ADMIN,
    body: z.object({
      legal_name: text(200), frn: blank(text(20)), pan: blank(text(10)), tan: blank(text(10)), gstin: blank(text(15)), address: blank(text(500)), state: z.enum(STATE_NAMES as [string, ...string[]]),
      lead_days: z.number().int().min(0).max(60), weekend_days: z.array(z.number().int().min(0).max(6)).max(3), restrict_partners: z.boolean(), front_desk_sees_all: z.boolean(), mfa_required: z.boolean(),
      settings: z.strictObject({
        templates: z.record(z.enum(['chase', 'approval', 'filed', 'invoice', 'fee', 'notice']), text(3000)).optional(),
        chase: z.object({ enabled: z.boolean(), every_days: z.number().int().min(1).max(60), max_reminders: z.number().int().min(1).max(30) }).optional(),
        retention: z.object({ audit_years: z.number().int().min(7).max(30), gst_months: z.number().int().min(72).max(360), income_tax_years: z.number().int().min(6).max(30), confirmed_by: z.string().max(120).optional() }).optional(),
        contact_phone: z.string().max(30).optional(), bank_details: z.string().max(500).optional(),
        upi_id: z.string().trim().regex(/^([\w.-]{2,}@[a-zA-Z]{2,})?$/, 'A UPI ID looks like name@bank').optional(), sac: z.string().trim().regex(/^(\d{4}|\d{6})?$/, 'A SAC has 4 or 6 digits').optional(), setup_done: z.boolean().optional(),
      }),
    }).partial(),
  }, async ({ t, body, req }) => {
    // Who sees what, and what clients are told about where to pay, are what someone in a stolen session would go for.
    const now = (await t.one('select mfa_required, restrict_partners, front_desk_sees_all, settings from firms'))!;
    const s = body.settings;
    if ((['mfa_required', 'restrict_partners', 'front_desk_sees_all'] as const).some((k) => body[k] !== undefined && body[k] !== now[k])
      || (s?.bank_details !== undefined && s.bank_details !== (now.settings.bank_details ?? '')) || (s?.upi_id !== undefined && s.upi_id !== (now.settings.upi_id ?? '')) || s?.templates) needFresh(req);
    if (body.mfa_required === false && config.production) fail(409, 'Two-step sign-in cannot be turned off');
    const { settings, ...rest } = body;
    await t.update('firms', t.ctx.firmId, rest);
    if (settings) await t.q('update firms set settings = settings || $2::jsonb where id=$1', [t.ctx.firmId, JSON.stringify(settings)]);
  });

  route(app, 'POST', '/api/firm/logo', { roles: ADMIN, body: z.object({ image: z.string().max(280_000).nullable() }) }, async ({ t, body }) => {
    await t.event(body.image ? 'logo_changed' : 'logo_removed', 'firms', t.ctx.firmId, null);
    if (!body.image) return void (await t.q('delete from firm_logos where firm_id=$1', [t.ctx.firmId]));
    const image = Buffer.from(body.image, 'base64');
    const mime = imageType(image) ?? fail(415, 'Use a PNG or JPEG picture');
    if (image.length > 200_000) fail(413, 'That picture is too large');
    await t.q('insert into firm_logos (firm_id, mime, image) values ($1,$2,$3) on conflict (firm_id) do update set mime=excluded.mime, image=excluded.image, updated_at=now()', [t.ctx.firmId, mime, image]);
  });

  // ---- how safe the firm is, on one page
  route(app, 'GET', '/api/security', { roles: ADMIN }, async ({ t, req }) => {
    const firm = (await t.one(`select networks::text[] networks, settings ->> 'documents_a_day' documents from firms`))!;
    const people = await t.q(`select u.id, u.name, u.any_network, u.mfa_enrolled, u.password_hash is not null has_password, u.last_login_at, coalesce(u.locked_until > now(), false) locked,
        (select count(*)::int from recovery_codes c where c.user_id = u.id and c.used_at is null) recovery_left,
        (select count(*)::int from sessions s where s.user_id = u.id and s.mfa_ok and s.revoked_at is null and s.expires_at > now()) sessions,
        (select count(*)::int from audit_log l where l.actor_user_id = u.id and l.action='login_failed' and l.created_at > now() - interval '7 days') failed,
        coalesce((select n from document_opens d where d.user_id = u.id and d.day = app_today()), 0) opened
      from users u where u.status='active' order by u.name`);
    const events = await t.q(`select l.id, l.created_at, l.action, l.detail, l.ip, u.name actor, x.name about from audit_log l left join users u on u.id = l.actor_user_id left join users x on x.id = l.object_id and l.object_type='users'
        where l.action = any($1) order by l.id desc limit 50`, [['password_set', 'password_reset_asked', 'authenticator_changed', 'recovery_code_used', 'recovery_codes_made', 'export', 'virus', 'email_refused']]);
    return { networks: firm.networks, documents_a_day: Number(firm.documents ?? DOCUMENTS_A_DAY), you: address(req), scanning: !!config.clamav, people, events };
  });
  route(app, 'PATCH', '/api/security', {
    roles: ADMIN, fresh: true,
    body: z.object({ networks: z.array(z.string().trim().max(50).refine((x) => { const [a, bits, more] = x.split('/'); const v = isIP(a!); return !!v && !more && (bits === undefined || (/^\d{1,3}$/.test(bits) && Number(bits) <= (v === 4 ? 32 : 128))); }, 'Write an address like 203.0.113.5, or a range like 203.0.113.0/24')).max(50), documents_a_day: z.number().int().min(20).max(100_000) }).partial(),
  }, async ({ t, body, user, req }) => {
    if (body.networks) await t.q('update firms set networks = array(select network(x::inet)::cidr from unnest($2::text[]) x) where id=$1', [t.ctx.firmId, body.networks]);
    if (body.documents_a_day) await t.q('update firms set settings = settings || $2::jsonb where id=$1', [t.ctx.firmId, JSON.stringify({ documents_a_day: body.documents_a_day })]);
    await notLockedOut(t, user.id, req);
    await tell(t, await admins(t), 'security', { detail: { what: 'settings', says: `${user.name} changed the security settings of the firm.` } });
  });
  // One person's devices, for when a laptop is lost and its owner cannot do it themselves.
  route(app, 'POST', '/api/users/:id/sign-out', { roles: ADMIN }, async ({ t, params }) => ({ ended: await t.run('update sessions set revoked_at=now() where user_id=$1 and revoked_at is null and expires_at > now()', [params.id]) }));

  route(app, 'POST', '/api/privacy-notices', { roles: ADMIN, body: z.object({ body: text(20000) }) }, async ({ t, body, user }) => {
    const v = (await t.one('select coalesce(max(version),0)+1 v from privacy_notices'))!.v;
    await t.insert('privacy_notices', { id: randomUUID(), version: v, body: body.body, published_by: user.id });
    return { version: v };
  });

  // ---- audit log
  const auditQuery = z.object({ user: uuid.optional(), group: uuid.optional(), action: z.string().max(40).optional(), from: dayString.optional(), to: dayString.optional(), before: z.coerce.number().int().optional() });
  const auditSql = `select l.id, l.created_at, coalesce(u.name, l.actor_label, 'system') actor, l.action, l.object_type, l.object_id, g.name group_name, l.changed, l.detail, l.ip, c.seq, c.hash, l.before_hash, l.after_hash
      from audit_log l left join users u on u.id = l.actor_user_id left join client_groups g on g.id = l.client_group_id left join audit_chain c on c.entry_id = l.id
     where ($1::uuid is null or l.actor_user_id=$1) and ($2::uuid is null or l.client_group_id=$2) and ($3::text is null or l.action=$3)
       and ($4::date is null or l.created_at >= ($4::date)::timestamp at time zone 'Asia/Kolkata') and ($5::date is null or l.created_at < ($5::date + 1)::timestamp at time zone 'Asia/Kolkata') and ($6::bigint is null or l.id < $6)
     order by l.id desc`;
  const auditArgs = (q: z.output<typeof auditQuery>) => [q.user ?? null, q.group ?? null, q.action ?? null, q.from ?? null, q.to ?? null, q.before ?? null];
  route(app, 'GET', '/api/audit', { roles: ADMIN, query: auditQuery }, ({ t, query }) => t.q(`${auditSql} limit 200`, auditArgs(query)));
  // Opening the page checks the newest entries; the nightly job, and the button, check every one.
  route(app, 'GET', '/api/audit/verify', { roles: ADMIN, query: z.object({ full: z.enum(['1']).optional() }) }, async ({ t, query }) => {
    if (query.full) await saveCheck(t, await t.one('select * from audit_verify()'));
    return { ...(await t.one('select * from audit_verify(20000)')), last_full: (await t.one('select entries, broken_at, checked_at from audit_checks')) ?? null };
  });

  // ---- long work under way
  route(app, 'GET', '/api/jobs', {}, ({ t }) => t.q(`select b.id, b.kind, b.label, b.state, b.total, b.done, b.result, b.error, b.created_at, b.finished_at, u.name by from bulk_jobs b left join users u on u.id = b.created_by
      where b.state in ('queued','running') or b.finished_at > now() - interval '1 day' order by b.created_at desc limit 20`));
  route(app, 'GET', '/api/audit.csv', { roles: ADMIN, fresh: true, query: auditQuery }, async ({ t, query, reply }) => {
    const rows = await t.q(`${auditSql} limit 200000`, auditArgs(query));
    await t.event('export', 'audit_log', null, query.group ?? null, { rows: rows.length });
    return () => reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="audit-log.csv"').send(csv([
      ['Seq', 'Time (UTC)', 'Who', 'Action', 'Object', 'Object id', 'Client', 'Changed fields', 'Detail', 'IP', 'Hash before', 'Hash after', 'Chain hash'],
      ...rows.map((r) => [r.seq, r.created_at.toISOString(), r.actor, r.action, r.object_type, r.object_id, r.group_name, r.changed?.join(' '), r.detail && JSON.stringify(r.detail), r.ip, r.before_hash, r.after_hash, r.hash])]));
  });

  // ---- everything held about one client, in a form another system can read
  route(app, 'GET', '/api/clients/:id/export', { can: 'export', fresh: true }, async ({ t, params, reply, user }) => {
    const id = params.id!;
    const g = found(await t.one('select * from client_groups where id=$1', [id]), 'Client not found');
    const data: Record<string, unknown> = { exported_at: new Date().toISOString(), client: g };
    for (const table of ['entities', 'registrations', 'contacts', 'engagements', 'engagement_letters', 'fee_arrangements', 'portal_connections', 'obligations', 'due_date_changes', 'tasks', 'checklist_items', 'work_versions', 'review_events', 'filing_records', 'udins', 'client_actions', 'messages', 'invoices', 'billed_fees', 'receipts', 'time_entries', 'privacy_acceptances', 'task_comments', 'client_approvals', 'credit_checks', 'credit_lines'])
      data[table] = (await t.q(`select to_jsonb(x) - 'tsv' - 'firm_id' r from ${table} x where client_group_id=$1`, [id])).map((r) => r.r);
    const docs = await t.q('select id, filename, mime, size, sha256, version, received_at, entity_id, task_id, retention_until, purged_at, storage_key from documents where client_group_id=$1 order by received_at', [id]);
    data.documents = docs.map(({ storage_key: _s, ...d }) => ({ ...d, file: d.purged_at ? null : `documents/${d.id}-${d.filename}` }));
    await t.event('export', 'client_groups', id, id, { documents: docs.length });
    await tell(t, await admins(t), 'security', { detail: { what: 'export', says: `${user.name} downloaded everything held about ${g.name}.` } });
    const key = await storage.firmKey(t);

    // Files are read and written one at a time so a large client does not have to fit in memory.
    const out = new PassThrough({ highWaterMark: 1 << 20 });
    const zip = new Zip((err, chunk, final) => { if (err) out.destroy(err); else { out.write(chunk); if (final) out.end(); } });
    const add = (name: string, bytes: Uint8Array) => { const f = new ZipPassThrough(name); zip.add(f); f.push(bytes, true); };
    void (async () => {
      add('client.json', Buffer.from(JSON.stringify(data, null, 2)));
      for (const d of docs) {
        if (d.purged_at) continue;
        add(`documents/${d.id}-${d.filename}`, await storage.get(key, d.storage_key));
        if (out.writableNeedDrain) await new Promise((r) => out.once('drain', r));
      }
      zip.end();
    })().catch((e) => out.destroy(e));
    return () => reply.header('content-type', 'application/zip').header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`${g.name}.zip`)}`).send(out);
  });

  app.get('/api/health', async (_r, reply) => {
    try {
      await tx({ firmId: '00000000-0000-0000-0000-000000000000' }, (t) => t.one('select 1'));
      return { ok: true };
    } catch {
      return reply.code(503).send({ ok: false });
    }
  });
}
