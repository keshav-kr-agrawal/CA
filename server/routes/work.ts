import { lateCost } from '../engine/law.ts';
import { creditSummary } from './credit.ts';
import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { json, type Tx } from '../db.ts';
import { AppError, fail, found } from '../errors.ts';
import { checkAck, findAcks } from '../domain/identifiers.ts';
import { checklistRows } from '../engine/sync.ts';
import { activeStaff, blank, can, dayString, has, onlyMine, route, text, uuid, type User } from '../http.ts';
import { dueMoneyCount, outstandingCount } from '../domain/tiles.ts';
import { SLICES, STAGES, WAITING_ON_ME, workFilter, workWhere, type Slice } from '../domain/filters.ts';
import { assignTasks, type AssignPatch } from '../domain/assign.ts';
import { person, startJob, STEPS } from '../bulk.ts';
import { tell } from '../tell.ts';
import { taskApprovals } from './approvals.ts';
import { awayNote, comments } from './team.ts';

const CARDS = 15;
async function loadTask(t: Tx, id: string, lock = false) {
  return found(await t.one(`select * from tasks where id=$1 ${lock ? 'for update' : ''}`, [id]), 'Task not found');
}

/** Keeps the obligation's normalised portal status in step with the task. */
const OBLIGATION_STATUS: Record<string, string> = {
  not_started: 'not_started', in_progress: 'in_preparation', blocked: 'in_preparation', in_review: 'under_review', approved: 'approved', filed: 'filed', verified: 'verified',
};
export async function setStatus(t: Tx, task: any, status: string, extra: Record<string, unknown> = {}): Promise<void> {
  const done = ['filed', 'verified', 'closed'].includes(status);
  // What the client was asked to approve is no longer what is about to be filed.
  if (status !== 'approved') await t.q(`update client_approvals set status='withdrawn' where task_id=$1 and status='waiting'`, [task.id]);
  // The obligation goes first: finishing a task can end the assistant's access to the client, and with it to this row.
  // Work with nothing to file on a portal is finished when it is closed.
  const portal = status === 'closed' && !task.requires_filing ? 'filed' : OBLIGATION_STATUS[status];
  if (task.obligation_id && portal && !(await t.update('obligations', task.obligation_id, { status: portal }))) fail(409, 'This work changed while you were editing it. Reload and try again.');
  const n = await t.update('tasks', task.id, {
    status, review_stage: status === 'in_review' ? extra.review_stage : null,
    blocked_reason: status === 'blocked' ? extra.blocked_reason : null, blocked_since: status === 'blocked' ? new Date() : null,
    completed_at: done ? (task.completed_at ?? new Date()) : null, ...extra,
  });
  if (!n) fail(409, 'This work changed while you were editing it. Reload and try again.');
}

const isReviewer = (task: any, u: User) => task.reviewer_id === u.id || task.signer_id === u.id;
const mayWork = (task: any, u: User) => task.assigned_to === u.id || can(u, 'approve_work');

const assignInput = z.object({ assigned_to: uuid.optional(), reviewer_id: blank(uuid).optional(), signer_id: blank(uuid).optional(), due_on: dayString.optional(), priority: z.number().int().min(0).max(2).optional() });
async function checkPeople(t: Tx, p: AssignPatch): Promise<void> {
  await activeStaff(t, [p.assigned_to]);
  await activeStaff(t, [p.reviewer_id, p.signer_id], 'approve_work');
}
// Finished work and work already with this person are passed over, so the filter can be run again safely.
STEPS.assign = async (t, job) => {
  const user = await person(t, job.created_by, 'assign_work');
  const w = await workWhere(t, user, job.params.filter);
  const n = w.params.length + 1;
  const rows = await t.q(`select w.key, w.task_id from work_items w where ${w.sql} and w.is_open and w.task_id is not null and ($${n}::uuid is null or w.key > $${n}) order by w.key limit 500`, [...w.params, job.cursor]);
  if (rows.length) await assignTasks(t, rows.map((r) => r.task_id), job.params.patch, false);
  const given = Number(job.result.n ?? 0) + rows.length;
  if (rows.length < 500 && given) await tell(t, [job.params.patch.assigned_to], 'assigned_many', { detail: { n: given } });
  return { cursor: rows.at(-1)?.key ?? job.cursor, done: rows.length, result: { ...job.result, n: given }, finished: rows.length < 500 };
};

/** The first week in a new firm: what is still to be done before the dates on screen can be relied on. Null once it is finished or put away. */
async function setup(t: Tx, rules: number) {
  const f = (await t.one(`select settings, address, exists (select 1 from firm_logos) as logo, (select count(*) from users where status='active')::int as people,
    (select count(*) from (select 1 from client_groups limit 1) x)::int as clients from firms`))!;
  if (f.settings.setup_done) return null;
  const steps = { firm: !!f.address && !!f.settings.bank_details, people: f.people > 1, clients: f.clients > 0, dates: rules === 0 };
  return Object.values(steps).every(Boolean) ? null : steps;
}

/** Puts beside each missed date what it has cost so far, where the fee is so much a day. */
async function withLateCost(t: Tx, rows: any[]): Promise<any[]> {
  const on = await t.today();
  const missed = rows.filter((w) => w.is_open && w.rule_code && w.statutory_due < on);
  if (!missed.length) return rows;
  const bands = new Map((await t.q('select id, turnover_band from entities where id = any($1)', [[...new Set(missed.map((w) => w.entity_id))]])).map((e) => [e.id, e.turnover_band]));
  const costs = new Map(missed.map((w) => [w.key, lateCost({ ...w, band: bands.get(w.entity_id), on })]));
  return rows.map((w) => { const c = costs.get(w.key); return c && (c.so_far !== null) ? { ...w, late: { so_far: c.so_far, per_day: c.per_day, waived: c.waived?.until ?? null } } : w; });
}

export function workRoutes(app: FastifyInstance): void {
  route(app, 'GET', '/api/work', {
    query: workFilter.extend({ limit: z.coerce.number().int().min(1).max(500).default(100), offset: z.coerce.number().int().min(0).default(0) }),
  }, async ({ t, user, query }) => {
    const w = await workWhere(t, user, query);
    const total = (await t.one(`select count(*)::int n from work_items w where ${w.sql}`, w.params))!.n;
    // Pick the page first; names are then looked up for that page alone.
    const order = query.group || query.entity ? 'w.is_open desc, case when w.is_open then w.due_on end, w.priority desc nulls last, w.statutory_due desc, w.key' : ['done', 'all', 'staff_word'].includes(query.slice) ? 'w.statutory_due desc, w.key' : 'w.due_on, w.statutory_due, w.key';
    const rows = total ? await t.q(`select w.* from work_items w where w.key = any(array(select w.key from work_items w where ${w.sql} order by ${order} limit ${query.limit} offset ${query.offset})) order by ${order}`, w.params) : [];
    return { total, rows: await withLateCost(t, rows) };
  });

  // ---- status of everything, counted by type of work or by person. Each number opens the list it counts.
  const BY = {
    type: { key: 'w.task_type', name: 'max(w.title)', join: '' },
    assignee: { key: 'w.assigned_to', name: 'max(u.name)', join: 'left join users u on u.id = w.assigned_to' },
    partner: { key: 'g.primary_partner_id', name: 'max(u.name)', join: 'join client_groups g on g.id = w.client_group_id join users u on u.id = g.primary_partner_id' },
    manager: { key: 'g.primary_manager_id', name: 'max(u.name)', join: 'join client_groups g on g.id = w.client_group_id join users u on u.id = g.primary_manager_id' },
  } as const;
  route(app, 'GET', '/api/board', { query: workFilter.omit({ slice: true, stage: true }).extend({ by: z.enum(['type', 'assignee', 'partner', 'manager']).default('type'), from: dayString, to: dayString }) }, async ({ t, user, query }) => {
    const { by, ...filter } = query;
    const w = await workWhere(t, user, { ...filter, slice: 'all' });
    const b = BY[by];
    const stages = Object.entries(STAGES).map(([k, sql]) => `count(*) filter (where ${sql})::int as ${k}`).join(', ');
    const rows = await t.q(`select ${b.key} as id, ${b.name} as name, count(*)::int total, ${stages}, count(*) filter (where w.is_open and w.statutory_due < app_today())::int late
        from work w ${b.join} where ${w.sql} group by 1 order by 2 nulls last`, w.params);
    return { rows };
  });

  route(app, 'GET', '/api/morning', { office: true }, async ({ t, user }) => {
    const mine = onlyMine(user, 'w.client_group_id');
    const count = (s: Slice) => `count(*) filter (where ${SLICES[s]})::int as ${s}`;
    // What is due soon or late is read once, for its counts and the ten-day strip. Everything else has an index of its own, so nothing here reads the firm's whole work.
    const { counts, days } = (await t.one(
      `with w as materialized (select w.is_open, w.statutory_due, w.at_risk from work_items w where ${mine} and w.is_open and w.statutory_due <= app_today() + 10)
       select (select row_to_json(c) from (select ${(['due10', 'due10_risk', 'due10_ok', 'overdue'] as Slice[]).map(count).join(', ')},
           ${(['held', 'unverified', 'notices', 'blocked', 'in_review', 'staff_word', 'client_late'] as Slice[]).map((s) => `(select count(*)::int from work w where ${mine} and ${SLICES[s]}) as ${s}`).join(', ')},
           (select count(*)::int from work w where ${mine} and ${WAITING_ON_ME.replaceAll('$U', '$1')}) as waiting from w) c) as counts,
         (select json_agg(x order by x.day) from (
           select d::date::text as day, count(w.is_open) filter (where w.at_risk)::int as risk, count(w.is_open) filter (where not w.at_risk)::int as ok,
             exists (select 1 from holidays h where h.day = d::date) or extract(dow from d)::int = any((select weekend_days from firms)::int[]) as off
           from generate_series(app_today(), app_today() + 10, interval '1 day') d
           left join w on w.statutory_due = d::date group by d) x) as days`, [user.id]))!;
    const risk = await t.q(`select w.* from work_items w where w.key = any(array(
        select w.key from work_items w where ${mine} and w.is_open and w.at_risk and w.statutory_due <= app_today() + 10 order by w.statutory_due, w.key limit 12)) order by w.statutory_due, w.group_name`);
    const load = await t.q('select l.*, u.name, u.roles from app_staff_load() l join users u on u.id = l.user_id order by l.minutes_7d::numeric / greatest(l.capacity, 1) desc, u.name');
    const documents = await outstandingCount(t, 7, onlyMine(user, 'k.client_group_id'));
    const fees = can(user, 'fees') ? await dueMoneyCount(t, 60) : null;
    const rules = (await t.one('select count(*)::int n from due_rules r where active and confirmed_at is null and version = (select max(version) from due_rules x where x.code = r.code)'))!.n;
    // What falls due on each date, the commonest first. The database's own access rule limits it to clients this person may see. After ten days that is all we say, since it is too early to tell what will be missed.
    const dates = await t.q(`select day::text, day > app_today() + 10 as later, sum(n)::int n, (array_agg(title order by n desc, title))[1:3] as titles, count(*)::int as kinds from (
        select w.statutory_due as day, w.title, count(*) n from work w where w.is_open and w.statutory_due between (select app_today()) and (select app_today() + 40) group by 1, 2) x group by day order by day`);
    return { counts, days: days.map((d: any) => { const x = dates.find((y) => y.day === d.day); return { ...d, titles: x?.titles, kinds: x?.kinds }; }), ahead: dates.filter((d) => d.later).map(({ day, n, titles, kinds }) => ({ day, n, titles, kinds })), risk: await withLateCost(t, risk), load, documents, fees, unconfirmedRules: rules, setup: user.roles.includes('principal') ? await setup(t, rules) : null };
  });

  route(app, 'GET', '/api/load', { office: true, query: z.object({ cards: z.enum(['1']).optional() }) }, async ({ t, query }) => {
    const people = await t.q(`select l.*, u.name, u.roles, u.designation,
        (select count(*) from work k where k.assigned_to = u.id and k.is_open and k.status in ('not_started','in_progress','blocked'))::int as visible_tasks
      from app_staff_load() l join users u on u.id = l.user_id order by u.name`);
    // The next few pieces for each person. The rest are one click away.
    const cards = query.cards ? await t.q(`select w.* from users u cross join lateral (
        select k.key from work k where k.assigned_to = u.id and k.is_open and k.status in ('not_started','in_progress','blocked') order by k.due_on, k.key limit ${CARDS}) x
      join work_items w on w.key = x.key where u.status = 'active' order by w.due_on, w.key`) : undefined;
    const away = await t.q(`select distinct on (user_id) user_id, from_day, to_day from staff_leave where status='approved' and to_day >= app_today() and from_day <= app_today() + 14 order by user_id, from_day`);
    return { people: people.map((p) => ({ ...p, away: away.find((a) => a.user_id === p.user_id) ?? null })), cards };
  });

  // ---- one task, everything a reviewer or preparer needs on one screen
  route(app, 'GET', '/api/tasks/:id', {}, async ({ t, params }) => {
    const id = params.id!;
    const item = found(await t.one('select * from work_items where task_id=$1', [id]), 'Task not found');
    await t.event('read', 'tasks', id, item.client_group_id);
    const [task, checklist, documents, versions, reviews, filing, udins, actions, time, dates, template, contacts, messages] = [
      await loadTask(t, id),
      await t.q('select c.*, u.name waived_by_name from checklist_items c left join users u on u.id = c.waived_by where task_id=$1 order by sort, label', [id]),
      await t.q(`select d.id, d.filename, d.mime, d.size, d.version, d.received_at, d.source, d.checklist_item_id, d.supersedes_id, d.purged_at, u.name uploaded_by_name
                   from documents d left join users u on u.id = d.uploaded_by where d.task_id=$1 or d.id in (select received_document_id from checklist_items where task_id=$1) order by d.received_at desc`, [id]),
      await t.q('select v.*, u.name submitted_by_name from work_versions v join users u on u.id = v.submitted_by where task_id=$1 order by version', [id]),
      await t.q('select r.*, u.name reviewer_name from review_events r join users u on u.id = r.reviewer_id where task_id=$1 order by created_at', [id]),
      await t.one('select f.*, u.name recorded_by_name from filing_records f join users u on u.id = f.recorded_by where task_id=$1 and superseded_at is null', [id]),
      await t.q('select x.*, u.name signer_name from udins x join users u on u.id = x.signer_id where task_id=$1 order by x.created_at', [id]),
      await t.q('select a.*, c.name contact_name, u.name requested_by_name, v.name completed_by_name from client_actions a left join contacts c on c.id = a.contact_id join users u on u.id = a.requested_by left join users v on v.id = a.completed_by where task_id=$1 order by requested_at desc', [id]),
      await t.one('select coalesce(sum(minutes),0)::int minutes from time_entries where task_id=$1', [id]),
      await t.q('select c.*, u.name changed_by_name from due_date_changes c left join users u on u.id = c.changed_by where obligation_id=$1 order by changed_at desc', [item.obligation_id]),
      await t.one('select figures, ack_type from task_templates where task_type=$1', [item.task_type]),
      await t.q('select id, name, role, phone, email, whatsapp, primary_for, preferred_channel, consent from contacts where client_group_id=$1 order by name', [item.client_group_id]),
      await t.q('select id, channel, direction, kind, body, status, created_at, sent_at from messages where task_id=$1 order by created_at desc limit 20', [id]),
    ];
    // Same work, previous period: what a reviewer compares against first.
    const previous = item.obligation_id
      ? await t.one(`select o.period_key, v.figures from obligations o join tasks k on k.obligation_id = o.id join work_versions v on v.task_id = k.id and v.version = k.current_version
          where o.entity_id=$1 and o.obligation_type=$2 and o.period_key < $3
            and o.registration_id is not distinct from (select registration_id from obligations where id=$4) order by o.period_start desc limit 1`,
          [item.entity_id, item.task_type, item.period_key, item.obligation_id])
      : undefined;
    const rule = item.obligation_id ? await t.one('select r.source_note, r.confirmed_at, r.version from due_rules r join obligations o on o.rule_id = r.id where o.id=$1', [item.obligation_id]) : undefined;
    const found_ack = item.status === 'approved' && task.requires_filing ? await findAck(t, id, template?.ack_type ?? null) : [];
    const credit = item.task_type === 'GSTR-3B' && item.registration_id ? (await creditSummary(t, id)) ?? null : undefined;
    // An open return is counted to today; a filed one to the day it went in, if that was late.
    const until = item.is_open ? await t.today() : filing && filing.filed_on > item.statutory_due ? filing.filed_on : null;
    const band = (await t.one('select turnover_band from entities where id=$1', [item.entity_id]))?.turnover_band;
    const late = until ? lateCost({ ...(item as any), band, on: until }) : null;
    return { late, credit, comments: await comments(t, id), approvals: await taskApprovals(t, id), found_ack, item, task, checklist, documents, versions, reviews, filing, udins, actions, minutes: time.minutes, dates, template, contacts, messages, previous, rule };
  });

  // ---- ad hoc work: a client request or an internal decision
  route(app, 'GET', '/api/task-types', {}, ({ t }) => t.q('select task_type, title, adhoc, estimate_minutes from task_templates order by adhoc desc, title'));
  route(app, 'POST', '/api/tasks', {
    can: 'assign_work',
    body: z.object({
      entity_id: uuid, task_type: text(60), title: text(200), reason: text(500), origin: z.enum(['client_request', 'internal']),
      due_on: dayString, assigned_to: uuid, reviewer_id: blank(uuid), signer_id: blank(uuid), estimate_minutes: z.number().int().min(0).max(100000).nullish(), priority: z.number().int().min(0).max(2).default(0),
    }),
  }, async ({ t, body, user }) => {
    const e = found(await t.one('select id, client_group_id, entity_type from entities where id=$1', [body.entity_id]), 'Client entity not found');
    const tpl = found(await t.one('select * from task_templates where task_type=$1', [body.task_type]), 'Unknown type of work');
    if (tpl.requires_signer && !body.signer_id) fail(422, 'This work needs a signing partner');
    await checkPeople(t, body);
    if (body.reviewer_id === body.assigned_to) fail(422, 'The reviewer has to be someone other than the owner');
    const id = randomUUID();
    await t.insert('tasks', {
      id, client_group_id: e.client_group_id, entity_id: e.id, origin: body.origin, adhoc_reason: body.reason, task_type: body.task_type, title: body.title,
      assigned_to: body.assigned_to, reviewer_id: body.reviewer_id, signer_id: body.signer_id, due_on: body.due_on, priority: body.priority,
      estimate_minutes: body.estimate_minutes ?? tpl.estimate_minutes, requires_udin: tpl.requires_udin, requires_dsc: tpl.requires_dsc,
      needs_verification: tpl.needs_verification, requires_filing: !!tpl.ack_type, created_by: user.id,
    });
    await tell(t, [body.assigned_to], 'assigned', { task: id });
    await t.insertMany('checklist_items', checklistRows(tpl.checklist, id, e.client_group_id, e.entity_type));
    return { id, warning: await capacityWarning(t, body.assigned_to) };
  });

  // ---- assignment, one or many at once
  route(app, 'POST', '/api/tasks/assign', {
    can: 'assign_work',
    partial: true,
    body: assignInput.extend({ ids: z.array(uuid).min(1).max(500) }),
  }, async ({ t, body }) => {
    const { ids, ...patch } = body;
    await checkPeople(t, patch);
    return { assigned: await assignTasks(t, ids, patch, true), warning: patch.assigned_to ? await capacityWarning(t, patch.assigned_to) : null };
  });
  // Everything a filter matches, however many pages that is.
  route(app, 'POST', '/api/work/assign-all', { can: 'assign_work', body: z.object({ filter: workFilter, patch: assignInput }) }, async ({ t, body, user }) => {
    if (!Object.values(body.patch).some((v) => v !== undefined)) fail(422, 'Choose who takes this work');
    await checkPeople(t, body.patch);
    const w = await workWhere(t, user, body.filter);
    if (w.cut) fail(422, 'This search matches too much to assign at once. Use the filters instead.');
    const n = (await t.one(`select count(*)::int n from work_items w where ${w.sql} and w.is_open and w.task_id is not null`, w.params))!.n;
    if (!n) fail(422, 'Nothing here can be assigned');
    return startJob(t, 'assign', `Assigning ${n.toLocaleString('en-IN')} tasks`, body, n);
  });

  // ---- progress
  route(app, 'POST', '/api/tasks/:id/progress', {
    body: z.discriminatedUnion('to', [
      z.object({ to: z.literal('in_progress') }), z.object({ to: z.literal('not_started') }),
      z.object({ to: z.literal('blocked'), reason: text(300) }), z.object({ to: z.literal('cancelled'), reason: text(300) }), z.object({ to: z.literal('closed') }),
    ]),
  }, async ({ t, params, body, user }) => {
    const k = await loadTask(t, params.id!, true);
    if (!mayWork(k, user)) fail(403, 'Only the owner or a manager can change this');
    const from: Record<string, string[]> = {
      in_progress: ['not_started', 'blocked', 'approved'], not_started: ['in_progress'], blocked: ['not_started', 'in_progress', 'blocked', 'approved'],
      cancelled: ['not_started', 'in_progress', 'blocked'], closed: k.requires_filing ? ['filed', 'verified'] : ['approved'],
    };
    if (!from[body.to]!.includes(k.status)) fail(409, `This cannot go from "${k.status.replace('_', ' ')}" to "${body.to.replace('_', ' ')}"`);
    if (body.to === 'closed' && k.needs_verification && k.status !== 'verified') fail(409, 'This return is filed but not verified. An unverified return is treated as not filed.');
    if (body.to === 'cancelled') {
      if (!can(user, 'assign_work')) fail(403, 'Ask your manager to cancel this');
      await t.update('tasks', k.id, { status: 'cancelled', cancelled_reason: body.reason, review_stage: null });
      if (k.obligation_id) await t.update('obligations', k.obligation_id, { status: 'cancelled', cancelled_reason: body.reason });
      return;
    }
    await setStatus(t, k, body.to, body.to === 'blocked' ? { blocked_reason: body.reason } : {});
  });

  route(app, 'POST', '/api/tasks/:id/time', { body: z.object({ minutes: z.number().int().min(1).max(1440), worked_on: dayString.optional() }) }, async ({ t, params, body, user }) => {
    const k = await loadTask(t, params.id!);
    await t.insert('time_entries', { id: randomUUID(), client_group_id: k.client_group_id, task_id: k.id, user_id: user.id, minutes: body.minutes, worked_on: body.worked_on ?? (await t.today()) });
  });

  // ---- checklist
  route(app, 'POST', '/api/tasks/:id/checklist', { body: z.object({ label: text(200), required: z.boolean().default(true) }) }, async ({ t, params, body }) => {
    const k = await loadTask(t, params.id!);
    await t.insert('checklist_items', { id: randomUUID(), client_group_id: k.client_group_id, task_id: k.id, label: body.label, required: body.required, sort: 100 });
  });
  route(app, 'POST', '/api/checklist/:id', {
    body: z.discriminatedUnion('to', [
      z.object({ to: z.literal('asked') }), z.object({ to: z.literal('not_asked') }), z.object({ to: z.literal('received'), document_id: uuid.nullish() }),
      z.object({ to: z.literal('rejected'), reason: text(300) }), z.object({ to: z.literal('waived'), reason: text(300) }),
    ]),
  }, async ({ t, params, body, user }) => {
    const c = found(await t.one('select * from checklist_items where id=$1 for update', [params.id]), 'Checklist item not found');
    const now = new Date();
    if (body.to === 'waived' && !can(user, 'approve_work')) fail(403, 'Only a manager or partner can waive a document');
    if (body.to === 'received' && body.document_id) found(await t.one('select id from documents where id=$1 and client_group_id=$2', [body.document_id, c.client_group_id]), 'Document not found');
    await t.update('checklist_items', c.id, {
      state: body.to,
      asked_at: body.to === 'asked' ? now : body.to === 'not_asked' ? null : undefined,
      received_at: body.to === 'received' ? now : body.to === 'rejected' || body.to === 'waived' ? undefined : null,
      received_document_id: body.to === 'received' ? (body.document_id ?? c.received_document_id) : body.to === 'rejected' ? undefined : null,
      rejected_reason: body.to === 'rejected' ? body.reason : null,
      waived_by: body.to === 'waived' ? user.id : null, waived_at: body.to === 'waived' ? now : null, waived_reason: body.to === 'waived' ? body.reason : null,
    });
  });

  // ---- maker: submit a version for review
  route(app, 'POST', '/api/tasks/:id/submit', {
    body: z.object({ figures: z.record(z.string().max(40), z.number().finite()).default({}), note: z.string().trim().max(2000).default(''), minutes: z.number().int().min(1).max(1440).nullish() }),
  }, async ({ t, params, body, user }) => {
    const k = await loadTask(t, params.id!, true);
    if (!mayWork(k, user)) fail(403, 'Only the owner or a manager can submit this');
    if (!['not_started', 'in_progress', 'blocked'].includes(k.status)) fail(409, 'This has already been submitted');
    const items = await t.q('select id, label, required, state, waived_reason from checklist_items where task_id=$1 order by sort', [k.id]);
    const missing = items.filter((i) => i.required && !['received', 'waived'].includes(i.state));
    if (missing.length) fail(409, `Still missing: ${missing.map((m) => m.label).join(', ')}. Receive them, or ask a manager to waive them.`);
    const tpl = await t.one('select figures from task_templates where task_type=$1', [k.task_type]);
    const absent = (tpl?.figures ?? []).filter((f: any) => body.figures[f.key] === undefined);
    if (absent.length) fail(422, `Enter ${absent.map((f: any) => f.label.toLowerCase()).join(', ')}`);
    if (user.id === k.reviewer_id) fail(409, 'You are the reviewer of this task. Reassign the review before submitting it yourself.');
    const version = k.current_version + 1;
    const docs = await t.q('select id from documents where task_id=$1 and purged_at is null', [k.id]);
    await t.insert('work_versions', { id: randomUUID(), client_group_id: k.client_group_id, task_id: k.id, version, figures: body.figures, note: body.note || null,
      document_ids: docs.map((d) => d.id), checklist: json(items), submitted_by: user.id });
    if (body.minutes) await t.insert('time_entries', { id: randomUUID(), client_group_id: k.client_group_id, task_id: k.id, user_id: user.id, minutes: body.minutes, worked_on: await t.today() });
    const stage = k.reviewer_id ? 'review' : k.signer_id && k.signer_id !== user.id ? 'sign' : 'review';
    await setStatus(t, k, 'in_review', { review_stage: stage, current_version: version });
    await tell(t, [stage === 'sign' ? k.signer_id : k.reviewer_id], 'to_review', { task: k.id });
    return { version, unreviewed: !k.reviewer_id && stage === 'review' };
  });

  // ---- checker: approve or return this exact version
  route(app, 'POST', '/api/tasks/:id/review', {
    body: z.object({ version: z.number().int(), action: z.enum(['approved', 'returned', 'review_skipped']), comments: z.string().trim().max(4000).default(''), shown: z.record(z.string(), z.unknown()).default({}) }),
  }, async ({ t, params, body, user }) => {
    const k = await loadTask(t, params.id!, true);
    if (k.status !== 'in_review') fail(409, 'This is not waiting for review');
    if (body.version !== k.current_version) fail(409, `Version ${k.current_version} was submitted after you opened this. Reload before deciding.`);
    if (body.action !== 'approved' && !body.comments) fail(422, body.action === 'returned' ? 'Say what has to be corrected' : 'Say why there is no second review');
    const named = k.review_stage === 'sign' ? k.signer_id : k.reviewer_id;
    if (body.action === 'review_skipped') {
      if (!has(user, 'principal', 'partner') || !can(user, 'approve_work')) fail(403, 'Only a partner can record that review was skipped');
    } else if (!can(user, 'approve_work')) {
      fail(403, 'An administrator has not given you permission to approve work');
    } else if (named && named !== user.id && !has(user, 'principal')) {
      fail(403, k.review_stage === 'sign' ? 'This is waiting for the signing partner' : 'This is waiting for someone else to review');
    }
    await t.insert('review_events', { id: randomUUID(), client_group_id: k.client_group_id, task_id: k.id, version: k.current_version, stage: k.review_stage, reviewer_id: user.id,
      action: body.action, comments: body.comments || null, shown: body.shown });
    const toSign = body.action !== 'returned' && k.review_stage === 'review' && k.signer_id && k.signer_id !== user.id;
    if (toSign) await tell(t, [k.signer_id], 'to_review', { task: k.id });
    else await tell(t, [k.assigned_to], body.action === 'returned' ? 'returned' : 'approved', { task: k.id });
    if (body.action === 'returned') await setStatus(t, k, 'in_progress');
    else if (toSign) await setStatus(t, k, 'in_review', { review_stage: 'sign' });
    else await setStatus(t, k, 'approved');
  });

  // ---- filing evidence
  route(app, 'POST', '/api/tasks/:id/file', {
    body: z.object({ filed_on: dayString, ack_value: blank(z.string().trim().max(60)), staff_note: blank(text(500)), evidence_document_id: blank(uuid) }),
  }, async ({ t, params, body, user }) => {
    const k = await loadTask(t, params.id!, true);
    if (!mayWork(k, user) && !isReviewer(k, user)) fail(403, 'Only the owner or a manager can record this');
    if (k.status !== 'approved') fail(409, 'Work is filed after it has been approved');
    if (!k.requires_filing) fail(409, 'This work is not filed on a portal. Close it instead.');
    if (body.filed_on > (await t.today())) fail(422, 'The filing date cannot be in the future');
    if (!body.ack_value && !body.staff_note) fail(422, 'Enter the acknowledgement number, or say who filed it and why there is no number');
    const tpl = await t.one('select ack_type from task_templates where task_type=$1', [k.task_type]);
    const ack = body.ack_value ? checkAck(tpl?.ack_type ?? 'OTHER', body.ack_value) : null;
    if (body.evidence_document_id) found(await t.one('select id from documents where id=$1 and task_id=$2', [body.evidence_document_id, k.id]), 'Attach the evidence to this task first');
    const o = k.obligation_id ? await t.one('select portal from obligations where id=$1', [k.obligation_id]) : undefined;
    await t.insert('filing_records', {
      id: randomUUID(), client_group_id: k.client_group_id, task_id: k.id, obligation_id: k.obligation_id, portal: o?.portal ?? null,
      ack_type: ack ? (tpl?.ack_type ?? 'OTHER') : null, ack_value: ack, filed_on: body.filed_on, recorded_by: user.id, basis: ack ? 'evidence' : 'staff',
      staff_note: body.staff_note, evidence_document_id: body.evidence_document_id, verification_status: k.needs_verification ? 'pending' : 'not_required',
    });
    if (k.obligation_id) await t.update('obligations', k.obligation_id, { filed_on: body.filed_on });
    await setStatus(t, k, 'filed');
  });

  route(app, 'POST', '/api/tasks/:id/verify', { body: z.object({ method: z.enum(['Aadhaar OTP', 'Net banking', 'Bank account EVC', 'DSC', 'ITR-V posted to CPC']), verified_on: dayString }) }, async ({ t, params, body, user }) => {
    const k = await loadTask(t, params.id!, true);
    if (k.status !== 'filed' || !k.needs_verification) fail(409, 'There is nothing to verify here');
    if (body.verified_on > (await t.today())) fail(422, 'The verification date cannot be in the future');
    await t.q(`update filing_records set verification_status='verified', verification_method=$2, verified_on=$3, verified_by=$4 where task_id=$1 and superseded_at is null`, [k.id, body.method, body.verified_on, user.id]);
    await setStatus(t, k, 'verified');
  });

  // A defect or a notice against a filed return reopens the work; the old filing record stays, marked superseded.
  route(app, 'POST', '/api/tasks/:id/reopen', { can: 'approve_work', body: z.object({ cause: z.enum(['defect_raised', 'notice_received', 'recorded_in_error']), note: text(500) }) }, async ({ t, params, body }) => {
    const k = await loadTask(t, params.id!, true);
    if (!['filed', 'verified', 'closed'].includes(k.status)) fail(409, 'Only finished work can be reopened');
    await t.q('update filing_records set superseded_at=now() where task_id=$1 and superseded_at is null', [k.id]);
    await setStatus(t, k, 'in_progress');
    if (k.obligation_id) await t.update('obligations', k.obligation_id, { status: body.cause === 'recorded_in_error' ? 'in_preparation' : body.cause });
    await t.event('reopened', 'tasks', k.id, k.client_group_id, body);
  });

  // ---- the step only the client's phone or token can do
  route(app, 'POST', '/api/tasks/:id/client-actions', { body: z.object({ kind: z.enum(['gst_evc', 'aadhaar_otp', 'dsc_sign', 'approval', 'other']), contact_id: blank(uuid), hours: z.number().int().min(1).max(168).default(24), note: blank(text(300)) }) }, async ({ t, params, body, user }) => {
    const k = await loadTask(t, params.id!);
    if (/\b\d{4,8}\b/.test(body.note ?? '')) fail(422, 'Do not write codes here. One-time codes must never be stored.');
    if (body.contact_id) found(await t.one('select 1 from contacts where id=$1 and client_group_id=$2', [body.contact_id, k.client_group_id]), 'Contact not found');
    await t.insert('client_actions', { id: randomUUID(), client_group_id: k.client_group_id, task_id: k.id, kind: body.kind, contact_id: body.contact_id, requested_by: user.id, note: body.note, escalate_at: new Date(Date.now() + body.hours * 3600_000) });
  });
  route(app, 'POST', '/api/client-actions/:id', { body: z.object({ status: z.enum(['done', 'failed']) }) }, async ({ t, params, body, user }) => {
    if (!(await t.run(`update client_actions set status=$2, completed_by=$3, completed_at=now() where id=$1 and status='requested'`, [params.id, body.status, user.id]))) throw new AppError(404, 'Request not found');
  });
}

/** Acknowledgement numbers read from this task's own files, newest first, for a person to compare with the page and accept. */
async function findAck(t: Tx, taskId: string, type: string | null) {
  const docs = await t.q(`select d.id, d.filename, d.mime, x.body from documents d join document_text x on x.document_id = d.id where d.task_id=$1 and d.purged_at is null order by d.received_at desc limit 10`, [taskId]);
  const seen = new Set<string>();
  return docs.flatMap((d) => findAcks(type, d.body).filter((a) => !seen.has(a.value) && seen.add(a.value)).map((a) => ({ ...a, document: { id: d.id, filename: d.filename, mime: d.mime } }))).slice(0, 3);
}

async function capacityWarning(t: Tx, userId: string): Promise<string | null> {
  const l = await t.one('select l.*, u.name from app_staff_load() l join users u on u.id = l.user_id where l.user_id=$1', [userId]);
  const away = await awayNote(t, userId, l?.name);
  if (!l?.over_capacity) return away;
  return `${away ? `${away} ` : ''}${l.name} now has ${Math.round(l.minutes_7d / 60)} hours due in the next seven days against a capacity of ${Math.round(l.capacity / 60)}.`;
}
