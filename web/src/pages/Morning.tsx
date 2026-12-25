import { CircleCheck, Circle } from 'lucide-react';
import { Link } from 'wouter';
import { send, useData } from '../api.ts';
import { day, hours, period, plural, relative } from '../format.ts';
import { ActionButton, count, Empty, Load, Loading, Page, Section, useCan, useMe } from '../ui.tsx';
import { Why } from './WorkList.tsx';

const greeting = () => { const h = new Date(Date.now() + 330 * 60_000).getUTCHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };
const weekday = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', timeZone: 'UTC' });
const month = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { month: 'short', timeZone: 'UTC' });

/** Three questions, answered without asking anyone: what is due, what will be missed, who is overloaded. */
export function Morning() {
  const { today, user } = useMe();
  const can = useCan();
  const r = useData('/api/morning');
  const m = r.data;
  if (!m) return <Page title="Today"><Loading of={r} /></Page>;
  const c = m.counts;
  const setup = m.setup && <Setup steps={m.setup} rules={m.unconfirmedRules} />;
  const over = m.load.filter((l: any) => l.over_capacity);
  const busy = m.load.filter((l: any) => l.open_tasks > 0);
  const tallies = ([
    [c.waiting, 'waiting for your review or signature', '/review'], [c.held, 'on hold: no signed letter or authorisation', '/work?slice=held'], [c.unverified, 'filed but not verified', '/work?slice=unverified'],
    [c.notices, 'department notices in the last 7 days', '/work?slice=notices'], [c.blocked, 'blocked', '/work?slice=blocked'], [m.documents, 'clients with documents pending over 7 days', '/chase?days=7'],
    ...(m.fees !== null ? [[m.fees, 'clients with fees overdue beyond 60 days', '/billing?over=60']] : []), [c.client_late, 'waiting for a client who has not replied in time', '/work?slice=client_late'], [c.staff_word, 'filings with no acknowledgement number', '/work?slice=staff_word'],
  ] as [number, string, string][]).filter(([n]) => n);
  return (
    <Page title={`${greeting()}, ${user.name.split(' ')[0]}`} note={new Date(`${today}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}>
      {m.setup && !m.setup.clients && setup}
      {m.unconfirmedRules > 0 && (!m.setup || m.setup.clients) && can.dates && <div className="banner">{plural(m.unconfirmedRules, 'due-date rule has', 'due-date rules have')} not been checked by anyone at the firm. <Link href="/due-dates">Check them against the current notifications</Link> before relying on these dates.</div>}

      {m.setup && !m.setup.clients ? <p className="lead">Once your first clients are in, this page shows what is due next, what is at risk, and why.</p> : <>
      <p className="lead">
        {c.overdue > 0 && <><Link href="/work?slice=overdue" className="risk-text">{plural(c.overdue, 'due date has', 'due dates have')} been missed.</Link> </>}
        {c.due10 ? <><Link href="/work?slice=due10">{plural(c.due10, 'filing')}</Link> {c.due10 === 1 ? 'is' : 'are'} due in the next ten days. {c.due10_risk ? <><Link href="/work?slice=due10_risk" className="risk-text">{count(c.due10_risk)} {c.due10_risk === 1 ? 'is' : 'are'} at risk</Link>{c.due10_ok > 0 && <> and <Link href="/work?slice=due10_ok">{count(c.due10_ok)} on track</Link></>}.</> : 'All of them are on track.'}</> : 'Nothing is due in the next ten days.'}
      </p>
      <Dates days={m.days} ahead={m.ahead} today={today} />

      <div className="split">
        <Section title="At risk or missed, and why" actions={c.due10_risk + c.overdue > m.risk.length && <Link href="/work?slice=due10_risk">All {count(c.due10_risk)} at risk</Link>}>
          {m.risk.length ? <ul className="plain-list panel">{m.risk.map((w: any) => (
            <li key={w.id}><div className="between"><span><Link href={w.task_id ? `/t/${w.task_id}` : `/clients/${w.client_group_id}`}>{w.group_name}</Link> <span className="muted">{w.title}{w.period_key && `, ${period(w.period_key)}`}</span></span><span className={`nowrap small ${w.statutory_due < today ? 'risk-text' : ''}`}>{day(w.statutory_due)}, {relative(w.statutory_due, today)}</span></div>
              <Why w={w} />{w.assignee && <p className="why">With {w.assignee}</p>}</li>
          ))}</ul> : <Empty>Nothing due in the next ten days is at risk.</Empty>}
        </Section>
        <div>
          <Section title="Who has too much" actions={<Link href="/team">Team load</Link>}>
            <div className="panel">
              <p>{over.length ? <><b>{over.map((l: any) => l.name).join(', ')}</b> {over.length === 1 ? 'has' : 'have'} more due this week than hours to do it.</> : busy.length ? 'Everyone has room this week.' : 'No work has been given out yet.'}</p>
              {busy.length > 0 && <ul className="plain-list">{busy.slice(0, 8).map((l: any) => <li key={l.user_id}><div className="between"><Link href={`/work?assignee=${l.user_id}`}>{l.name}</Link><span className={`small ${l.over_capacity ? 'risk-text' : 'muted'}`}>{hours(l.minutes_7d)} of {hours(l.capacity)}{l.blocked > 0 && `, ${l.blocked} blocked`}</span></div><Load minutes={l.minutes_7d} capacity={l.capacity} /></li>)}</ul>}
            </div>
          </Section>
          <Section title="Also needs someone">{tallies.length ? <div className="tallies">{tallies.map(([n, label, to]) => <Link key={to} href={to}><b>{count(n)}</b><span>{label}</span></Link>)}</div> : <Empty>Nothing else is waiting.</Empty>}</Section>
        </div>
      </div></>}
      {m.setup?.clients && setup}
    </Page>
  );
}

/** The dates that matter and nothing between them. Up to ten days out we can say what is at risk; beyond that, only what is coming. */
function Dates({ days, ahead, today }: { days: any[]; ahead: any[]; today: string }) {
  const near = days.filter((d) => d.risk + d.ok > 0);
  const shown = [...near, ...ahead].slice(0, 7);
  if (!shown.length) return null;
  return <div className="dates" aria-label="Dates ahead">{shown.map((d, i) => {
    const n = d.n ?? d.risk + d.ok;
    return <Link key={d.day} href={`/work?day=${d.day}`} className={`date ${i === 0 ? 'now' : d.n !== undefined ? 'far' : ''}`} aria-label={`${day(d.day)}: ${n} due${d.risk ? `, ${d.risk} at risk` : ''}`}>
      <span className="num">{Number(d.day.slice(8))}</span><span className="when">{month(d.day)}, {d.day === today ? 'today' : weekday(d.day)}</span>
      <span className="what">{(d.titles ?? []).join(', ')}{d.kinds > 3 && ` and ${d.kinds - 3} more`}</span>
      <span className="sum">{count(n)} due{d.risk > 0 && <span className={i ? 'risk-text' : ''}>, {count(d.risk)} at risk</span>}</span>
      {d.n === undefined && <span className="meter" aria-hidden="true">{d.risk > 0 && <i className="risk" style={{ flex: d.risk }} />}{d.ok > 0 && <i style={{ flex: d.ok }} />}</span>}
    </Link>; })}</div>;
}

function Setup({ steps, rules }: { steps: Record<string, boolean>; rules: number }) {
  const list: [string, string, string, string][] = [
    ['firm', 'Your firm', 'Address, bank details and logo, for invoices', '/settings?tab=firm'], ['people', 'Your people', 'Add CAs, managers and assistants, and what each may see', '/settings?tab=people'],
    ['clients', 'Your clients', 'Bring them in from Excel, or add one', '/import'], ['dates', 'Your due dates', `${plural(rules, 'rule')} to check against the current notifications`, '/due-dates'],
  ];
  const left = list.filter(([k]) => !steps[k]).length;
  return <Section title={`Setting up: ${plural(left, 'step')} left`} actions={<ActionButton kind="quiet" run={() => send('PATCH', '/api/firm', { settings: { setup_done: true } })}>Hide this</ActionButton>}>
    <ol className="steps panel">{list.map(([k, name, what, to]) => <li key={k} className={steps[k] ? 'ok' : ''}>{steps[k] ? <CircleCheck className="i" aria-label="Done" /> : <Circle className="i" aria-label="To do" />}<div>{steps[k] ? <b>{name}</b> : <Link href={to}><b>{name}</b></Link>}{!steps[k] && <p className="small muted">{what}</p>}</div></li>)}</ol></Section>;
}
