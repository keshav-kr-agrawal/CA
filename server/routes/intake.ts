import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { found, fail } from '../errors.ts';
import { addContact, addEntity, addGroup, checkEntity, intakeDetails } from '../domain/clients.ts';
import { isPan, parseGstin } from '../domain/identifiers.ts';
import { syncObligations } from '../engine/sync.ts';
import { blank, can, dayString, route, text, uuid, type User } from '../http.ts';

const intakeInput = z.object({
  name: text(160),
  source: z.enum(['referral', 'walk_in', 'digital', 'existing_client', 'other']),
  referred_by_group_id: blank(uuid), referrer_name: blank(text(160)),
  partner_id: uuid, manager_id: blank(uuid), preparer_id: blank(uuid),
  details: intakeDetails,
  quoted_fee_paise: z.number().int().min(0).nullish(), fee_basis: blank(z.enum(['annual', 'quarterly', 'monthly', 'per_filing', 'hourly', 'one_time'])),
});

export function intakeRoutes(app: FastifyInstance): void {
  /** What was quoted is a fee like any other. */
  const noFee = (user: User, b: any) => { if (!can(user, 'fees')) { delete b.quoted_fee_paise; delete b.fee_basis; } return b; };
  route(app, 'GET', '/api/intakes', { can: 'add_clients' }, async ({ t, user }) =>
    (await t.q(`select i.*, p.name partner, r.name referred_by from intakes i join users p on p.id = i.partner_id left join client_groups r on r.id = i.referred_by_group_id order by i.stage_changed_at desc limit 500`)).map((i) => noFee(user, i)));

  route(app, 'POST', '/api/intakes', { can: 'add_clients', body: intakeInput }, async ({ t, body, user }) => {
    body.details.entities.forEach(checkEntity);
    const id = randomUUID();
    await t.insert('intakes', { id, ...noFee(user, body), created_by: user.id });
    return { id };
  });
  route(app, 'PATCH', '/api/intakes/:id', { can: 'add_clients', body: intakeInput.partial() }, async ({ t, params, body, user }) => {
    const i = found(await t.one('select * from intakes where id=$1 for update', [params.id]), 'Enquiry not found');
    if (i.stage === 'won') fail(409, 'This is already a client. Edit the client instead.');
    body.details?.entities.forEach(checkEntity);
    await t.update('intakes', i.id, noFee(user, body));
  });
  route(app, 'POST', '/api/intakes/:id/stage', { can: 'add_clients', body: z.object({ stage: z.enum(['enquiry', 'proposal_sent', 'lost']), lost_reason: blank(text(300)) }) }, async ({ t, params, body }) => {
    const i = found(await t.one('select * from intakes where id=$1 for update', [params.id]), 'Enquiry not found');
    if (i.stage === 'won') fail(409, 'This is already a client');
    if (body.stage === 'lost' && !body.lost_reason) fail(422, 'Say why it was lost. That is what makes the pipeline worth reading.');
    await t.update('intakes', i.id, { stage: body.stage, lost_reason: body.stage === 'lost' ? body.lost_reason : null, stage_changed_at: new Date() });
  });

  // One form in, everything out: client, entities, contacts, engagements, draft letter, calendar and first tasks.
  route(app, 'POST', '/api/intakes/:id/convert', { can: 'add_clients', body: z.object({ track_from: dayString.optional() }) }, async ({ t, params, body, user }) => {
    const i = found(await t.one('select * from intakes where id=$1 for update', [params.id]), 'Enquiry not found');
    if (i.stage === 'won') fail(409, 'This is already a client');
    const d = intakeDetails.parse(i.details);
    if (!d.entities.length) fail(422, 'Add at least one entity before making this a client');
    if (!i.manager_id) fail(422, 'Choose the manager who will run this client');
    const today = await t.today();
    return t.asSystem(async () => {
      const groupId = await addGroup(t, { name: i.name, primary_partner_id: i.partner_id, primary_manager_id: i.manager_id, default_preparer_id: i.preparer_id, source: i.source, referred_by_group_id: i.referred_by_group_id, referrer_name: i.referrer_name }, today);
      const letterId = randomUUID();
      await t.insert('engagement_letters', { id: letterId, client_group_id: groupId, status: 'draft' });
      const entityIds: string[] = [];
      for (const e of d.entities) entityIds.push(await addEntity(t, groupId, e, { trackFrom: body.track_from ?? today, letterId }));
      for (const c of d.contacts) await addContact(t, groupId, c, user.name, today);
      if (i.quoted_fee_paise !== null) await t.insert('fee_arrangements', { id: randomUUID(), client_group_id: groupId, description: 'Fee quoted at intake', basis: i.fee_basis ?? 'annual', amount_paise: i.quoted_fee_paise, starts_on: today });
      await t.update('intakes', i.id, { stage: 'won', client_group_id: groupId, stage_changed_at: new Date() });
      const sync = await syncObligations(t, { entityIds, cause: 'client', note: 'New client' });
      return { id: groupId, sync };
    });
  });

  // Proposes a match from an identifier as it is typed. Never merges.
  route(app, 'GET', '/api/identify', { office: true, query: z.object({ id: z.string().max(30) }) }, async ({ t, query }) => {
    const raw = query.id.trim().toUpperCase().replace(/\s/g, '');
    const g = parseGstin(raw);
    const pan = g?.pan ?? (isPan(raw) ? raw : null);
    if (!pan) return { valid: false };
    const [m] = await t.q('select * from app_identifier_lookup($1)', [pan]);
    return { valid: true, pan, state: g?.state ?? null, match: m ?? null };
  });

  route(app, 'GET', '/api/growth', { can: 'fees' }, async ({ t }) => ({
    channels: await t.q(`select i.source, count(*)::int enquiries, count(*) filter (where i.stage='won')::int won, count(*) filter (where i.stage='lost')::int lost,
        count(*) filter (where g.status='active')::int retained,
        coalesce(sum((select sum(v.taxable_paise) from invoices v where v.client_group_id = i.client_group_id and v.status='sent')),0)::bigint billed_paise
      from intakes i left join client_groups g on g.id = i.client_group_id group by i.source order by billed_paise desc, enquiries desc`),
    referrers: await t.q(`select coalesce(r.name, g.referrer_name) referrer, count(*)::int clients, count(*) filter (where g.status='active')::int retained,
        coalesce(sum((select sum(v.taxable_paise) from invoices v where v.client_group_id = g.id and v.status='sent')),0)::bigint billed_paise
      from client_groups g left join client_groups r on r.id = g.referred_by_group_id where coalesce(r.name, g.referrer_name) is not null group by 1 order by billed_paise desc, clients desc limit 50`),
    lost: await t.q(`select lost_reason reason, count(*)::int n from intakes where stage='lost' group by 1 order by n desc limit 20`),
  }));
}
