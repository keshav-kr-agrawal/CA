import { Link } from 'wouter';
import { useData } from '../api.ts';
import { day, hours, period, plural, relative } from '../format.ts';
import { count, Empty, Load, Loading, Page, Section, useCan, useMe } from '../ui.tsx';

/** Three questions, answered without asking anyone: what is due, what will miss, who is overloaded. */
export function Morning() {
  const { today, user } = useMe();
  const can = useCan();
  const r = useData('/api/morning');
  const m = r.data;
  if (!m) return <Page title="Morning"><Loading of={r} /></Page>;
  const c = m.counts;
  const max = Math.max(1, ...m.days.map((d: any) => d.risk + d.ok));
  const over = m.load.filter((l: any) => l.over_capacity);
  const busy = m.load.filter((l: any) => l.open_tasks > 0);
  const tally = (n: number, label: string, to: string) => <Link href={to} className={n ? '' : 'zero'}><b>{count(n)}</b><span>{label}</span></Link>;
  return (
    <Page title={`Good morning, ${user.name.split(' ')[0]}`} note={new Date(`${today}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}>
      {m.unconfirmedRules > 0 && can.dates && <div className="banner">{plural(m.unconfirmedRules, 'due-date rule has', 'due-date rules have')} not been checked by anyone at the firm. <Link href="/due-dates">Check them against the current notifications</Link> before relying on these dates.</div>}

      <Section title="What is due in the next ten days?">
        <div className="panel">
          <div className="answer"><Link href="/work?slice=due10"><strong>{count(c.due10)}</strong></Link><span>{c.due10 ? <>due by statute. <Link href="/work?slice=due10_ok">{count(c.due10_ok)} on track</Link>, <Link href="/work?slice=due10_risk" className={c.due10_risk ? 'risk-text' : ''}>{count(c.due10_risk)} at risk</Link>.</> : 'Nothing falls due.'}{c.overdue > 0 && <> <Link href="/work?slice=overdue" className="risk-text">{count(c.overdue)} already past the date.</Link></>}</span></div>
          <div className="strip" style={{ marginTop: '.8rem' }}>
            {m.days.map((d: any) => (
              <Link key={d.day} href={`/work?day=${d.day}`} className={d.off ? 'off' : ''} aria-label={`${day(d.day)}: ${d.risk + d.ok} due, ${d.risk} at risk`}>
                <span className="bar">{d.risk > 0 && <i className="risk" style={{ height: `${(d.risk / max) * 100}%` }} />}{d.ok > 0 && <i style={{ height: `${(d.ok / max) * 100}%` }} />}</span>
                <b>{d.risk + d.ok || '–'}</b>
                <small>{d.day === today ? 'Today' : new Date(`${d.day}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', timeZone: 'UTC' })}<br />{Number(d.day.slice(8))}<span className="mon"> {day(d.day).split(' ')[1]}</span></small>
              </Link>
            ))}
          </div>
          <p className="key"><span><i className="risk" />At risk</span><span><i />On track</span></p>
        </div>
      </Section>

      <div className="split">
        <Section title="Which of those will miss?" actions={c.due10_risk + c.overdue > m.risk.length && <Link href="/work?slice=due10_risk">All {count(c.due10_risk)} at risk</Link>}>
          {m.risk.length ? <ul className="plain-list panel">{m.risk.map((w: any) => (
            <li key={w.id}><div className="between"><Link href={w.task_id ? `/t/${w.task_id}` : `/clients/${w.client_group_id}`}><b>{w.group_name}</b>: {w.title}{w.period_key && `, ${period(w.period_key)}`}</Link><span className="nowrap small">{day(w.statutory_due)}, {relative(w.statutory_due, today)}</span></div>
              <p className="small"><span className="risk-text">{w.risk_reasons.join('. ')}</span>{(w.assignee || w.registration) && <span className="muted"> · {[w.assignee, w.registration].filter(Boolean).join(' · ')}</span>}</p></li>
          ))}</ul> : <Empty>Nothing due in the next ten days shows a reason to miss.</Empty>}
        </Section>
        <Section title="Who is overloaded?" actions={<Link href="/team">Team load</Link>}>
          <div className="panel">
            <p>{over.length ? <><span className="risk-text">{over.map((l: any) => l.name).join(', ')}</span> {over.length === 1 ? 'has' : 'have'} more work due this week than time.</> : 'Everyone has room this week.'}</p>
            <ul className="plain-list">{busy.slice(0, 10).map((l: any) => <li key={l.user_id}><div className="between"><Link href={`/work?assignee=${l.user_id}`}>{l.name}</Link><span className="small muted">{hours(l.minutes_7d)} of {hours(l.capacity)}{l.blocked > 0 && `, ${l.blocked} blocked`}</span></div><Load minutes={l.minutes_7d} capacity={l.capacity} /></li>)}</ul>
          </div>
        </Section>
      </div>

      <Section title="Also needs attention">
        <div className="tallies">
          {tally(c.waiting, 'waiting for your review or signature', '/review')}
          {tally(c.held, 'owed but not opened: no letter or authorisation', '/work?slice=held')}
          {tally(c.unverified, 'filed but not verified', '/work?slice=unverified')}
          {tally(c.notices, 'notices in the last 7 days', '/work?slice=notices')}
          {tally(c.blocked, 'blocked', '/work?slice=blocked')}
          {tally(m.documents, 'clients with documents pending over 7 days', '/chase?days=7')}
          {m.fees !== null && tally(m.fees, 'clients with fees overdue beyond 60 days', '/billing?over=60')}
          {tally(c.client_late, 'waiting for a client who has not replied in time', '/work?slice=client_late')}
          {tally(c.staff_word, 'filings with no acknowledgement number', '/work?slice=staff_word')}
        </div>
      </Section>
    </Page>
  );
}
