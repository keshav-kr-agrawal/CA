import { config } from './config.ts';
import { tx } from './db.ts';
import { canEmail, sendAccountEmail } from './domain/messages.ts';

/** One short email each working morning to everyone who has something to do. Numbers only: nothing about a client leaves by this road. */
export async function morningEmails(firmId: string, stopping: () => boolean, send = sendAccountEmail, able = canEmail()): Promise<number> {
  if (!able) return 0;
  const people = await tx({ firmId, system: true, actor: 'morning email' }, (t) => t.q(`
    with w as materialized (select assigned_to, reviewer_id, signer_id, status, review_stage, due_on, statutory_due from work where status in ('not_started','in_progress','blocked','in_review','approved'))
    select * from (select u.name, u.email,
        (select count(*)::int from w where w.assigned_to = u.id and w.status in ('not_started','in_progress','blocked') and w.due_on < app_today()) late,
        (select count(*)::int from w where w.assigned_to = u.id and w.status in ('not_started','in_progress','blocked') and w.due_on = app_today()) today,
        (select count(*)::int from w where w.assigned_to = u.id and w.status in ('not_started','in_progress','blocked') and w.due_on between app_today() + 1 and app_today() + 7) week,
        (select count(*)::int from w where w.status = 'in_review' and case when w.review_stage = 'sign' then w.signer_id else w.reviewer_id end = u.id) review,
        (select count(*)::int from notifications n where n.user_id = u.id and n.read_at is null) news
      from users u join firms f on f.id = u.firm_id
     where u.status = 'active' and u.digest and u.last_login_at is not null
       and not extract(dow from app_today())::int = any (f.weekend_days) and not exists (select 1 from holidays h where h.day = app_today())
       and not exists (select 1 from staff_leave l where l.user_id = u.id and l.status = 'approved' and app_today() between l.from_day and l.to_day)) x
    where late + today + review + news > 0`));
  let sent = 0;
  for (const p of people) {
    if (stopping()) break;
    const line = (n: number, one: string, many: string) => (n ? `- ${n} ${n === 1 ? one : many}` : '');
    const body = [line(p.late, 'piece of work is past its internal date', 'pieces of work are past their internal dates'), line(p.today, 'is due today', 'are due today'), line(p.week, 'more is due in the next seven days', 'more are due in the next seven days'),
      line(p.review, 'is waiting for you to review or sign', 'are waiting for you to review or sign'), line(p.news, 'new notice', 'new notices')].filter(Boolean).join('\n');
    try {
      await send(p.email, p.late ? `${p.late} late, ${p.today} due today` : p.today ? `${p.today} due today` : 'Your work today', `Dear ${p.name},\n\n${body}\n\nOpen your list: ${config.baseUrl}/\n\nYou can switch this email off under your account.`);
      sent++;
    } catch { /* one bad address must not stop the rest */ }
  }
  return sent;
}
