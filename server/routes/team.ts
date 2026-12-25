import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Tx } from '../db.ts';
import { fail, found } from '../errors.ts';
import { activeStaff, blank, can, dayString, has, route, text, uuid } from '../http.ts';
import { admins, tell } from '../tell.ts';

export const comments = (t: Tx, taskId: string) => t.q(`select c.id, c.body, c.created_at, c.user_id, u.name, array(select x.name from users x where x.id = any(c.mentions) order by x.name) mentions
    from task_comments c join users u on u.id = c.user_id where task_id=$1 order by c.created_at`, [taskId]);

const said = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
/** What to tell someone who is about to give work to a person who is, or soon will be, away. */
export async function awayNote(t: Tx, userId: string, name?: string): Promise<string | null> {
  const l = await t.one(`select from_day, to_day from staff_leave where user_id=$1 and status='approved' and to_day >= app_today() and from_day <= app_today() + 14 order by from_day limit 1`, [userId]);
  return l ? `${name ?? 'This person'} is away ${l.from_day === l.to_day ? `on ${said(l.from_day)}` : `from ${said(l.from_day)} to ${said(l.to_day)}`}.` : null;
}

export function teamRoutes(app: FastifyInstance): void {
  // ---- talking about a piece of work, next to the work
  route(app, 'POST', '/api/tasks/:id/comments', { body: z.object({ body: text(4000), mentions: z.array(uuid).max(20).default([]) }) }, async ({ t, params, body, user }) => {
    const k = found(await t.one('select id, client_group_id, assigned_to, reviewer_id, signer_id from tasks where id=$1', [params.id]), 'Task not found');
    const mentions = [...new Set(body.mentions)].filter((m) => m !== user.id);
    await activeStaff(t, mentions);
    // Naming someone does not let them in: they have to be able to see the work already.
    for (const m of mentions)
      if (!(await t.asUser(m, () => t.one('select 1 from tasks where id=$1', [k.id])))) fail(422, `${(await t.one('select name from users where id=$1', [m]))!.name} cannot see this work. Assign it to them, or give them access to the client first.`);
    const id = randomUUID();
    await t.insert('task_comments', { id, client_group_id: k.client_group_id, task_id: k.id, user_id: user.id, body: body.body, mentions });
    await tell(t, [k.assigned_to, k.reviewer_id, k.signer_id, ...mentions], 'comment', { task: k.id, detail: { comment: id } });
    return { id };
  });

  // ---- the bell. Names are looked up now, with what this person may see now.
  route(app, 'GET', '/api/notifications', { query: z.object({ before: z.iso.datetime({ offset: true }).optional() }) }, async ({ t, user, query }) => ({
    unread: (await t.one('select count(*)::int n from (select 1 from notifications where user_id=$1 and read_at is null limit 100) x', [user.id]))!.n,
    rows: await t.q(`select n.id, n.kind, n.task_id, n.detail - 'comment' detail, n.created_at, n.read_at, a.name actor, w.title, w.period_key, w.entity_name, left(c.body, 200) comment, n.user_id = any(c.mentions) mentioned
        from (select * from notifications where user_id=$1 and ($2::timestamptz is null or created_at < $2) order by created_at desc limit 40) n
        left join users a on a.id = n.actor_id left join work_items w on w.task_id = n.task_id left join task_comments c on c.id = (n.detail ->> 'comment')::uuid
       order by n.created_at desc`, [user.id, query.before ?? null]),
  }));
  route(app, 'GET', '/api/notifications/count', {}, ({ t, user }) => t.one('select count(*)::int n from (select 1 from notifications where user_id=$1 and read_at is null limit 100) x', [user.id]));
  route(app, 'POST', '/api/notifications/read', { body: z.object({ ids: z.array(uuid).max(200).optional(), task: uuid.optional() }) }, async ({ t, user, body }) => {
    await t.q('update notifications set read_at=now() where user_id=$1 and read_at is null and ($2::uuid[] is null or id = any($2)) and ($3::uuid is null or task_id=$3)', [user.id, body.ids ?? null, body.task ?? null]);
  });

  // ---- leave
  route(app, 'GET', '/api/leave', {}, async ({ t, user }) => {
    const decides = can(user, 'assign_work');
    return {
      decides, rows: await t.q(`select l.id, l.user_id, u.name, l.from_day, l.to_day, l.status, l.created_at, d.name decided_by, case when l.user_id=$1 or $2 then l.reason end reason,
          case when $2 then (select count(*)::int from work w where w.assigned_to = l.user_id and w.is_open and w.due_on between l.from_day and l.to_day) end due
        from staff_leave l join users u on u.id = l.user_id left join users d on d.id = l.decided_by
       where u.status='active' and l.to_day >= app_today() - 30 and (l.user_id=$1 or l.status in ('asked','approved')) order by l.from_day, u.name limit 500`, [user.id, decides]),
    };
  });
  route(app, 'POST', '/api/leave', { body: z.object({ user_id: blank(uuid), from_day: dayString, to_day: dayString, reason: blank(text(300)) }) }, async ({ t, body, user }) => {
    const who = body.user_id ?? user.id;
    if (who !== user.id && !can(user, 'assign_work')) fail(403, 'You can only ask for your own leave');
    await activeStaff(t, [who]);
    if (body.to_day < body.from_day) fail(422, 'The last day is before the first day');
    if (body.to_day < (await t.today())) fail(422, 'These days have already passed');
    if (Date.parse(body.to_day) - Date.parse(body.from_day) > 366 * 86400_000) fail(422, 'Leave can be up to a year at a time');
    if (await t.one(`select 1 from staff_leave where user_id=$1 and status in ('asked','approved') and from_day <= $3 and to_day >= $2`, [who, body.from_day, body.to_day])) fail(409, 'Some of these days are already on the list');
    const agreed = has(user, 'principal') || who !== user.id;
    await t.insert('staff_leave', { id: randomUUID(), user_id: who, from_day: body.from_day, to_day: body.to_day, reason: body.reason, status: agreed ? 'approved' : 'asked', decided_by: agreed ? user.id : null, decided_at: agreed ? new Date() : null });
    if (!agreed) await tell(t, await admins(t), 'leave_asked', { detail: { from: body.from_day, to: body.to_day } });
    else await tell(t, [who], 'leave_decided', { detail: { from: body.from_day, to: body.to_day, status: 'approved' } });
    return { status: agreed ? 'approved' : 'asked' };
  });
  route(app, 'POST', '/api/leave/:id', { body: z.object({ status: z.enum(['approved', 'refused', 'cancelled']) }) }, async ({ t, params, body, user }) => {
    const l = found(await t.one('select * from staff_leave where id=$1 for update', [params.id]), 'Leave not found');
    const mine = l.user_id === user.id;
    if (!['asked', 'approved'].includes(l.status) || (body.status === 'approved' && l.status !== 'asked')) fail(409, 'This has already been decided');
    if (body.status === 'cancelled' ? !mine && !can(user, 'assign_work') : mine ? !has(user, 'principal') : !can(user, 'assign_work')) fail(403, mine ? 'Someone else has to agree to your leave' : 'Your role does not allow this');
    await t.update('staff_leave', l.id, { status: body.status, decided_by: user.id, decided_at: new Date() });
    await tell(t, [l.user_id], 'leave_decided', { detail: { from: l.from_day, to: l.to_day, status: body.status } });
  });
}
