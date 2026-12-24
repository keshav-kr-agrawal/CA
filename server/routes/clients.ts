import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { fail, found } from '../errors.ts';
import { addContact, addEntity, addRegistration, checkEntity, consentOf, contactInput, entityFields, entityInput, groupInput, refuseDuplicatePan, registrationInput, SERVICES } from '../domain/clients.ts';
import { INVOICE_BALANCES } from '../domain/tiles.ts';
import { syncObligations } from '../engine/sync.ts';
import { computeDues } from '../engine/rules.ts';
import { loadEngineInputs } from '../engine/sync.ts';
import { blank, dayString, FIRM_VIEW, has, MONEY, OFFICE, route, text, uuid } from '../http.ts';

export function clientRoutes(app: FastifyInstance): void {
  route(app, 'GET', '/api/clients', { query: z.object({ q: z.string().max(100).optional(), status: z.enum(['active', 'dormant', 'exited']).default('active') }) }, ({ t, query }) => {
    const like = query.q ? `%${query.q.trim().replace(/[%_\\]/g, '\\$&')}%` : null;
    // PAN and GSTIN are searchable but only the last characters come back in a list.
    return t.q(
      `select g.id, g.name, g.status, p.name partner, m.name manager,
              (select json_agg(json_build_object('id', e.id, 'name', e.legal_name, 'type', e.entity_type, 'pan_tail', right(e.pan, 4),
                 'gstins', (select count(*) from registrations r where r.entity_id = e.id and r.type = 'GSTIN' and r.cancelled_on is null)) order by e.legal_name)
                 from entities e where e.client_group_id = g.id and e.status = 'active') entities,
              coalesce(w.open, 0) open_items, coalesce(w.risk, 0) at_risk, coalesce(w.held, 0) held, w.next_due
         from client_groups g join users p on p.id = g.primary_partner_id join users m on m.id = g.primary_manager_id
         left join (select client_group_id, count(*)::int open, count(*) filter (where at_risk)::int risk, count(*) filter (where task_id is null)::int held, min(statutory_due) next_due
                      from work_items where is_open group by 1) w on w.client_group_id = g.id
        where g.status = $2 and ($1::text is null or g.name ilike $1
           or exists (select 1 from entities e where e.client_group_id = g.id and (e.legal_name ilike $1 or e.pan ilike $1 or e.tan ilike $1 or e.cin ilike $1))
           or exists (select 1 from registrations r where r.client_group_id = g.id and (r.identifier ilike $1 or r.trade_name ilike $1)))
        order by g.name limit 1000`, [like, query.status]);
  });

  route(app, 'GET', '/api/clients/:id', {}, async ({ t, params, user }) => {
    const id = params.id!;
    const group = found(await t.one(
      `select g.*, p.name partner, m.name manager, d.name preparer, r.name referred_by from client_groups g join users p on p.id = g.primary_partner_id
         join users m on m.id = g.primary_manager_id left join users d on d.id = g.default_preparer_id left join client_groups r on r.id = g.referred_by_group_id where g.id=$1`, [id]), 'Client not found');
    await t.event('read', 'client_groups', id, id);
    const money = has(user, ...MONEY);
    const office = has(user, ...OFFICE);
    return {
      group,
      entities: await t.q('select * from entities where client_group_id=$1 order by status, legal_name', [id]),
      registrations: await t.q('select * from registrations where client_group_id=$1 order by type, identifier', [id]),
      contacts: await t.q('select * from contacts where client_group_id=$1 order by name', [id]),
      engagements: await t.q('select g.*, l.status letter_status from engagements g left join engagement_letters l on l.id = g.letter_id where g.client_group_id=$1 order by g.status, g.type', [id]),
      letters: await t.q('select id, status, sent_on, signed_on, signed_by_name, document_id, created_at from engagement_letters where client_group_id=$1 order by created_at desc', [id]),
      authorisations: await t.q('select a.*, u.name recorded_by_name from portal_connections a join users u on u.id = a.recorded_by where a.client_group_id=$1 and withdrawn_at is null order by portal', [id]),
      overrides: await t.q('select o.*, u.name created_by_name from rule_overrides o join users u on u.id = o.created_by where client_group_id=$1', [id]),
      privacy: await t.q('select a.*, n.version from privacy_acceptances a join privacy_notices n on n.id = a.notice_id where client_group_id=$1 order by accepted_at desc', [id]),
      dsc: await t.q('select id, holder_name, expires_on, status from dsc_tokens where client_group_id=$1', [id]),
      access: office ? await t.q('select a.*, u.name, b.name granted_by_name from access_grants a join users u on u.id = a.user_id join users b on b.id = a.granted_by where client_group_id=$1 and revoked_at is null', [id]) : [],
      fees: money ? await t.q('select * from fee_arrangements where client_group_id=$1 order by starts_on desc', [id]) : null,
      invoices: money ? await t.q(`select id, number, issued_on, total_paise, balance_paise, status, days_over from (${INVOICE_BALANCES}) b where client_group_id=$1 order by issued_on desc limit 50`, [id]) : null,
      messages: await t.q('select m.*, u.name sent_by_name from messages m left join users u on u.id = m.sent_by where client_group_id=$1 order by created_at desc limit 100', [id]),
      documents: await t.q(`select d.id, d.filename, d.mime, d.size, d.version, d.received_at, d.source, d.entity_id, d.task_id, d.retention_until, d.retention_basis, d.purged_at, k.title task
                              from documents d left join tasks k on k.id = d.task_id where d.client_group_id=$1 order by d.received_at desc limit 200`, [id]),
    };
  });

  route(app, 'PATCH', '/api/clients/:id', {
    roles: OFFICE,
    body: groupInput.partial().extend({ status: z.enum(['active', 'dormant']).optional(), data_posture: z.enum(['fiduciary', 'processor', 'both']).optional() }),
  }, async ({ t, params, body, user }) => {
    const g = found(await t.one('select * from client_groups where id=$1 for update', [params.id]), 'Client not found');
    if (g.status === 'exited') fail(409, 'This client has left the firm');
    if (body.primary_partner_id && body.primary_partner_id !== g.primary_partner_id && !has(user, 'principal') && user.id !== g.primary_partner_id)
      fail(403, 'Only the current partner or the firm administrator can hand a client to another partner');
    await t.asSystem(async () => {
      await t.update('client_groups', g.id, body);
      // Handing the client over moves its open work too, so the old team loses access the same day.
      for (const [col, role] of [['primary_manager_id', 'manager'], ['primary_partner_id', 'partner'], ['default_preparer_id', 'preparer']] as const) {
        const next = body[col];
        const prev = g[col];
        if (!next || !prev || next === prev) continue;
        for (const c of ['assigned_to', 'reviewer_id', 'signer_id'])
          await t.q(`update tasks set ${c}=$3 where client_group_id=$1 and ${c}=$2 and status not in ('filed','verified','closed','cancelled')`, [g.id, prev, next]);
        await t.q(`update tasks set reviewer_id=null where client_group_id=$1 and reviewer_id=assigned_to and status not in ('filed','verified','closed','cancelled')`, [g.id]);
        await t.event('handover', 'client_groups', g.id, g.id, { role, from: prev, to: next });
      }
    });
    if (body.status) await syncObligations(t, { entityIds: (await t.q('select id from entities where client_group_id=$1', [g.id])).map((e) => e.id), cause: 'client', note: `Client marked ${body.status}` });
  });

  // ---- entities and their facts. Any change re-derives the calendar.
  route(app, 'POST', '/api/clients/:id/entities', { roles: OFFICE, body: entityInput.extend({ track_from: dayString.optional() }) }, async ({ t, params, body }) => {
    const g = found(await t.one('select id from client_groups where id=$1', [params.id]), 'Client not found');
    const letter = await t.one(`select id from engagement_letters where client_group_id=$1 order by status in ('signed','on_record') desc, created_at desc limit 1`, [g.id]);
    const { track_from, ...input } = body;
    const id = await addEntity(t, g.id, input, { trackFrom: track_from ?? (await t.today()), letterId: letter?.id });
    return { id, sync: await syncObligations(t, { entityIds: [id], cause: 'client', note: 'Entity added' }) };
  });

  route(app, 'PATCH', '/api/entities/:id', { roles: OFFICE, body: entityFields.partial().extend({ status: z.enum(['active', 'closed']).optional() }) }, async ({ t, params, body }) => {
    const e = found(await t.one('select * from entities where id=$1 for update', [params.id]), 'Entity not found');
    checkEntity({ ...e, ...body } as any);
    if (body.pan && body.pan !== e.pan) {
      await refuseDuplicatePan(t, body.pan, e.id);
      const bad = await t.one(`select identifier from registrations where entity_id=$1 and type='GSTIN' and substr(identifier,3,10) <> $2`, [e.id, body.pan]);
      if (bad) fail(422, `GSTIN ${bad.identifier} on this entity carries a different PAN`);
    }
    await t.update('entities', e.id, body);
    return { sync: await syncObligations(t, { entityIds: [e.id], cause: 'client', note: 'Client details changed' }) };
  });

  route(app, 'POST', '/api/entities/:id/registrations', { roles: OFFICE, body: registrationInput }, async ({ t, params, body }) => {
    const e = found(await t.one('select id, pan, client_group_id from entities where id=$1', [params.id]), 'Entity not found');
    if (body.type === 'GSTIN' && !e.pan) await refuseDuplicatePan(t, body.identifier.slice(2, 12));
    const id = await addRegistration(t, e.client_group_id, e, body);
    return { id, sync: await syncObligations(t, { entityIds: [e.id], cause: 'client', note: `${body.type} added` }) };
  });
  route(app, 'PATCH', '/api/registrations/:id', { roles: OFFICE, body: z.object({ scheme: z.enum(['regular', 'qrmp', 'composition']).optional(), cancelled_on: blank(dayString).optional(), trade_name: blank(text(200)).optional() }) }, async ({ t, params, body }) => {
    const r = found(await t.one('select * from registrations where id=$1', [params.id]), 'Registration not found');
    await t.update('registrations', r.id, body);
    return { sync: await syncObligations(t, { entityIds: [r.entity_id], cause: 'client', note: `${r.type} changed` }) };
  });

  route(app, 'POST', '/api/entities/:id/services', { roles: OFFICE, body: z.object({ type: z.enum(SERVICES), active: z.boolean() }) }, async ({ t, params, body }) => {
    const e = found(await t.one('select id, client_group_id from entities where id=$1', [params.id]), 'Entity not found');
    if (body.active) {
      const letter = await t.one(`select id from engagement_letters where client_group_id=$1 order by status in ('signed','on_record') desc, created_at desc limit 1`, [e.client_group_id]);
      await t.q(`insert into engagements (id, firm_id, client_group_id, entity_id, letter_id, type) values ($1,$2,$3,$4,$5,$6) on conflict do nothing`, [randomUUID(), t.ctx.firmId, e.client_group_id, e.id, letter?.id ?? null, body.type]);
    } else await t.q(`update engagements set status='ended', ends_on=app_today() where entity_id=$1 and type=$2 and status='active'`, [e.id, body.type]);
    return { sync: await syncObligations(t, { entityIds: [e.id], cause: 'client', note: `${body.type} engagement ${body.active ? 'added' : 'ended'}` }) };
  });

  route(app, 'POST', '/api/entities/:id/overrides', {
    roles: FIRM_VIEW, body: z.object({ rule_code: text(40), lead_days: z.number().int().min(0).max(180).nullish(), excluded: z.boolean().default(false), reason: text(300) }),
  }, async ({ t, params, body, user }) => {
    const e = found(await t.one('select id, client_group_id from entities where id=$1', [params.id]), 'Entity not found');
    found(await t.one('select 1 from due_rules where code=$1', [body.rule_code]), 'Unknown rule');
    await t.q(`insert into rule_overrides (id, firm_id, client_group_id, entity_id, rule_code, lead_days, excluded, reason, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
      on conflict (entity_id, rule_code) do update set lead_days=excluded.lead_days, excluded=excluded.excluded, reason=excluded.reason, created_by=excluded.created_by, created_at=now()`,
      [randomUUID(), t.ctx.firmId, e.client_group_id, e.id, body.rule_code, body.lead_days ?? null, body.excluded, body.reason, user.id]);
    return { sync: await syncObligations(t, { entityIds: [e.id], cause: 'client', note: body.reason }) };
  });

  // What this entity will owe over the next year, including the dates not yet opened as work.
  route(app, 'GET', '/api/entities/:id/calendar', {}, async ({ t, params }) => {
    const e = found(await t.one('select * from entities where id=$1', [params.id]), 'Entity not found');
    const inputs = await loadEngineInputs(t);
    const today = await t.today();
    const services = new Set((await t.q(`select type from engagements where entity_id=$1 and status='active'`, [e.id])).map((x) => x.type));
    const overrides = new Map((await t.q('select * from rule_overrides where entity_id=$1', [e.id])).map((o) => [o.rule_code, o]));
    const dues = computeDues({ ...inputs, entity: e as any, registrations: (await t.q('select * from registrations where entity_id=$1', [e.id])) as any, overrides, from: today, to: `${Number(today.slice(0, 4)) + 1}${today.slice(4)}`.replace('-02-29', '-02-28') });
    return dues.map((d) => ({ name: d.rule.name, code: d.rule.code, period: d.period.key, registration_id: d.registration?.id ?? null, statutory_due: d.statutory_due, internal_due: d.internal_due, extended: d.base_due !== d.statutory_due, service: d.rule.service, engaged: services.has(d.rule.service) }));
  });

  // ---- contacts
  route(app, 'POST', '/api/clients/:id/contacts', { roles: OFFICE, body: contactInput }, async ({ t, params, body, user }) => ({ id: await addContact(t, params.id!, body, user.name, await t.today()) }));
  route(app, 'PATCH', '/api/contacts/:id', { roles: OFFICE, body: contactInput }, async ({ t, params, body, user }) => {
    const c = found(await t.one('select * from contacts where id=$1', [params.id]), 'Contact not found');
    const { consent_email, consent_whatsapp, ...rest } = body;
    const fresh = consentOf(consent_email, consent_whatsapp, user.name, await t.today()) as Record<string, unknown>;
    for (const k of Object.keys(fresh)) fresh[k] = c.consent[k] ?? fresh[k]; // keep the original date of an existing consent
    await t.update('contacts', c.id, { ...rest, consent: fresh });
  });

  // ---- the two things that must exist before filing work opens
  route(app, 'POST', '/api/clients/:id/letters', { roles: OFFICE, body: z.object({ status: z.enum(['draft', 'on_record']), signed_by_name: blank(text(160)), signed_on: blank(dayString) }) }, async ({ t, params, body, user }) => {
    const g = found(await t.one('select id from client_groups where id=$1', [params.id]), 'Client not found');
    if (body.status === 'on_record' && !body.signed_by_name) fail(422, 'Say who signed the letter you already hold');
    const id = randomUUID();
    await t.insert('engagement_letters', { id, client_group_id: g.id, status: body.status, signed_by_name: body.signed_by_name, signed_on: body.signed_on, recorded_by: body.status === 'on_record' ? user.id : null });
    await t.q(`update engagements g set letter_id=$2 where client_group_id=$1 and status='active'
                 and not exists (select 1 from engagement_letters l where l.id = g.letter_id and l.status in ('signed','on_record'))`, [g.id, id]);
    return { id, sync: await syncGroup(t, g.id, 'Engagement letter recorded') };
  });
  route(app, 'POST', '/api/letters/:id', { roles: OFFICE, body: z.object({ status: z.enum(['sent', 'signed']), on: dayString, signed_by_name: blank(text(160)), document_id: blank(uuid) }) }, async ({ t, params, body, user }) => {
    const l = found(await t.one('select * from engagement_letters where id=$1 for update', [params.id]), 'Letter not found');
    if (body.status === 'signed' && !body.signed_by_name) fail(422, 'Enter who signed for the client');
    await t.update('engagement_letters', l.id, body.status === 'sent' ? { status: 'sent', sent_on: body.on } : { status: 'signed', signed_on: body.on, signed_by_name: body.signed_by_name, recorded_by: user.id, document_id: body.document_id });
    return { sync: await syncGroup(t, l.client_group_id, 'Engagement letter signed') };
  });

  route(app, 'POST', '/api/entities/:id/authorisations', {
    roles: OFFICE, body: z.object({ portal: z.enum(['incometax', 'gst', 'mca', 'traces']), registration_id: blank(uuid), authorised_by_name: text(160), authorised_on: dayString, expires_on: blank(dayString), credential_reference: blank(text(200)) }),
  }, async ({ t, params, body, user }) => {
    const e = found(await t.one('select id, client_group_id from entities where id=$1', [params.id]), 'Entity not found');
    if (body.portal === 'gst' && !body.registration_id) fail(422, 'GST authorisation is given per GSTIN. Choose which one.');
    await t.q(`update portal_connections set withdrawn_at=now() where entity_id=$1 and portal=$2 and registration_id is not distinct from $3 and withdrawn_at is null`, [e.id, body.portal, body.registration_id]);
    const id = randomUUID();
    await t.insert('portal_connections', { id, client_group_id: e.client_group_id, entity_id: e.id, ...body, recorded_by: user.id });
    return { id, sync: await syncObligations(t, { entityIds: [e.id], cause: 'client', note: `${body.portal} authorisation recorded` }) };
  });
  route(app, 'POST', '/api/authorisations/:id/withdraw', { roles: OFFICE }, async ({ t, params }) => {
    const a = found(await t.one('select * from portal_connections where id=$1 and withdrawn_at is null', [params.id]), 'Authorisation not found');
    await t.q('update portal_connections set withdrawn_at=now() where id=$1', [a.id]);
    return { sync: await syncObligations(t, { entityIds: [a.entity_id], cause: 'client', note: `${a.portal} authorisation withdrawn` }) };
  });

  // ---- who inside the firm may see this client
  route(app, 'POST', '/api/clients/:id/access', { roles: ['principal', 'partner'], body: z.object({ user_id: uuid, mode: z.enum(['allow', 'deny', 'none']), reason: text(300), expires_on: blank(dayString) }) }, async ({ t, params, body, user }) => {
    const g = found(await t.one('select * from client_groups where id=$1', [params.id]), 'Client not found');
    if (!has(user, 'principal') && g.primary_partner_id !== user.id) fail(403, "Only the client's own partner or the firm administrator can change access");
    if (body.mode === 'deny' && [g.primary_partner_id, g.primary_manager_id].includes(body.user_id)) fail(422, "Hand the client to someone else before removing its partner's or manager's access");
    await t.q('update access_grants set revoked_at=now() where client_group_id=$1 and user_id=$2 and revoked_at is null', [g.id, body.user_id]);
    if (body.mode !== 'none') await t.insert('access_grants', { id: randomUUID(), client_group_id: g.id, user_id: body.user_id, mode: body.mode, reason: body.reason, granted_by: user.id, expires_at: body.expires_on ? new Date(`${body.expires_on}T23:59:59+05:30`) : null });
  });

  route(app, 'POST', '/api/clients/:id/fees', { roles: MONEY, body: z.object({ description: text(200), basis: z.enum(['annual', 'quarterly', 'monthly', 'per_filing', 'hourly', 'one_time']), amount_paise: z.number().int().min(0), starts_on: dayString }) }, async ({ t, params, body }) => {
    const id = randomUUID();
    await t.insert('fee_arrangements', { id, client_group_id: params.id, ...body });
    return { id };
  });

  route(app, 'POST', '/api/clients/:id/privacy', { roles: OFFICE, body: z.object({ accepted_by_name: text(160), channel: z.enum(['email', 'whatsapp', 'paper', 'in person']) }) }, async ({ t, params, body, user }) => {
    const n = found(await t.one('select id from privacy_notices order by version desc limit 1'), 'Publish a privacy notice first, under Settings');
    await t.insert('privacy_acceptances', { id: randomUUID(), client_group_id: params.id, notice_id: n.id, ...body, recorded_by: user.id });
  });

  // ---- a client leaves
  route(app, 'POST', '/api/clients/:id/exit', { roles: ['principal', 'partner'], body: z.object({ reason: text(500) }) }, async ({ t, params, body }) => {
    const g = found(await t.one('select * from client_groups where id=$1 for update', [params.id]), 'Client not found');
    const live = await t.one(`select count(*)::int n from tasks where client_group_id=$1 and status in ('in_progress','in_review','approved')`, [g.id]);
    if (live!.n) fail(409, `${live!.n} pieces of work are under way. Finish or cancel them first.`);
    await t.asSystem(async () => {
      const why = `Client left: ${body.reason}`;
      await t.q(`update tasks set status='cancelled', cancelled_reason=$2 where client_group_id=$1 and status in ('not_started','blocked')`, [g.id, why]);
      await t.q(`update obligations set status='cancelled', cancelled_reason=$2 where client_group_id=$1 and status not in ('filed','verified','cancelled')`, [g.id, why]);
      await t.q(`update engagements set status='ended', ends_on=app_today() where client_group_id=$1 and status='active'`, [g.id]);
      await t.q('update upload_links set revoked_at=now() where client_group_id=$1 and revoked_at is null', [g.id]);
      await t.q('update portal_connections set withdrawn_at=now() where client_group_id=$1 and withdrawn_at is null', [g.id]);
      await t.q(`update client_groups set status='exited', exited_on=app_today() where id=$1`, [g.id]);
      await t.event('client_exit', 'client_groups', g.id, g.id, { reason: body.reason });
    });
  });
  route(app, 'POST', '/api/clients/:id/hold', { roles: ['principal', 'partner'], body: z.object({ reason: blank(text(300)) }) }, async ({ t, params, body }) => {
    if (!(await t.run('update client_groups set legal_hold_reason=$2 where id=$1', [params.id, body.reason]))) fail(404, 'Client not found');
  });
}

async function syncGroup(t: Parameters<typeof syncObligations>[0], groupId: string, note: string) {
  return syncObligations(t, { entityIds: (await t.q('select id from entities where client_group_id=$1', [groupId])).map((e) => e.id), cause: 'client', note });
}
