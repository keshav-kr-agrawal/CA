import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { json, type Tx } from '../db.ts';
import { AppError, fail, found } from '../errors.ts';
import { checkAck } from '../domain/identifiers.ts';
import { checklistRows } from '../engine/sync.ts';
import { blank, dayString, has, OFFICE, route, text, uuid, type User } from '../http.ts';
import { dueMoneyCount, outstandingGroups } from '../domain/tiles.ts';

/**
 * Named slices of work_items. The morning screen counts with these and the list pages filter with these,
 * so a number and the list behind it cannot disagree.
 */
export const SLICES = {
  open: 'w.is_open',
  due10: 'w.is_open and w.statutory_due between app_today() and app_today() + 10',
  due10_risk: 'w.is_open and w.statutory_due between app_today() and app_today() + 10 and w.at_risk',
  due10_ok: 'w.is_open and w.statutory_due between app_today() and app_today() + 10 and not w.at_risk',
  overdue: 'w.is_open and w.statutory_due < app_today()',
  held: 'w.is_open and w.task_id is null',
  blocked: `w.status = 'blocked'`,
  in_review: `w.status = 'in_review'`,
  unverified: `w.status = 'filed' and w.verification_status = 'pending'`,
  notices: `w.task_type = 'NOTICE' and w.created_at >= app_today() - 7`,
  staff_word: `w.filing_basis = 'staff'`,
  done: 'not w.is_open',
  all: 'true',
} as const;
export type Slice = keyof typeof SLICES;

const WAITING_ON_ME = `(w.status = 'in_review' and ((w.review_stage = 'review' and w.reviewer_id = $U) or (w.review_stage = 'sign' and w.signer_id = $U)))`;

async function loadTask(t: Tx, id: string, lock = false) {
  return found(await t.one(`select * from tasks where id=$1 ${lock ? 'for update' : ''}`, [id]), 'Task not found');
}

/** Keeps the obligation's normalised portal status in step with the task. */
const OBLIGATION_STATUS: Record<string, string> = {
  not_started: 'not_started', in_progress: 'in_preparation', blocked: 'in_preparation', in_review: 'under_review', approved: 'approved', filed: 'filed', verified: 'verified',
};
export async function setStatus(t: Tx, task: any, status: string, extra: Record<string, unknown> = {}): Promise<void> {
  const done = ['filed', 'verified', 'closed'].includes(status);
  // The obligation goes first: finishing a task can end the assistant's access to the client, and with it to this row.
  if (task.obligation_id && OBLIGATION_STATUS[status] && !(await t.update('obligations', task.obligation_id, { status: OBLIGATION_STATUS[status] }))) fail(409, 'This work changed while you were editing it. Reload and try again.');
  const n = await t.update('tasks', task.id, {
    status, review_stage: status === 'in_review' ? extra.review_stage : null,
    blocked_reason: status === 'blocked' ? extra.blocked_reason : null, blocked_since: status === 'blocked' ? new Date() : null,
    completed_at: done ? (task.completed_at ?? new Date()) : null, ...extra,
  });
  if (!n) fail(409, 'This work changed while you were editing it. Reload and try again.');
}

const isReviewer = (task: any, u: User) => task.reviewer_id === u.id || task.signer_id === u.id;
const mayWork = (task: any, u: User) => task.assigned_to === u.id || has(u, 'principal', 'partner', 'manager');

export function workRoutes(app: FastifyInstance): void {
  route(app, 'GET', '/api/work', {
    query: z.object({
      slice: z.enum(Object.keys(SLICES) as [Slice, ...Slice[]]).default('open'),
      mine: z.enum(['1']).optional(), waiting: z.enum(['1']).optional(), assignee: uuid.optional(), group: uuid.optional(), entity: uuid.optional(),
      type: z.string().max(60).optional(), q: z.string().max(100).optional(), day: dayString.optional(), risk: z.enum(['1']).optional(),
      limit: z.coerce.number().int().min(1).max(1000).default(200),
    }),
  }, async ({ t, user, query }) => {
    const p: unknown[] = [];
    const bind = (v: unknown) => `$${p.push(v)}`;
    const where: string[] = [SLICES[query.slice]];
    if (query.mine) where.push(`w.assigned_to = ${bind(user.id)}`);
    if (query.waiting) where.push(WAITING_ON_ME.replaceAll('$U', bind(user.id)));
    if (query.assignee) where.push(`w.assigned_to = ${bind(query.assignee)}`);
    if (query.group) where.push(`w.client_group_id = ${bind(query.group)}`);
    if (query.entity) where.push(`w.entity_id = ${bind(query.entity)}`);
    if (query.type) where.push(`w.task_type = ${bind(query.type)}`);
    if (query.day) where.push(`w.statutory_due = ${bind(query.day)}`);
    if (query.risk) where.push('w.at_risk');
    if (query.q) {
      const like = bind(`%${query.q.replace(/[%_\\]/g, '\\$&')}%`);
      where.push(`(w.group_name ilike ${like} or w.entity_name ilike ${like} or w.title ilike ${like} or w.registration ilike ${like})`);
    }
    const sql = `from work_items w where ${where.join(' and ')}`;
    const rows = await t.q(`select w.*, count(*) over() as total ${sql} order by w.is_open desc, case when w.is_open then w.due_on end, w.priority desc nulls last, w.statutory_due desc, w.id limit ${query.limit}`, p);
    return { total: rows[0]?.total ?? 0, rows };
  });

  route(app, 'GET', '/api/morning', { roles: OFFICE }, async ({ t, user }) => {
    const count = (s: Slice) => `count(*) filter (where ${SLICES[s]})::int as ${s}`;
    // One pass over the firm's work feeds the counts, the ten-day strip and the list.
    const { counts, days, risk } = (await t.one(
      `with w as materialized (select * from work_items)
       select (select row_to_json(c) from (select ${(['due10', 'due10_risk', 'due10_ok', 'overdue', 'held', 'unverified', 'notices', 'blocked', 'in_review', 'staff_word'] as Slice[]).map(count).join(', ')},
           count(*) filter (where ${WAITING_ON_ME.replaceAll('$U', '$1')})::int as waiting from w) c) as counts,
         (select json_agg(x order by x.day) from (
           select d::date::text as day, count(w.id) filter (where w.at_risk)::int as risk, count(w.id) filter (where not w.at_risk)::int as ok,
             exists (select 1 from holidays h where h.day = d::date) or extract(dow from d)::int = any((select weekend_days from firms)::int[]) as off
           from generate_series(app_today(), app_today() + 10, interval '1 day') d
           left join w on w.is_open and w.statutory_due = d::date group by d) x) as days,
         (select coalesce(json_agg(x order by x.statutory_due, x.group_name), '[]') from (
           select * from w where ${SLICES.due10_risk} or (${SLICES.overdue}) order by w.statutory_due, w.group_name limit 12) x) as risk`, [user.id]))!;
    const load = await t.q('select l.*, u.name, u.roles from app_staff_load() l join users u on u.id = l.user_id order by l.minutes_7d::numeric / greatest(l.capacity, 1) desc, u.name');
    const documents = (await outstandingGroups(t, 7)).length;
    const fees = has(user, 'principal', 'partner', 'admin') ? await dueMoneyCount(t, 60) : null;
    const rules = (await t.one('select count(*)::int n from due_rules r where active and confirmed_at is null and version = (select max(version) from due_rules x where x.code = r.code)'))!.n;
    return { counts, days, risk, load, documents, fees, unconfirmedRules: rules };
  });

  route(app, 'GET', '/api/load', { roles: OFFICE }, async ({ t }) => {
    const people = await t.q(`select l.*, u.name, u.roles, u.designation,
        (select count(*) from tasks k where k.assigned_to = u.id and k.status in ('not_started','in_progress','blocked'))::int as visible_tasks
      from app_staff_load() l join users u on u.id = l.user_id order by u.name`);
    return { people };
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
    return { item, task, checklist, documents, versions, reviews, filing, udins, actions, minutes: time.minutes, dates, template, contacts, messages, previous, rule };
  });

  // ---- ad hoc work: a client request or an internal decision
  route(app, 'GET', '/api/task-types', {}, ({ t }) => t.q('select task_type, title, adhoc, estimate_minutes from task_templates order by adhoc desc, title'));
  route(app, 'POST', '/api/tasks', {
    roles: OFFICE,
    body: z.object({
      entity_id: uuid, task_type: text(60), title: text(200), reason: text(500), origin: z.enum(['client_request', 'internal']),
      due_on: dayString, assigned_to: uuid, reviewer_id: blank(uuid), signer_id: blank(uuid), estimate_minutes: z.number().int().min(0).max(100000).nullish(), priority: z.number().int().min(0).max(2).default(0),
    }),
  }, async ({ t, body, user }) => {
    const e = found(await t.one('select id, client_group_id, entity_type from entities where id=$1', [body.entity_id]), 'Client entity not found');
    const tpl = found(await t.one('select * from task_templates where task_type=$1', [body.task_type]), 'Unknown type of work');
    if (tpl.requires_signer && !body.signer_id) fail(422, 'This work needs a signing partner');
    if (body.reviewer_id === body.assigned_to) fail(422, 'The reviewer has to be someone other than the owner');
    const id = randomUUID();
    await t.insert('tasks', {
      id, client_group_id: e.client_group_id, entity_id: e.id, origin: body.origin, adhoc_reason: body.reason, task_type: body.task_type, title: body.title,
      assigned_to: body.assigned_to, reviewer_id: body.reviewer_id, signer_id: body.signer_id, due_on: body.due_on, priority: body.priority,
      estimate_minutes: body.estimate_minutes ?? tpl.estimate_minutes, requires_udin: tpl.requires_udin, requires_dsc: tpl.requires_dsc,
      needs_verification: tpl.needs_verification, requires_filing: !!tpl.ack_type, created_by: user.id,
    });
    await t.insertMany('checklist_items', checklistRows(tpl.checklist, id, e.client_group_id, e.entity_type));
    return { id, warning: await capacityWarning(t, body.assigned_to) };
  });

  // ---- assignment, one or many at once
  route(app, 'POST', '/api/tasks/assign', {
    roles: OFFICE,
    partial: true,
    body: z.object({ ids: z.array(uuid).min(1).max(500), assigned_to: uuid.optional(), reviewer_id: blank(uuid).optional(), signer_id: blank(uuid).optional(), due_on: dayString.optional(), priority: z.number().int().min(0).max(2).optional() }),
  }, async ({ t, body }) => {
    const tasks = await t.q('select * from tasks where id = any($1) for update', [body.ids]);
    if (tasks.length !== new Set(body.ids).size) fail(404, 'Some of these tasks were not found');
    for (const k of tasks) {
      if (['filed', 'verified', 'closed', 'cancelled'].includes(k.status)) fail(409, `"${k.title}" is already finished`);
      const patch: Record<string, unknown> = { assigned_to: body.assigned_to, reviewer_id: body.reviewer_id, signer_id: body.signer_id, due_on: body.due_on, priority: body.priority };
      if (body.due_on && k.statutory_due && body.due_on > k.statutory_due) fail(422, 'The internal date cannot be after the statutory date');
      const owner = body.assigned_to ?? k.assigned_to;
      const reviewer = body.reviewer_id === undefined ? k.reviewer_id : body.reviewer_id;
      if (owner === reviewer) {
        // Handing work to its own reviewer: the client's partner reviews instead, unless that is also the owner.
        if (body.reviewer_id !== undefined) fail(422, 'The reviewer has to be someone other than the owner');
        const g = (await t.one('select primary_partner_id from client_groups where id=$1', [k.client_group_id]))!;
        patch.reviewer_id = g.primary_partner_id === owner ? null : g.primary_partner_id;
      }
      await t.update('tasks', k.id, patch);
    }
    return { assigned: tasks.length, warning: body.assigned_to ? await capacityWarning(t, body.assigned_to) : null };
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
      if (!has(user, 'principal', 'partner', 'manager')) fail(403, 'Ask your manager to cancel this');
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
    if (body.to === 'waived' && !has(user, 'principal', 'partner', 'manager')) fail(403, 'Only a manager or partner can waive a document');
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
      if (!has(user, 'principal', 'partner')) fail(403, 'Only a partner can record that review was skipped');
    } else if (named ? named !== user.id && !has(user, 'principal') : !has(user, 'principal', 'partner', 'manager')) {
      fail(403, k.review_stage === 'sign' ? 'This is waiting for the signing partner' : 'This is waiting for someone else to review');
    }
    await t.insert('review_events', { id: randomUUID(), client_group_id: k.client_group_id, task_id: k.id, version: k.current_version, stage: k.review_stage, reviewer_id: user.id,
      action: body.action, comments: body.comments || null, shown: body.shown });
    if (body.action === 'returned') await setStatus(t, k, 'in_progress');
    else if (k.review_stage === 'review' && k.signer_id && k.signer_id !== user.id) await setStatus(t, k, 'in_review', { review_stage: 'sign' });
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
  route(app, 'POST', '/api/tasks/:id/reopen', { roles: ['principal', 'partner', 'manager'], body: z.object({ cause: z.enum(['defect_raised', 'notice_received', 'recorded_in_error']), note: text(500) }) }, async ({ t, params, body }) => {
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
    await t.insert('client_actions', { id: randomUUID(), client_group_id: k.client_group_id, task_id: k.id, kind: body.kind, contact_id: body.contact_id, requested_by: user.id, note: body.note, escalate_at: new Date(Date.now() + body.hours * 3600_000) });
  });
  route(app, 'POST', '/api/client-actions/:id', { body: z.object({ status: z.enum(['done', 'failed']) }) }, async ({ t, params, body, user }) => {
    if (!(await t.run(`update client_actions set status=$2, completed_by=$3, completed_at=now() where id=$1 and status='requested'`, [params.id, body.status, user.id]))) throw new AppError(404, 'Request not found');
  });
}

async function capacityWarning(t: Tx, userId: string): Promise<string | null> {
  const l = await t.one('select l.*, u.name from app_staff_load() l join users u on u.id = l.user_id where l.user_id=$1', [userId]);
  if (!l?.over_capacity) return null;
  return `${l.name} now has ${Math.round(l.minutes_7d / 60)} hours due in the next seven days against a capacity of ${Math.round(l.capacity / 60)}.`;
}
