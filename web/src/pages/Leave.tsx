import { Link } from 'wouter';
import { send, useData } from '../api.ts';
import { day, plural } from '../format.ts';
import { ActionButton, Empty, Form, Input, Loading, Page, Person, Popup, Section, useMe } from '../ui.tsx';

export function Leave() {
  const r = useData('/api/leave');
  const { user, today } = useMe();
  if (!r.data) return <Page title="Leave"><Loading of={r} /></Page>;
  const { rows, decides } = r.data;
  const admin = user.roles.includes('principal');
  const set = (id: string, status: string) => () => send('POST', `/api/leave/${id}`, { status });
  const span = (l: any) => (l.from_day === l.to_day ? day(l.from_day, true) : `${day(l.from_day)} to ${day(l.to_day, true)}`);
  const list = (items: any[]) => <ul className="plain-list panel">{items.map((l) => { const mine = l.user_id === user.id; return <li key={l.id} className="between"><div><b>{mine ? 'You' : l.name}</b>, {span(l)}{l.reason && <span className="muted">. {l.reason}</span>}
    <div className="small">{l.status === 'asked' ? <span className="chip wait">Waiting for an answer</span> : l.status === 'approved' ? <span className="chip done">Agreed{l.decided_by && ` by ${l.decided_by}`}</span> : <span className="chip">{l.status === 'refused' ? 'Turned down' : 'Cancelled'}</span>} {l.due > 0 && ['asked', 'approved'].includes(l.status) && <Link href={`/work?assignee=${l.user_id}`} className="wait-text">{plural(l.due, 'piece')} of work due in these days</Link>}</div></div>
    <span className="row">{l.status === 'asked' && decides && (!mine || admin) && <><ActionButton kind="main" run={set(l.id, 'approved')} done="Agreed">Agree</ActionButton><ActionButton run={set(l.id, 'refused')} done="Turned down">Turn down</ActionButton></>}{['asked', 'approved'].includes(l.status) && l.to_day >= today && (mine || (decides && l.status === 'approved')) && <ActionButton kind="quiet" run={set(l.id, 'cancelled')} done="Cancelled">Cancel</ActionButton>}</span></li>; })}</ul>;
  const waiting = rows.filter((l: any) => l.status === 'asked');
  const ahead = rows.filter((l: any) => l.status === 'approved' && l.to_day >= today);
  const rest = rows.filter((l: any) => !waiting.includes(l) && !ahead.includes(l));
  return <Page title="Leave" note="Days away are taken off a person's week, so new work does not land on someone who is not there."
    actions={<Popup kind="main" label={decides ? 'Add leave' : 'Ask for leave'} title={decides ? 'Add leave' : 'Ask for leave'}>{(close) => <Form submit={decides ? 'Save' : 'Ask'} after={close} done={(x) => (x.status === 'approved' ? 'Added' : 'Sent. You will get a notice when it is answered.')} onSave={(v) => send('POST', '/api/leave', v)}>{decides && <Person label="Who" name="user_id" defaultValue={user.id} required />}<div className="cols"><Input label="First day" name="from_day" type="date" min={today} defaultValue={today} required /><Input label="Last day" name="to_day" type="date" min={today} defaultValue={today} required /></div><Input label="Reason" name="reason" hint="Optional. Seen by you and by the people who agree to leave." /></Form>}</Popup>}>
    {waiting.length > 0 && <Section title="Asked for">{list(waiting)}</Section>}
    <Section title="Coming up">{ahead.length ? list(ahead) : <Empty>Nobody is away.</Empty>}</Section>
    {rest.length > 0 && <Section title="Past and closed">{list(rest)}</Section>}
  </Page>;
}
