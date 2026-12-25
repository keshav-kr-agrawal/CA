import { randomUUID } from 'node:crypto';
import type { Tx } from './db.ts';
import { canEmail, sendAccountEmail } from './domain/messages.ts';

export type Kind = 'assigned' | 'assigned_many' | 'to_review' | 'returned' | 'approved' | 'comment' | 'client_answer' | 'client_sent' | 'leave_asked' | 'leave_decided' | 'security';

/**
 * Puts a line under the bell of each person, never of the one who did it. It holds ids, not names: what it is about is looked
 * up when it is read, with what that person may see by then.
 */
export async function tell(t: Tx, people: (string | null | undefined)[], kind: Kind, about: { task?: string | null; detail?: Record<string, unknown> } = {}): Promise<void> {
  const to = [...new Set(people.filter((p): p is string => !!p && p !== t.ctx.userId))];
  if (to.length) await t.insertMany('notifications', to.map((user_id) => ({ id: randomUUID(), user_id, kind, task_id: about.task ?? null, actor_id: t.ctx.userId ?? null, detail: about.detail ?? {} })));
}
export const admins = async (t: Tx): Promise<string[]> => (await t.q(`select id from users where status='active' and 'principal' = any(roles)`)).map((u) => u.id);

/** Something about a person's own sign-in. They hear of it under the bell and by email, so a stranger cannot do it quietly. */
export async function warn(t: Tx, userId: string, what: string, says: string): Promise<void> {
  await t.insert('notifications', { id: randomUUID(), user_id: userId, kind: 'security', detail: { what, says, ip: t.ctx.ip ?? null } });
  const u = await t.one('select name, email from users where id=$1', [userId]);
  if (!u || !canEmail()) return;
  const at = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
  t.later.push(() => sendAccountEmail(u.email, 'About your sign-in', `Dear ${u.name},\n\n${says}\n\nWhen: ${at} (India)${t.ctx.ip ? `\nFrom: ${t.ctx.ip}` : ''}\n\nIf this was you, there is nothing to do. If it was not, choose a new password now and tell an administrator of your firm.`));
}
export const deviceName = (ua: string | undefined): string => `${/Edg\//.exec(ua ?? '') ? 'Edge' : /Firefox\//.exec(ua ?? '') ? 'Firefox' : /Chrome\//.exec(ua ?? '') ? 'Chrome' : /Safari\//.exec(ua ?? '') ? 'Safari' : 'a browser'} on ${/(Android|iPhone|iPad|Windows|Mac OS|Linux)/.exec(ua ?? '')?.[0] ?? 'an unknown device'}`;
