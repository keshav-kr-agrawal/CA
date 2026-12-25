import { z } from 'zod';
import type { Tx } from '../db.ts';
import { dayString, onlyMine, uuid, type User } from '../http.ts';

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
  client_late: `w.is_open and w.task_id in (select a.task_id from client_actions a where a.status = 'requested' and a.escalate_at < now())`,
  staff_word: `w.filing_basis = 'staff'`,
  done: 'not w.is_open',
  all: 'true',
} as const;
export type Slice = keyof typeof SLICES;
export const WAITING_ON_ME = `(w.status = 'in_review' and ((w.review_stage = 'review' and w.reviewer_id = $U) or (w.review_stage = 'sign' and w.signer_id = $U)))`;

/** Where a piece of work stands. Every piece is in exactly one, so the columns of the status board add up to its total. */
export const STAGES = {
  held: 'w.is_open and w.task_id is null',
  not_started: `w.status = 'not_started' and w.task_id is not null`,
  in_progress: `w.status = 'in_progress'`,
  blocked: `w.status = 'blocked'`,
  in_review: `w.status = 'in_review' and w.review_stage = 'review'`,
  to_sign: `w.status = 'in_review' and w.review_stage = 'sign'`,
  approved: `w.status = 'approved'`,
  unverified: `w.status = 'filed' and w.verification_status is not distinct from 'pending'`,
  done: `(w.status in ('verified','closed') or (w.status = 'filed' and w.verification_status is distinct from 'pending'))`,
} as const;
export type Stage = keyof typeof STAGES;

const NOBODY = 'none';
const flag = z.enum(['1']).optional();
export const workFilter = z.object({
  slice: z.enum(Object.keys(SLICES) as [Slice, ...Slice[]]).default('open'), stage: z.enum(Object.keys(STAGES) as [Stage, ...Stage[]]).optional(),
  mine: flag, waiting: flag, risk: flag,
  assignee: z.union([uuid, z.literal(NOBODY)]).optional(), partner: uuid.optional(), manager: uuid.optional(), group: uuid.optional(), entity: uuid.optional(),
  type: z.string().max(60).optional(), q: z.string().trim().max(100).optional(), day: dayString.optional(), from: dayString.optional(), to: dayString.optional(),
});
export type WorkFilter = z.output<typeof workFilter>;
/** `cut`: the search matched more names than it returns, so nothing may be changed in bulk by it. */
export interface Where { sql: string; params: unknown[]; bind: (v: unknown) => string; cut: boolean }
const MOST = 20_000;

const like = (q: string) => `%${q.trim().replace(/[%_\\]/g, '\\$&')}%`;

export async function workWhere(t: Tx, user: User, f: WorkFilter): Promise<Where> {
  const params: unknown[] = [];
  let cut = false;
  const bind = (v: unknown) => `$${params.push(v)}`;
  const where: string[] = [onlyMine(user, 'w.client_group_id'), SLICES[f.slice]];
  if (f.stage) where.push(STAGES[f.stage]);
  if (f.mine) where.push(`w.assigned_to = ${bind(user.id)}`);
  if (f.waiting) where.push(WAITING_ON_ME.replaceAll('$U', bind(user.id)));
  if (f.assignee) where.push(f.assignee === NOBODY ? 'w.assigned_to is null' : `w.assigned_to = ${bind(f.assignee)}`);
  if (f.partner) where.push(`w.client_group_id in (select id from client_groups where primary_partner_id = ${bind(f.partner)})`);
  if (f.manager) where.push(`w.client_group_id in (select id from client_groups where primary_manager_id = ${bind(f.manager)})`);
  if (f.group) where.push(`w.client_group_id = ${bind(f.group)}`);
  if (f.entity) where.push(`w.entity_id = ${bind(f.entity)}`);
  if (f.type) where.push(`w.task_type = ${bind(f.type)}`);
  if (f.day) where.push(`w.statutory_due = ${bind(f.day)}`);
  if (f.from) where.push(`w.statutory_due >= ${bind(f.from)}`);
  if (f.to) where.push(`w.statutory_due <= ${bind(f.to)}`);
  if (f.risk) where.push('w.at_risk');
  if (f.q) {
    // Names, PAN and GSTIN go through the search index; whatever is not a client is looked for in the title of the work.
    const found = await t.q('select entity_id from app_search($1, $2)', [f.q, MOST]);
    cut = found.length === MOST;
    const hits = [...new Set(found.map((r) => r.entity_id).filter(Boolean))];
    where.push(hits.length ? `(w.entity_id = any(${bind(hits)}) or w.title ilike ${bind(like(f.q))})` : `w.title ilike ${bind(like(f.q))}`);
  }
  return { sql: where.join(' and '), params, bind, cut };
}

export const clientFilter = z.object({
  q: z.string().trim().max(100).optional(), status: z.enum(['active', 'dormant', 'exited']).default('active'),
  partner: uuid.optional(), manager: uuid.optional(), preparer: z.union([uuid, z.literal(NOBODY)]).optional(), risk: flag,
});
export type ClientFilter = z.output<typeof clientFilter>;

export async function clientWhere(t: Tx, user: User, f: ClientFilter): Promise<Where> {
  const params: unknown[] = [];
  let cut = false;
  const bind = (v: unknown) => `$${params.push(v)}`;
  const where: string[] = [onlyMine(user, 'g.id'), `g.status = ${bind(f.status)}`];
  if (f.q) {
    const found = await t.q('select client_group_id from app_search($1, $2)', [f.q, MOST]);
    cut = found.length === MOST;
    const hits = [...new Set(found.map((r) => r.client_group_id))];
    where.push(`g.id = any(${bind(hits)})`);
  }
  if (f.partner) where.push(`g.primary_partner_id = ${bind(f.partner)}`);
  if (f.manager) where.push(`g.primary_manager_id = ${bind(f.manager)}`);
  if (f.preparer) where.push(f.preparer === NOBODY ? 'g.default_preparer_id is null' : `g.default_preparer_id = ${bind(f.preparer)}`);
  if (f.risk) where.push('g.id in (select client_group_id from work_items where at_risk)');
  return { sql: where.join(' and '), params, bind, cut };
}
