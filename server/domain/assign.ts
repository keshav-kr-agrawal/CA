import type { Tx } from '../db.ts';
import { fail } from '../errors.ts';
import { tell } from '../tell.ts';

export interface AssignPatch { assigned_to?: string; reviewer_id?: string | null; signer_id?: string | null; due_on?: string; priority?: number }

/**
 * Assigns any number of tasks in one statement. Returns how many changed.
 * With `strict`, one finished or missing task stops the whole action; without it those are left out.
 */
export async function assignTasks(t: Tx, ids: string[], p: AssignPatch, strict: boolean): Promise<number> {
  const tasks = await t.q('select id, title, status, statutory_due, assigned_to, reviewer_id, client_group_id from tasks where id = any($1) order by id for update', [ids]);
  if (strict && tasks.length !== new Set(ids).size) fail(404, 'Some of these tasks were not found');
  const open = tasks.filter((k) => !['filed', 'verified', 'closed', 'cancelled'].includes(k.status));
  const over = tasks.find((k) => !open.includes(k));
  if (strict && over) fail(409, `"${over.title}" is already finished`);
  const fits = open.filter((k) => !(p.due_on && k.statutory_due && p.due_on > k.statutory_due));
  if (strict && fits.length < open.length) fail(422, 'The internal date cannot be after the statutory date');
  if (p.reviewer_id && fits.some((k) => (p.assigned_to ?? k.assigned_to) === p.reviewer_id)) fail(422, 'The reviewer has to be someone other than the owner');
  const people = [p.assigned_to, p.reviewer_id, p.signer_id].filter(Boolean);
  if (people.length) {
    const blocked = await t.one(`select u.name, g.name client from access_grants a join users u on u.id = a.user_id join client_groups g on g.id = a.client_group_id
        where a.user_id = any($1) and a.client_group_id = any($2) and a.mode='deny' and a.revoked_at is null and (a.expires_at is null or a.expires_at > now()) limit 1`, [people, fits.map((k) => k.client_group_id)]);
    if (blocked) fail(409, `${blocked.name} is blocked from ${blocked.client}, so cannot be given its work`);
  }
  // Handing work to its own reviewer: the client's partner reviews instead, unless that is also the owner.
  const n = await t.run(`update tasks k set assigned_to = coalesce($2::uuid, k.assigned_to), signer_id = case when $5::boolean then $6::uuid else k.signer_id end,
      due_on = coalesce($7::date, k.due_on), priority = coalesce($8::int, k.priority),
      reviewer_id = case when $3::boolean then $4::uuid when k.reviewer_id = coalesce($2::uuid, k.assigned_to) then nullif(g.primary_partner_id, k.reviewer_id) else k.reviewer_id end
    from client_groups g where g.id = k.client_group_id and k.id = any($1::uuid[])`,
    [fits.map((k) => k.id), p.assigned_to ?? null, p.reviewer_id !== undefined, p.reviewer_id ?? null, p.signer_id !== undefined, p.signer_id ?? null, p.due_on ?? null, p.priority ?? null]);
  // One piece of work is named; more are counted. Work given out in the background is counted once, when it is all done.
  const given = p.assigned_to ? fits.filter((k) => k.assigned_to !== p.assigned_to) : [];
  if (strict && given.length) await tell(t, [p.assigned_to], given.length === 1 ? 'assigned' : 'assigned_many', given.length === 1 ? { task: given[0]!.id } : { detail: { n: given.length } });
  return n;
}
