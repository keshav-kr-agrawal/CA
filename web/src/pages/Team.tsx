import { useRef, useState } from 'react';
import { Link } from 'wouter';
import { send, useData } from '../api.ts';
import { day, hours, period, plural } from '../format.ts';
import { act, count, Due, Load, Loading, Page, Status, useCan, useMe } from '../ui.tsx';
import { AssignDialog } from './WorkList.tsx';

export function Team() {
  const load = useData('/api/load?cards=1');
  const can = useCan();
  const { today } = useMe();
  const [over, setOver] = useState('');
  const [assigning, setAssigning] = useState<any>(null);
  const order = useRef<string[]>([]);
  if (!load.data) return <Page title="Team load"><Loading of={load} /></Page>;
  const rows: any[] = load.data.cards;
  const byLoad = [...load.data.people].sort((a: any, b: any) => b.minutes_7d / (b.capacity || 1) - a.minutes_7d / (a.capacity || 1));
  // Heaviest first when the page opens, then fixed: columns must not swap places under someone dragging a card.
  if (!order.current.length) order.current = byLoad.map((p: any) => p.user_id);
  const at = (p: any) => { const i = order.current.indexOf(p.user_id); return i < 0 ? 999 : i; };
  const people = byLoad.sort((a: any, b: any) => at(a) - at(b));
  return (
    <Page title="Team load" note={`${can.assign ? 'Drag work from one person to another, or press Move. ' : ''}The mark on each bar is a full week.`}>
      <div className="board">{people.map((p: any) => {
        const mine = rows.filter((w: any) => w.assigned_to === p.user_id);
        return (
          <div key={p.user_id} className={`lane ${over === p.user_id ? 'over-here' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(p.user_id); }} onDragLeave={() => setOver('')}
            onDrop={(e) => { e.preventDefault(); setOver(''); const id = e.dataTransfer.getData('text/plain'); const w = rows.find((x: any) => x.task_id === id); if (w && w.assigned_to !== p.user_id) void act(() => send('POST', '/api/tasks/assign', { ids: [id], assigned_to: p.user_id }), (r) => r.warning ?? `Moved to ${p.name}`); }}>
            <header><div className="between"><b>{p.name}</b><span className={`small ${p.over_capacity ? 'risk-text' : 'muted'}`}>{hours(p.minutes_7d)} of {hours(p.capacity)}</span></div><Load minutes={p.minutes_7d} capacity={p.capacity} />{p.away && <span className="chip wait">Away {day(p.away.from_day)}{p.away.to_day !== p.away.from_day && ` to ${day(p.away.to_day)}`}</span>}
              <p className="small muted">{plural(p.open_tasks, 'open task')}, {p.due_7d} due in 7 days, {p.blocked} blocked{p.open_tasks > p.visible_tasks && `. ${p.open_tasks - p.visible_tasks} are for clients you cannot see`}</p></header>
            {mine.map((w: any) => <div key={w.id} className="item" draggable={can.assign} onDragStart={(e) => { e.dataTransfer.setData('text/plain', w.task_id); e.dataTransfer.effectAllowed = 'move'; }}><Link href={`/t/${w.task_id}`} draggable={false}>{w.title}</Link>{w.period_key && `, ${period(w.period_key)}`}<div className="small muted">{w.group_name}</div><div className="between small"><span>{w.statutory_due < today ? <Due w={w} today={today} /> : day(w.due_on)} · {hours(w.estimate_minutes)}</span>{w.status === 'blocked' && <Status w={w} />}{can.assign && <button className="link" onClick={() => setAssigning(w)}>Move</button>}</div></div>)}
            {p.visible_tasks > mine.length && <Link href={`/work?assignee=${p.user_id}`}>{count(p.visible_tasks - mine.length)} more</Link>}
          </div>);
      })}</div>
      {assigning && <AssignDialog tasks={[assigning]} onClose={() => setAssigning(null)} />}
    </Page>
  );
}
