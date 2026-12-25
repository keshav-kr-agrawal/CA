import { useState } from 'react';
import { send, useData } from '../api.ts';
import { day, ENTITY, FLAG, period, plural, SERVICE, STATES } from '../format.ts';
import { ActionButton, Button, Check, Dialog, Empty, Form, Input, Loading, Page, Popup, Section, Select, Text, toast, useCan, useMe } from '../ui.tsx';

const M = ['', 'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const ordinal = (n: number) => (n === 31 ? 'last day' : `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`);
/** The rule in a sentence, so the person confirming it can compare it with the notification. */
export function describe(d: any): string {
  const annual = d.frequency === 'annual';
  const at = (o: any) => (annual ? `${o.day === 31 ? 'end of' : o.day} ${M[((3 + o.months - 1) % 12) + 1]}${3 + o.months > 12 ? ' of the following year' : ''}` : `${ordinal(o.day)} of ${o.months === 0 ? "the period's last month" : o.months === 1 ? 'the next month' : `the ${ordinal(o.months)} month after`}`);
  const parts = [`${{ monthly: 'Every month', quarterly: 'Every quarter', half_yearly: 'Every half year', annual: 'Every year' }[d.frequency as string]}, by the ${at(d.due)}`.replace('by the end of', 'by the end of').replace(/by the (\d+ [A-Z])/, 'by $1')];
  for (const [m, o] of Object.entries(d.by_end_month ?? {})) parts.push(`for ${M[Number(m)]}, the ${at(o)}`);
  if (d.from_event) parts.push(`or ${d.from_event.days} days from the AGM when it is recorded`);
  if (d.new_company?.due) parts.push(`for a company’s first year, ${at(d.new_company.due)}`);
  return parts.join('; ');
}
/** "Deducts TDS on salary" becomes "it deducts TDS on salary". */
const fact = (f: string) => { const t = FLAG[f] ?? f; return ({ tax_audit: 'a tax audit applies', transfer_pricing: 'transfer pricing applies', msme_dues: 'it has MSME dues over 45 days', audited_firm_partner: 'they are a partner in an audited firm' } as Record<string, string>)[f] ?? `it ${t[0]!.toLowerCase()}${t.slice(1)}`; };
function who(d: any): string {
  const p = [d.per === 'GSTIN' && `each GSTIN${d.schemes ? ` (${d.schemes.map((s: string) => ({ regular: 'monthly', qrmp: 'QRMP', composition: 'composition' })[s]).join(', ')})` : ''}`, d.per === 'PT' && `each professional tax registration${d.schemes ? ` that files ${({ regular: 'monthly', quarterly: 'every quarter', yearly: 'once a year' } as any)[d.schemes[0]]}` : ''}`, d.entity_types && d.entity_types.map((e: string) => ENTITY[e]).join(', '), d.turnover_bands && `turnover above ${d.turnover_bands[0].startsWith('2') ? 2 : 5} crore`, d.any_flags && `where ${d.any_flags.map(fact).join(', or ')}`, d.flags && `where ${d.flags.map(fact).join(' and ')}`, d.not_flags && `not where ${d.not_flags.map(fact).join(', or ')}`, d.states && (d.states.length > 3 ? `${d.states.length} States` : d.states.join(', ')), d.only_months && 'first two months of a quarter'].filter(Boolean);
  return p.join('; ') || 'Everyone';
}

/** Large firms are done in the background; the bar at the top of the page shows how far it has got. */
const moved = (r: any, said: string) => (r.job ? `${said} The dates are being moved now.` : `${said} ${plural(r.moved, 'date')} moved.`);

export function DueDates() {
  const can = useCan();
  const { today } = useMe();
  const r = useData('/api/rules');
  const [tab, setTab] = useState('rules');
  const [walking, setWalking] = useState(false);
  if (!r.data) return <Page title="Due dates"><Loading of={r} /></Page>;
  const rules = r.data.rules.filter((x: any) => x.latest);
  const waiting = r.data.announced.length;
  const open = rules.filter((x: any) => !x.confirmed_at);
  const old = (code: string) => r.data.rules.filter((x: any) => x.code === code && !x.latest);
  return (
    <Page title="Due dates" note="Every date in the system comes from these rules. They are the firm's own copy: check them, correct them, and record extensions here." actions={can.dates && <Extension rules={rules} today={today} />}>
      {open.length > 0 && <div className="banner between"><span><b>{plural(open.length, 'rule has', 'rules have')} not been confirmed by anyone here.</b> Each comes with the words of the law it was taken from, so checking one takes a few seconds.</span>{can.dates && <Button kind="main" onClick={() => setWalking(true)}>Check them one by one</Button>}</div>}
      {r.data.corrections.length > 0 && can.admin && <Section title="Corrected since you checked"><ul className="plain-list panel">{r.data.corrections.map((c: any) => <li key={c.type} className="between"><span>{c.rules.map((x: any) => <div key={x.code} className="small" style={{ marginBottom: '.5rem' }}><b>{x.name}</b><br />{x.now ? <>Yours: {describe(x.now)}. For: {who(x.now)}<br />Now: </> : 'New: '}{describe(x.starting)}. For: {who(x.starting)}<div className="muted">{x.note}</div></div>)}</span>
        <span className="row"><ActionButton kind="main" run={async () => { const d = await send('POST', '/api/rules/corrections', { type: c.type, take: true }); toast(moved(d, 'Corrected.')); }}>Use this</ActionButton><ActionButton run={() => send('POST', '/api/rules/corrections', { type: c.type, take: false })} done="Yours is kept">Keep ours</ActionButton></span></li>)}</ul></Section>}
      <div className="tabs" role="tablist"><button role="tab" aria-selected={tab === 'rules'} onClick={() => setTab('rules')}>Rules</button><button role="tab" aria-selected={tab === 'ext'} onClick={() => setTab('ext')}>Extensions {r.data.extensions.length || ''}{waiting > 0 && <span className="count">{waiting}</span>}</button><button role="tab" aria-selected={tab === 'hol'} onClick={() => setTab('hol')}>Holidays</button></div>
      {tab === 'rules' && Object.entries(Object.groupBy(rules, (x: any) => x.service) as Record<string, any[]>).map(([s, list]) => <Section key={s} title={SERVICE[s] ?? s}><div className="scroll"><table className="stack"><thead><tr><th>Filing</th><th>When</th><th>Who</th><th>Source</th><th></th></tr></thead><tbody>{list.map((x: any) => (
        <tr key={x.id}><td><b>{x.name}</b>{!x.active && <span className="chip"> Off</span>}<div className="small muted">version {x.version}, from {day(x.effective_from, true)}</div></td><td>{describe(x.definition)}<div className="small muted">Internal: {x.definition.lead_days !== undefined ? `${x.definition.lead_days} days earlier` : "the firm's usual lead"}</div></td><td className="small">{who(x.definition)}</td>
          <td className="small">{x.law ? <details className="law"><summary>{x.law.ref}</summary><Words law={x.law} /></details> : x.source_note}{old(x.code).length > 0 && <details><summary>Earlier versions</summary>{old(x.code).map((o: any) => <p key={o.id}>v{o.version} from {day(o.effective_from, true)}: {describe(o.definition)}</p>)}</details>}</td>
          <td><span className="row">{x.confirmed_at ? <span className="chip done">Confirmed by {x.confirmed_by_name}</span> : can.dates ? <ActionButton run={() => send('POST', `/api/rules/${x.code}/confirm`)} done="Confirmed">Confirm</ActionButton> : <span className="chip word">Not confirmed</span>}{can.admin && <EditRule x={x} today={today} />}</span></td></tr>))}</tbody></table></div></Section>)}
      {tab === 'ext' && waiting > 0 && <Section title="Announced, not recorded here"><ul className="plain-list panel">{r.data.announced.map((x: any) => <li key={x.rule_codes.join() + x.period_key} className="between"><span><b>{x.rule_codes.map((c: string) => rules.find((y: any) => y.code === c)?.name ?? c).join(', ')}</b>, {period(x.period_key)}: moved to {day(x.new_due_date, true)}<div className="small muted">{x.reason}. <a href={x.url} target="_blank" rel="noreferrer">{x.notification_ref}</a></div></span>{can.dates && <ActionButton run={() => send('POST', '/api/extensions', { rule_codes: x.rule_codes.filter((c: string) => rules.some((y: any) => y.code === c)), period_key: x.period_key, new_due_date: x.new_due_date, reason: x.reason, notification_ref: x.notification_ref })} done={(d) => moved(d, 'Recorded.')}>Record it</ActionButton>}</li>)}</ul></Section>}
      {tab === 'ext' && (r.data.extensions.length ? <ul className="plain-list panel">{r.data.extensions.map((x: any) => <li key={x.id} className="between"><span><b>{x.rule_codes.map((c: string) => rules.find((y: any) => y.code === c)?.name ?? c).join(', ')}</b>, {period(x.period_key)}: moved to {day(x.new_due_date, true)}{x.states && ` in ${x.states.join(', ')}`}{x.entity_types && ` for ${x.entity_types.map((e: string) => ENTITY[e]).join(', ')}`}<div className="small muted">{x.reason}. {x.notification_ref}. {x.created_by_name}, {day(x.created_at, true)}. {plural(x.moved, 'filing')} moved.</div></span>{x.revoked_at ? <span className="chip">Undone by {x.revoked_by_name}</span> : can.dates && <Popup label="Undo" title="Undo this extension">{(close) => <Form submit="Undo" kind="danger" after={close} done={(d) => moved(d, 'Undone.')} onSave={(v) => send('POST', `/api/extensions/${x.id}/revoke`, v)}><Input label="Why" name="reason" required /></Form>}</Popup>}</li>)}</ul> : <Empty>No extensions recorded. When a notification moves a date, record it here once and every affected client moves with it.</Empty>)}
      {tab === 'hol' && <Section title="Firm holidays"><p className="note">Internal dates never fall on these days or on the weekly off. Statutory dates do not move for holidays unless a rule says so.</p>{can.admin && <Form submit="Add" done={(d) => moved(d, 'Added.')} onSave={(v) => send('POST', '/api/holidays', v)}><div className="cols"><Input label="Date" name="day" type="date" required /><Input label="Holiday" name="name" required /></div></Form>}<ul className="plain-list">{r.data.holidays.map((h: any) => <li key={h.day} className="between"><span>{day(h.day, true)}: {h.name}</span>{can.admin && <ActionButton kind="quiet" run={() => send('DELETE', `/api/holidays/${h.day}`)}>Remove</ActionButton>}</li>)}</ul></Section>}
      {walking && <Walk rules={open} admin={can.admin} today={today} onClose={() => setWalking(false)} />}
    </Page>
  );
}

const READ: Record<string, [string, string]> = {
  official: ['Read on a government site', 'done'], copy: ['Read in a copy of the law, not on a government site', ''], secondary: ['From guides, not from the law itself', 'wait'], unsettled: ['Not settled. Check this one yourself', 'risk'],
};
/** The law in its own words, how we came by them, and what they leave open. */
function Words({ law }: { law: any }) {
  const [says, tone] = READ[law.level]!;
  return <div className="words">{law.quote && <blockquote>{law.quote}</blockquote>}<p><span className={`chip ${tone}`}>{says}</span> <a href={law.url} target="_blank" rel="noreferrer">Open it</a></p>{law.also && <p>{law.also}</p>}</div>;
}
/** One rule at a time: what we will do, beside what the law says. Reading one line is the whole job. */
function Walk({ rules, admin, today, onClose }: { rules: any[]; admin: boolean; today: string; onClose: () => void }) {
  // The list is fixed when the walk starts; it must not shift under the person as rules are confirmed.
  const [list] = useState(() => [...rules].sort((a, b) => b.open_obligations - a.open_obligations));
  const [at, setAt] = useState(0);
  const [done, setDone] = useState(0);
  const x = list[at];
  const next = () => setAt((n) => n + 1);
  return <Dialog wide title={x ? `${at + 1} of ${list.length}` : 'All seen'} onClose={onClose}>{!x ? <><p className="lead">{done === list.length ? 'Every rule is confirmed.' : `${plural(done, 'rule')} confirmed. ${plural(list.length - done, 'is', 'are')} still open and can be checked any time.`}</p><div className="actions"><Button kind="main" onClick={onClose}>Close</Button></div></> : <div className="walk" key={x.id}>
    <h3>{x.name}</h3>
    <div className="pair"><div><span className="muted">We will use</span><p className="lead">{describe(x.definition)}</p><p className="small">For: {who(x.definition)}. {x.open_obligations > 0 && <>{plural(x.open_obligations, 'open filing')} use it.</>}</p>{x.late && <p className="small muted">If late: {x.late}</p>}</div>
      <div><span className="muted">{x.law?.ref ?? 'Source'}</span>{x.law ? <Words law={x.law} /> : <p>{x.source_note}</p>}</div></div>
    <div className="actions">{admin && <EditRule x={x} today={today} />}<Button onClick={next}>Not sure, skip</Button><ActionButton kind="main" autoFocus run={async () => { await send('POST', `/api/rules/${x.code}/confirm`); setDone((n) => n + 1); next(); }}>Yes, this is right</ActionButton></div></div>}</Dialog>;
}

function EditRule({ x, today }: { x: any; today: string }) {
  const d = x.definition;
  return <Popup label="Change" title={`Change ${x.name}`}>{(close) => <Form submit="Save as a new version" after={close} done={(r) => moved(r, 'Saved.')} onSave={(v) => { const def = { ...d, due: { months: v.months, day: v.day } }; if (v.lead === null) delete def.lead_days; else def.lead_days = v.lead; def.shift_if_holiday = v.shift || undefined; return send('POST', `/api/rules/${x.code}/versions`, { definition: def, effective_from: v.effective_from, source_note: v.source_note, active: v.active }); }}>
    <p className="small muted">Now: {describe(d)}. {x.open_obligations} open filings use this rule. Earlier periods keep the version they had.</p>
    <div className="cols"><Input label="Months after the period ends" name="months" type="number" min={0} max={24} defaultValue={d.due.months} required /><Input label="Day" name="day" type="number" min={1} max={31} defaultValue={d.due.day} required hint="31 means the last day" /><Input label="Internal date, days earlier" name="lead" type="number" min={0} max={180} defaultValue={d.lead_days ?? ''} hint="Empty for the firm's usual" /><Input label="For periods starting on or after" name="effective_from" type="date" defaultValue={`${today.slice(0, 7)}-01`} required /></div>
    {d.by_end_month && <p className="small wait-text">The exception for {Object.keys(d.by_end_month).map((m) => M[Number(m)]).join(', ')} is kept as it is.</p>}
    <Check name="shift" label="Move to the next working day when it falls on a holiday" defaultChecked={!!d.shift_if_holiday} /><Check name="active" label="This rule is in use" defaultChecked={x.active} /><Text label="Source" name="source_note" required hint="The notification, circular or section you checked" /></Form>}</Popup>;
}

function Extension({ rules, today }: { rules: any[]; today: string }) {
  const [codes, setCodes] = useState<string[]>([]);
  const freq = rules.find((r) => r.code === codes[0])?.definition.frequency;
  const y = Number(today.slice(0, 4));
  const fy = (n: number) => `${n}-${String((n + 1) % 100).padStart(2, '0')}`;
  const periods: string[] = !freq ? [] : freq === 'monthly' ? Array.from({ length: 6 }, (_, i) => { const d = new Date(Date.UTC(y, Number(today.slice(5, 7)) - 5 + i, 1)); return d.toISOString().slice(0, 7); }).reverse() : freq === 'annual' ? [fy(y), fy(y - 1), fy(y - 2)] : [y, y - 1].flatMap((n) => (freq === 'quarterly' ? ['Q4', 'Q3', 'Q2', 'Q1'] : ['H2', 'H1']).map((q) => `${fy(n)}-${q}`));
  return <Popup label="Record an extension" title="A due date was extended" kind="main" wide>{(close) => <Form submit="Move the dates" after={() => { close(); setCodes([]); }} done={(r) => moved(r, 'Recorded.')} onSave={(v) => send('POST', '/api/extensions', { rule_codes: codes, period_key: v.period_key, new_due_date: v.new_due_date, reason: v.reason, notification_ref: v.notification_ref, states: v.states, entity_types: v.entity_types })}>
    <div className="field"><span>What was extended</span><span className="checks">{rules.filter((r) => !freq || r.definition.frequency === freq).map((r) => <Check key={r.code} name="" label={r.name} hint={who(r.definition)} checked={codes.includes(r.code)} onChange={(e) => setCodes(e.target.checked ? [...codes, r.code] : codes.filter((c) => c !== r.code))} />)}</span></div>
    <div className="cols"><Select label="For the period" name="period_key" key={freq} options={periods.map((p) => [p, period(p)])} required /><Input label="New date" name="new_due_date" type="date" required /></div><div className="cols"><Input label="Notification or circular number" name="notification_ref" required /><Input label="Reason" name="reason" required /></div>
    <details><summary>Only some States or entity types</summary><h3>States</h3><div className="checks">{STATES.map((s) => <Check key={s} name="states" value={s} data-list="1" label={s} />)}</div><h3>Entity types</h3><div className="checks">{Object.entries(ENTITY).map(([k, l]) => <Check key={k} name="entity_types" value={k} data-list="1" label={l} />)}</div></details></Form>}</Popup>;
}
