import { useState } from 'react';
import { Link } from 'wouter';
import { send, useData } from '../api.ts';
import { day, daysTo, period, plural, relative } from '../format.ts';
import { act, Button, Dialog, Due, Empty, Input, Form, Loading, Page, Status, useMe } from '../ui.tsx';

export const BLOCKERS = ['Waiting for client documents', 'Waiting for OTP or DSC from client', 'Question for my manager', 'Portal is down'];

/** The assistant's list. Every step of ordinary progress is one or two taps from here. */
export function MyWork() {
  const [all, setAll] = useState(false);
  const { today } = useMe();
  const r = useData('/api/work?mine=1&slice=open&limit=300');
  const unverified = useData('/api/work?mine=1&slice=unverified').data?.rows ?? [];
  if (!r.data) return <Page title="My work"><Loading of={r} /></Page>;
  const rows = [...unverified, ...r.data.rows];
  const groups: [string, any[]][] = [
    ['Do now', rows.filter((w) => daysTo(w.due_on, today) <= 0 && w.status !== 'in_review')],
    ['Next seven days', rows.filter((w) => daysTo(w.due_on, today) > 0 && daysTo(w.due_on, today) <= 7 && w.status !== 'in_review')],
    ['Later', rows.filter((w) => daysTo(w.due_on, today) > 7 && w.status !== 'in_review')],
    ['With the reviewer', rows.filter((w) => w.status === 'in_review')],
  ];
  return (
    <Page title="My work" note={rows.length ? `${rows.length} open. Dates are internal, ahead of the statutory ones.` : undefined}>
      {!rows.length && <Empty>Nothing is assigned to you.</Empty>}
      {groups.map(([title, list]) => list.length > 0 && <section key={title}><div className="section-head"><h2>{title} <span className="muted">{list.length}</span></h2></div><div className="cards work-cards">{(title === 'Later' && !all ? list.slice(0, 6) : list).map((w) => <Card key={w.id} w={w} today={today} />)}</div>{title === 'Later' && !all && list.length > 6 && <p><Button onClick={() => setAll(true)}>Show {list.length - 6} more</Button></p>}</section>)}
    </Page>
  );
}

function Card({ w, today }: { w: any; today: string }) {
  const [blocking, set] = useState(false);
  const url = `/t/${w.task_id}`;
  const go = (body: object, done: string) => act(() => send('POST', `/api/tasks/${w.task_id}/progress`, body), done);
  const start = <Button kind="main" onClick={() => go({ to: 'in_progress' }, 'Started')}>{w.status === 'blocked' ? 'Unblocked' : 'Start'}</Button>;
  return (
    <div className="card">
      <div className="between"><h3><Link href={url}>{w.title}{w.period_key && `, ${period(w.period_key)}`}</Link></h3><Status w={w} /></div>
      <p>{w.entity_name}</p>
      <p className="small muted"><span className={daysTo(w.due_on, today) < 0 ? 'late' : ''}>Due {day(w.due_on)}, {relative(w.due_on, today)}</span> · {w.statutory_due < today ? <b><Due w={w} today={today} /></b> : <>statutory {day(w.statutory_due)}</>}{w.docs_missing > 0 && ` · ${plural(w.docs_missing, 'document')} missing`}</p>
      {w.blocked_reason && <p className="risk-text small">{w.blocked_reason}</p>}
      <div className="row">
        {['not_started', 'blocked'].includes(w.status) && start}
        {w.status === 'in_progress' && <Link className="btn main" href={`${url}#submit`}>Ready for review</Link>}
        {w.status === 'approved' && <Link className="btn main" href={`${url}#file`}>{'Record filing'}</Link>}
        {w.status === 'filed' && <Link className="btn main" href={`${url}#file`}>Record verification</Link>}
        {['not_started', 'in_progress', 'approved'].includes(w.status) && <Button onClick={() => set(true)}>Blocked</Button>}
        <Link className="btn plain" href={url}>Open</Link>
      </div>
      {blocking && <BlockDialog id={w.task_id} onClose={() => set(false)} />}
    </div>
  );
}
export function BlockDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const block = async (reason: string) => { if (await act(() => send('POST', `/api/tasks/${id}/progress`, { to: 'blocked', reason }), 'Marked as blocked')) onClose(); };
  return <Dialog title="What is stopping this?" onClose={onClose}><div className="reasons">{BLOCKERS.map((b) => <Button key={b} onClick={() => block(b)}>{b}</Button>)}</div><h3>Something else</h3><Form submit="Mark as blocked" onSave={async (v) => block(v.reason)}><Input label="Reason" name="reason" required maxLength={300} /></Form></Dialog>;
}
