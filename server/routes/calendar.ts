import type { FastifyInstance } from 'fastify';
import { RULES } from '../engine/catalogue.ts';
import { acceptCorrection, corrections, keepOwn } from '../engine/refresh.ts';
import { ANNOUNCED, LAW, lateCost } from '../engine/law.ts';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { fail, found } from '../errors.ts';
import { ruleDefinition } from '../engine/rules.ts';
import { syncFirm } from '../bulk.ts';
import { STATE_NAMES } from '../domain/identifiers.ts';
import { ENTITY_TYPES, SERVICES } from '../domain/clients.ts';
import { dayString, has, route, text } from '../http.ts';
import { json } from '../db.ts';

const LATEST = '(select max(version) from due_rules x where x.code = r.code)';

/** The quoted words speak for the date the rule started with. Once a firm changes the date, they no longer do. */
const dates = (d: any) => JSON.stringify([d.frequency, d.due?.months, d.due?.day, Object.entries<any>(d.by_end_month ?? {}).map(([m, o]) => [m, o.months, o.day]), d.from_event?.days ?? null]);
const starting = new Map(RULES.map((r) => [r.code, dates(r.def)]));
const sameDate = (r: any): boolean => starting.get(r.code) === dates(r.definition);

export function calendarRoutes(app: FastifyInstance): void {
  route(app, 'GET', '/api/rules', { office: true }, async ({ t }) => {
    const recorded = new Set((await t.q('select period_key, new_due_date, notification_ref from extensions')).map((x) => `${x.period_key}|${x.new_due_date}|${x.notification_ref}`));
    const since = (await t.one('select (app_today() - 150)::text d'))!.d;
    return {
    corrections: await corrections(t),
    rules: (await t.q(`select r.*, u.name confirmed_by_name, r.version = ${LATEST} as latest,
        coalesce(o.n, 0) open_obligations
      from due_rules r left join (select rule_code, count(*)::int n from work where is_open and obligation_id is not null group by 1) o on o.rule_code = r.code left join users u on u.id = r.confirmed_by order by r.service, r.name, r.version desc`)).map((r) => ({ ...r, law: sameDate(r) ? LAW[r.code] : undefined, late: r.latest ? lateCost({ rule_code: r.code, period_key: '9999', statutory_due: '2026-01-01', on: '2026-01-01' })?.words : undefined })),
    // Those this firm has not recorded, whatever it did with them afterwards, for as long as they still matter to anyone late.
    announced: ANNOUNCED.filter((a) => a.new_due_date >= since && !recorded.has(`${a.period_key}|${a.new_due_date}|${a.notification_ref}`)),
    extensions: await t.q(`select x.*, u.name created_by_name, v.name revoked_by_name,
        (select count(*)::int from due_date_changes c where c.extension_id = x.id and c.cause = 'extension') moved
      from extensions x join users u on u.id = x.created_by left join users v on v.id = x.revoked_by order by x.created_at desc limit 200`),
    holidays: await t.q('select day, name from holidays order by day'),
  }; });

  // Editing a rule never overwrites it. A new version takes over from the period you name; earlier periods keep theirs.
  route(app, 'POST', '/api/rules/:code/versions', {
    roles: ['principal'],
    body: z.object({ definition: ruleDefinition, effective_from: dayString, source_note: text(1000), active: z.boolean().default(true), name: text(160).optional() }),
  }, async ({ t, params, body, user }) => {
    const r = found(await t.one(`select * from due_rules r where code=$1 and version = ${LATEST} for update`, [params.code]), 'Rule not found');
    if (body.definition.per !== r.definition.per) fail(422, 'A rule cannot switch between per-entity and per-registration. Add a separate rule.');
    await t.insert('due_rules', {
      id: randomUUID(), code: r.code, version: r.version + 1, name: body.name ?? r.name, obligation_type: r.obligation_type, service: r.service, portal: r.portal,
      definition: body.definition, effective_from: body.effective_from, source_note: body.source_note, active: body.active, created_by: user.id, confirmed_by: user.id, confirmed_at: new Date(),
    });
    await keepOwn(t, r.obligation_type);
    return syncFirm(t, { cause: 'rule', note: `${r.name}: version ${r.version + 1}. ${body.source_note}` }, `Applying the new rule for ${r.name}`);
  });
  // The starting rules were corrected after this firm had settled on its own copy: take the correction, or keep what is here.
  route(app, 'POST', '/api/rules/corrections', { roles: ['principal'], body: z.object({ type: text(40), take: z.boolean() }) }, async ({ t, body, user }) => {
    if (!(await corrections(t)).some((c) => c.type === body.type)) fail(409, 'There is nothing to correct here');
    if (!body.take) { await keepOwn(t, body.type); return { moved: 0 }; }
    const names = await acceptCorrection(t, body.type, user.id);
    return syncFirm(t, { cause: 'rule', note: `Corrected rule: ${names.join(', ')}` }, 'Applying the corrected rules');
  });
  route(app, 'POST', '/api/rules/:code/confirm', { can: 'due_dates' }, async ({ t, params, user }) => {
    if (!(await t.run(`update due_rules r set confirmed_by=$2, confirmed_at=now() where code=$1 and version = ${LATEST} and confirmed_at is null`, [params.code, user.id]))) fail(409, 'This rule is already confirmed');
  });

  // A notification moves a whole set of dates in one action and leaves the reason behind.
  route(app, 'POST', '/api/extensions', {
    can: 'due_dates',
    body: z.object({
      rule_codes: z.array(text(40)).min(1), period_key: z.string().regex(/^\d{4}-\d{2}(-(Q[1-4]|H[12]))?$/, 'A period looks like 2026-11, 2026-27 or 2026-27-Q3'), new_due_date: dayString,
      states: z.array(z.enum(STATE_NAMES as [string, ...string[]])).nullish(), entity_types: z.array(z.enum(ENTITY_TYPES)).nullish(),
      reason: text(500), notification_ref: text(200),
    }),
  }, async ({ t, body, user }) => {
    const known = await t.q('select distinct code from due_rules where code = any($1)', [body.rule_codes]);
    if (known.length !== new Set(body.rule_codes).size) fail(422, 'One of these rules does not exist');
    const id = randomUUID();
    await t.insert('extensions', { id, ...body, states: body.states?.length ? body.states : null, entity_types: body.entity_types?.length ? body.entity_types : null, created_by: user.id });
    return { id, ...(await syncFirm(t, { cause: 'extension', extensionId: id, note: `${body.reason} (${body.notification_ref})` }, `Moving dates: ${body.notification_ref}`)) };
  });
  route(app, 'POST', '/api/extensions/:id/revoke', { can: 'due_dates', body: z.object({ reason: text(300) }) }, async ({ t, params, body, user }) => {
    if (!(await t.run('update extensions set revoked_at=now(), revoked_by=$2 where id=$1 and revoked_at is null', [params.id, user.id]))) fail(404, 'Extension not found');
    return syncFirm(t, { cause: 'extension_revoked', extensionId: params.id, note: body.reason }, 'Moving dates back');
  });

  route(app, 'POST', '/api/holidays', { roles: ['principal'], body: z.object({ day: dayString, name: text(100) }) }, async ({ t, body }) => {
    await t.q('insert into holidays (firm_id, day, name) values ($1,$2,$3) on conflict (firm_id, day) do update set name=excluded.name', [t.ctx.firmId, body.day, body.name]);
    return syncFirm(t, { cause: 'rule', note: `Holiday added: ${body.name}` }, `Adding the holiday ${body.name}`);
  });
  route(app, 'DELETE', '/api/holidays/:day', { roles: ['principal'] }, async ({ t, params }) => {
    await t.q('delete from holidays where day=$1', [dayString.parse(params.day)]);
    return syncFirm(t, { cause: 'rule', note: 'Holiday removed' }, 'Removing a holiday');
  });

  route(app, 'POST', '/api/calendar/sync', { can: 'due_dates' }, ({ t }) => syncFirm(t, {}, 'Checking every due date'));

  route(app, 'GET', '/api/templates', { office: true }, ({ t }) => t.q('select * from task_templates order by adhoc, title'));
  // A firm's own kind of work: done on request, or coming round by itself like a statutory one.
  const checklist = z.array(z.object({ label: text(200), required: z.boolean() })).max(40);
  route(app, 'POST', '/api/templates', {
    can: 'due_dates',
    body: z.object({
      title: text(160), checklist: checklist.default([]), estimate_minutes: z.number().int().min(0).max(100000).default(60), requires_signer: z.boolean().default(false),
      repeat: z.object({ frequency: ruleDefinition.shape.frequency, due: ruleDefinition.shape.due, service: z.enum(SERVICES), chosen: z.boolean(), effective_from: dayString }).nullish(),
    }),
  }, async ({ t, body, user }) => {
    if (body.repeat && !has(user, 'principal')) fail(403, 'Only an administrator can add work that repeats for every client');
    if (await t.one('select 1 from task_templates where lower(title)=lower($1)', [body.title])) fail(409, 'There is already a type of work with this name');
    const code = `OWN_${randomUUID().slice(0, 8).toUpperCase()}`;
    await t.insert('task_templates', { id: randomUUID(), task_type: code, title: body.title, adhoc: !body.repeat, checklist: json(body.checklist), figures: json([]), estimate_minutes: body.estimate_minutes, requires_signer: body.requires_signer });
    if (!body.repeat) return { code };
    const { frequency, due, service, chosen, effective_from } = body.repeat;
    await t.insert('due_rules', { id: randomUUID(), code, version: 1, name: body.title, obligation_type: code, service, portal: null, definition: { frequency, due, ...(chosen ? { chosen: true } : {}) }, effective_from,
      source_note: "The firm's own work, not a statutory date.", active: true, created_by: user.id, confirmed_by: user.id, confirmed_at: new Date() });
    return { code, ...(chosen ? { moved: 0 } : await syncFirm(t, { cause: 'rule', note: `New work: ${body.title}` }, `Adding ${body.title} to the calendar`)) };
  });
  route(app, 'PATCH', '/api/templates/:id', {
    can: 'due_dates',
    body: z.object({
      checklist: checklist.optional(), estimate_minutes: z.number().int().min(0).max(100000).optional(), requires_signer: z.boolean().optional(),
    }),
  }, async ({ t, params, body }) => {
    const { checklist, ...rest } = body;
    found(await t.one('select 1 from task_templates where id=$1', [params.id]), 'Template not found');
    if (Object.keys(rest).length) await t.update('task_templates', params.id!, rest);
    if (checklist) await t.q('update task_templates set checklist=$2 where id=$1', [params.id, JSON.stringify(checklist)]);
  });
}
