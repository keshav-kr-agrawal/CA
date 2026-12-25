import { useState } from 'react';
import { Link } from 'wouter';
import { call, send, useData } from '../api.ts';
import { day, period, plural, time } from '../format.ts';
import { act, Button, Empty, Loading, Page } from '../ui.tsx';

const work = (n: any) => (n.title ? <><Link href={`/t/${n.task_id}`}>{n.title}{n.period_key && `, ${period(n.period_key)}`}</Link> for {n.entity_name}</> : 'work you can no longer see');
function line(n: any) {
  const who = n.actor ?? 'The system';
  switch (n.kind) {
    case 'assigned': return <>{who} gave you {work(n)}.</>;
    case 'assigned_many': return <>{who} gave you {plural(n.detail.n, 'piece')} of work. <Link href="/mine">See your list</Link></>;
    case 'to_review': return <>{who} is waiting for you to look at {work(n)}.</>;
    case 'returned': return <>{who} sent back {work(n)}.</>;
    case 'approved': return <>{who} approved {work(n)}.</>;
    case 'comment': return <>{who} {n.mentioned ? 'asked you about' : 'wrote on'} {work(n)}.{n.comment && <div className="message">{n.comment}</div>}</>;
    case 'client_sent': return <>The client sent documents for {work(n)}.</>;
    case 'client_answer': return <>{n.detail.answer === 'approved' ? 'The client approved the figures of' : 'The client asked for changes to'} {work(n)}.</>;
    case 'leave_asked': return <>{who} asked for leave, {day(n.detail.from)} to {day(n.detail.to)}. <Link href="/leave">Answer</Link></>;
    case 'leave_decided': return <>{who} {n.detail.status === 'approved' ? 'agreed to' : n.detail.status === 'refused' ? 'turned down' : 'cancelled'} your leave, {day(n.detail.from)} to {day(n.detail.to)}. <Link href="/leave">See leave</Link></>;
    default: return <>{n.detail.says}{n.detail.ip && <span className="muted"> From {n.detail.ip}.</span>} {n.task_id && work(n)}</>;
  }
}
export function Notices() {
  const [older, setOlder] = useState<any[]>([]);
  const r = useData('/api/notifications');
  if (!r.data) return <Page title="Notices"><Loading of={r} /></Page>;
  const rows = [...r.data.rows, ...older];
  const more = async () => { const x = await call('GET', `/api/notifications?before=${encodeURIComponent(rows.at(-1).created_at)}`); setOlder([...older, ...x.rows]); if (!x.rows.length) throw new Error('That is everything.'); };
  return <Page title="Notices" note="What others did that concerns you." actions={r.data.unread > 0 && <Button onClick={() => void act(() => send('POST', '/api/notifications/read', {}), 'All marked as read')}>Mark all as read</Button>}>
    {rows.length ? <ul className="plain-list panel notices">{rows.map((n: any) => <li key={n.id} className={n.read_at ? '' : 'new'}><div>{line(n)}</div><span className="small muted">{time(n.created_at)}{!n.read_at && <> · <button className="link" onClick={() => void act(() => send('POST', '/api/notifications/read', { ids: [n.id] }))}>Mark as read</button></>}</span></li>)}</ul> : <Empty>Nothing yet. You will see here when work is given to you, sent back, or commented on.</Empty>}
    {rows.length >= 40 && <p><Button onClick={() => void act(more)}>Older</Button></p>}
  </Page>;
}
