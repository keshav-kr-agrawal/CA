import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { send, useData, useDebounced } from '../api.ts';
import { day, daysTo, hours, num, period, plural, relative } from '../format.ts';
import { Fragment } from 'react';
import { act, Button, ClientPick, Dialog, Empty, Form, Input, Load, Loading, Page, Pager, Person, Popup, Select, Status, Text, toast, Who, useCan, useMe } from '../ui.tsx';

import { STAGE_NAMES } from './Status.tsx';

const KEYS = ['stage', 'assignee', 'partner', 'manager', 'group', 'type', 'day', 'from', 'to'];
const SLICES: Record<string, string> = {
  open: 'All open work', due10: 'Due in the next ten days', due10_risk: 'Due in ten days, at risk', due10_ok: 'Due in ten days, on track', overdue: 'Missed the statutory date', held: 'Owed but not opened', blocked: 'Blocked', in_review: 'In review',
  unverified: 'Filed but not verified', notices: 'Department notices in the last 7 days', client_late: 'Client has not done their step in time', staff_word: 'Filed, no acknowledgement number', done: 'Finished', all: 'Everything',
};

/** The list is in order of date, so it can be read in stretches instead of as one long run. */
const bucket = (w: any, today: string): string => {
  if (w.statutory_due < today) return 'Missed';
  const n = daysTo(w.due_on, today);
  return n < 0 ? 'Past the internal date' : n === 0 ? 'Due today' : n <= 7 ? 'Next seven days' : n <= 31 ? 'Next 31 days' : 'Later';
};
/** What stands in the way, without repeating what the date and the status beside it already say. */
export function Why({ w }: { w: any }) {
  const said = (w.risk_reasons as string[]).filter((x) => x !== 'Past the due date').map((x) => x.replace(/^(Not opened|Blocked): /, ''));
  if (w.late?.waived) said.push(`No late fee until ${day(w.late.waived)}`);
  else if (w.late?.so_far) said.push(`About ₹${num(w.late.so_far)} in late fees so far`);
  return said.length ? <p className="why">{said.join('. ')}</p> : null;
}

export function WorkList({ waiting }: { waiting?: boolean }) {
  const { today, people } = useMe();
  const can = useCan();
  const params = new URLSearchParams(useSearch());
  const [, nav] = useLocation();
  const [q, setQ] = useState(params.get('q') ?? '');
  const dq = useDebounced(q);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [cursor, setCursor] = useState(0);
  const [assigning, setAssigning] = useState<any[] | null>(null);
  const [assignAll, setAssignAll] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const slice = waiting ? 'in_review' : (params.get('slice') ?? 'open');
  const SIZE = 100;
  const page = Number(params.get('page') ?? 0);
  const filter: Record<string, string> = { slice };
  if (waiting) filter.waiting = '1';
  for (const k of KEYS) if (params.get(k)) filter[k] = params.get(k)!;
  if (dq) filter.q = dq;
  const r = useData(`/api/work?${new URLSearchParams({ ...filter, limit: String(SIZE), offset: String(page * SIZE) })}`);
  const types = useData('/api/task-types').data ?? [];
  const filtered = !!dq || [...params.keys()].length > 0;
  const dated = !['done', 'all', 'staff_word', 'unverified'].includes(slice);
  // What is already missed goes first, whatever its internal date.
  const got: any[] = r.data?.rows ?? [];
  const rows = dated ? [...got.filter((w) => w.statutory_due < today), ...got.filter((w) => w.statutory_due >= today)] : got;
  const set = (k: string, v: string) => { const p = new URLSearchParams(params); v ? p.set(k, v) : p.delete(k); if (k !== 'page') p.delete('page'); if (k === 'slice') p.delete('stage'); nav(`${waiting ? '/review' : '/work'}?${p}`); setSelected(new Set()); setCursor(0); };
  const url = (w: any) => (w.task_id ? `/t/${w.task_id}` : `/clients/${w.client_group_id}`);
  const pickable = (w: any) => w.task_id && w.is_open;
  const chosen = rows.filter((w) => selected.has(w.id));

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]')) return;
      const typing = /^(INPUT|SELECT|TEXTAREA)$/.test((e.target as HTMLElement).tagName) && (e.target as HTMLInputElement).type !== 'checkbox';
      if (typing) { if (e.key === 'Escape') (e.target as HTMLElement).blur(); return; }
      const w = rows[cursor];
      const on: Record<string, () => void> = {
        j: () => setCursor((c) => Math.min(rows.length - 1, c + 1)), k: () => setCursor((c) => Math.max(0, c - 1)), '/': () => search.current?.focus(),
        x: () => w && pickable(w) && toggle(w.id), Enter: () => w && (e.target as HTMLElement).tagName !== 'A' && nav(url(w)),
        a: () => { const list = chosen.length ? chosen : w && pickable(w) ? [w] : []; if (can.assign && list.length) setAssigning(list); },
      };
      if (on[e.key]) { if (e.key !== 'Enter' || (e.target as HTMLElement).tagName !== 'A') e.preventDefault(); on[e.key]!(); }
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  });
  useEffect(() => { document.querySelector('tr.cursor')?.scrollIntoView({ block: 'nearest' }); }, [cursor]);
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });

  return (
    <Page title={waiting ? 'Waiting for me' : 'Work'} note={waiting ? 'Submitted versions that need your review or signature.' : undefined} actions={can.assign && !waiting && <NewWork />}>
      {!waiting && <div className="filters">
        <input ref={search} type="search" placeholder="Client, GSTIN or type of work" aria-label="Search work" value={q} onChange={(e) => { setQ(e.target.value); if (page) set('page', ''); }} />
        <select aria-label="Show" value={slice} onChange={(e) => set('slice', e.target.value)}>{Object.entries(SLICES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <select aria-label="Type" className={params.get('type') ? '' : 'unset'} value={params.get('type') ?? ''} onChange={(e) => set('type', e.target.value)}><option value="">Any type</option>{types.map((t: any) => <option key={t.task_type} value={t.task_type}>{t.title}</option>)}</select>
        {can.office && <select aria-label="Owner" className={params.get('assignee') ? '' : 'unset'} value={params.get('assignee') ?? ''} onChange={(e) => set('assignee', e.target.value)}><option value="">Anyone</option><option value="none">Nobody yet</option>{people.filter((p) => p.status === 'active').map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
        {can.office && <select aria-label="Manager" className={params.get('manager') ? '' : 'unset'} value={params.get('manager') ?? ''} onChange={(e) => set('manager', e.target.value)}><option value="">Every manager</option>{people.filter((p) => p.status === 'active' && p.roles.some((x) => ['manager', 'partner', 'principal'].includes(x))).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
        {params.get('stage') && <Button onClick={() => set('stage', '')}>{STAGE_NAMES[params.get('stage')!]} ×</Button>}
        {params.get('partner') && <Button onClick={() => set('partner', '')}>{people.find((p) => p.id === params.get('partner'))?.name}'s clients ×</Button>}
        {(params.get('from') || params.get('to')) && <Button onClick={() => { const p = new URLSearchParams(params); for (const k of ['from', 'to', 'page']) p.delete(k); nav(`/work?${p}`); }}>Due {day(params.get('from'), true)} to {day(params.get('to'), true)} ×</Button>}
        {params.get('day') && <Button onClick={() => set('day', '')}>Due {day(params.get('day'))} ×</Button>}
        {params.get('group') && <Button onClick={() => set('group', '')}>One client ×</Button>}
      </div>}
      {r.data && <div className="between" style={{ marginBottom: '.6rem', minHeight: '2.2rem' }}><span className="muted">{plural(r.data.total, 'item')}</span>
        {can.assign && (chosen.length ? <span className="row"><Button kind="main" onClick={() => setAssigning(chosen)}>Assign {chosen.length}</Button>{r.data.total > rows.length && slice !== 'done' && !waiting && <Button onClick={() => setAssignAll(true)}>Assign everything that matches</Button>}<Button onClick={() => setSelected(new Set())}>Clear</Button></span> : <span className="small muted hide-phone"><kbd>j</kbd> <kbd>k</kbd> move, <kbd>x</kbd> select, <kbd>a</kbd> assign, <kbd>/</kbd> search</span>)}</div>}
      {!r.data ? <Loading of={r} /> : !rows.length ? <Empty>{waiting ? 'Nothing is waiting for you.' : filtered ? <>Nothing matches. <button className="link" onClick={() => { setQ(''); nav('/work'); }}>Show all open work</button></> : 'No open work. It appears here by itself once a client’s services are recorded.'}</Empty> : (
        <div className="scroll"><table className="stack"><thead><tr>{can.assign && <th className="tick"><input type="checkbox" aria-label="Select all" checked={rows.filter(pickable).length > 0 && rows.filter(pickable).every((w) => selected.has(w.id))} onChange={(e) => setSelected(new Set(e.target.checked ? rows.filter(pickable).map((w) => w.id) : []))} /></th>}<th>Work</th><th>Client</th><th>Internal date</th><th>Due date</th><th>Owner</th><th>Status</th></tr></thead>
          <tbody>{rows.map((w, i) => { const g = dated ? bucket(w, today) : ''; const first = g && (!i || g !== bucket(rows[i - 1], today)); return <Fragment key={w.id}>{first && <tr className="group"><td colSpan={can.assign ? 7 : 6} className={g === 'Missed' ? 'late' : ''}>{g}</td></tr>}
            <tr className={i === cursor && !waiting ? 'cursor' : ''}>
              {can.assign && <td className="tick">{pickable(w) && <input type="checkbox" aria-label={`Select ${w.title} for ${w.group_name}`} checked={selected.has(w.id)} onChange={() => toggle(w.id)} />}</td>}
              <td><Link href={url(w)}>{w.title}</Link> <span className="muted nowrap">{period(w.period_key)}</span>{w.priority > 0 && <span className="chip wait"> Priority</span>}</td>
              <td>{w.entity_name}{w.entity_name !== w.group_name && <span className="muted small"> {w.group_name}</span>}{w.registration && <div className="mono small muted">{w.registration}</div>}</td>
              <td data-l="Internal" className="nowrap">{day(w.due_on)}</td>
              <td data-l="Due" className="nowrap">{day(w.statutory_due)}{w.extended && <span className="chip"> Extended</span>}{w.is_open && <div className={`small ${w.statutory_due < today ? 'risk-text' : 'muted'}`}>{relative(w.statutory_due, today)}</div>}</td>
              <td data-l="Owner">{w.task_id && <Who name={w.assignee} />}</td>
              <td><Status w={w} />{w.is_open && <Why w={w} />}{w.ack_value && <div className="mono small muted">{w.ack_value}</div>}</td>
            </tr></Fragment>; })}</tbody></table></div>
      )}
      {r.data && <Pager page={page} size={SIZE} total={r.data.total} got={rows.length} go={(p) => set('page', p ? String(p) : '')} />}
      {assignAll && <AssignDialog tasks={[]} filter={filter} onClose={() => { setAssignAll(false); setSelected(new Set()); }} />}
      {assigning && <AssignDialog tasks={assigning} onClose={() => { setAssigning(null); setSelected(new Set()); }} />}
    </Page>
  );
}

/** Type a few letters, press Enter. Shows each person's week next to their name. */
export function AssignDialog({ tasks, filter, onClose }: { tasks: any[]; filter?: Record<string, string>; onClose: () => void }) {
  const { people = [] } = useData('/api/load').data ?? {};
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const list = useMemo(() => people.filter((p: any) => p.name.toLowerCase().includes(q.toLowerCase())), [people, q]);
  const minutes = tasks.reduce((s, w) => s + (w.estimate_minutes ?? 0), 0);
  const assign = async (p: any) => {
    if (filter) {
      if (await act(async () => { await send('POST', '/api/work/assign-all', { filter, patch: { assigned_to: p.user_id } }); dispatchEvent(new Event('job-started')); }, `Giving it all to ${p.name}. The bar at the top shows how far it has got.`)) onClose();
      return;
    }
    if (await act(() => send('POST', '/api/tasks/assign', { ids: tasks.map((t) => t.task_id), assigned_to: p.user_id }), (r) => <Assigned person={p.name} tasks={tasks} warning={r.warning} />)) onClose();
  };
  return (
    <Dialog title={filter ? 'Assign every open task that matches' : tasks.length === 1 ? `Assign ${tasks[0].title}` : `Assign ${tasks.length} tasks`} onClose={onClose}>
      <input autoFocus aria-label="Person" placeholder="Type a name" value={q} onChange={(e) => { setQ(e.target.value); setAt(0); }} onKeyDown={(e) => {
        if (e.key === 'ArrowDown') { e.preventDefault(); setAt((a) => Math.min(list.length - 1, a + 1)); } else if (e.key === 'ArrowUp') { e.preventDefault(); setAt((a) => Math.max(0, a - 1)); } else if (e.key === 'Enter' && list[at]) void assign(list[at]);
      }} />
      <div style={{ marginTop: '.5rem' }}>{list.map((p: any, i: number) => <button key={p.user_id} type="button" className={`pick ${i === at ? 'on' : ''}`} onClick={() => assign(p)}><span>{p.name} {p.away && <span className="chip wait">Away {day(p.away.from_day)}{p.away.to_day !== p.away.from_day && ` to ${day(p.away.to_day)}`}</span>}{p.minutes_7d + minutes > p.capacity && <span className="risk-text small"> would be over capacity</span>}</span><Load minutes={p.minutes_7d} capacity={p.capacity} /><span className="small muted n">{hours(p.minutes_7d)}</span></button>)}</div>
    </Dialog>
  );
}
function Assigned({ person, tasks, warning }: { person: string; tasks: any[]; warning: string | null }) {
  // Names the work and the client, and nothing else: this can end up on a lock screen.
  const text = tasks.length === 1 ? `${tasks[0].title} for ${tasks[0].group_name}, due ${day(tasks[0].due_on)}: ${location.origin}/t/${tasks[0].task_id}` : `${tasks.length} tasks assigned to you: ${location.origin}/mine`;
  return <>Assigned to {person}. <a href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer">Tell them on WhatsApp</a>{warning && <p>{warning}</p>}</>;
}

/** Ad hoc work: a client's request or the firm's own decision, with the reason recorded. */
export function NewWork({ groupId }: { groupId?: string }) {
  const types = (useData('/api/task-types').data ?? []).filter((t: any) => t.adhoc);
  const [type, setType] = useState('NOTICE');
  const [, nav] = useLocation();
  const { today, user } = useMe();
  const title = types.find((t: any) => t.task_type === type)?.title;
  return (
    <Popup label="New work" title="New work" kind={groupId ? 'plain' : 'main'}>{(close) => (
      <Form submit="Create" onSave={async (v) => { const r = await send('POST', '/api/tasks', v); if (r.warning) toast(r.warning); close(); nav(`/t/${r.id}`); }}>
        <ClientPick label="Client" name="entity_id" kind="entity" group={groupId} required />
        <div className="cols"><Select label="Type" name="task_type" value={type} onChange={(e) => setType(e.target.value)} options={types.map((t: any) => [t.task_type, t.title])} /><Select label="Where it came from" name="origin" options={{ client_request: 'The client asked, or a notice arrived', internal: 'We decided' }} /></div>
        <Input label="Title" name="title" key={title} defaultValue={title} required maxLength={200} />
        <Text label="Why this is needed" name="reason" required maxLength={500} rows={2} />
        <div className="cols"><Input label="Due" name="due_on" type="date" min={today} required /><Person label="Owner" name="assigned_to" defaultValue={user.id} required /><Person label="Reviewer" name="reviewer_id" approver empty="None" /><Person label="Signing partner" name="signer_id" approver roles={['partner', 'principal']} empty="None" /></div>
      </Form>)}</Popup>
  );
}
