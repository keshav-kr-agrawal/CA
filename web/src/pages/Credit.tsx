import { Fragment, useEffect, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { call, refresh, send, useData, useDebounced } from '../api.ts';
import { day, period, plural, rs, time } from '../format.ts';
import { ActionButton, Button, copy, count, Dialog, Empty, Form, Input, Loading, Mono, Page, Pager, Popup, Section, Status, toast, Uploader, useMe, Who } from '../ui.tsx';

/** In the order a person should look: money that may be lost, then what needs an answer, then what is settled. */
const KIND: [string, string, string][] = [
  ['books_only', 'Supplier has not reported', 'In the purchase register but not in GSTR-2B. Nothing can be claimed until the supplier reports it. These bills are looked for again next month by themselves.'],
  ['differs', 'Differs', 'Both sides have the bill, with different amounts. If you claim it, only what both sides support is counted.'],
  ['likely', 'Probably the same', 'The numbers are written differently, but the supplier and the amounts fit. Look, then claim or leave.'],
  ['portal_only', 'Not in the books', 'Reported by the supplier but not in the purchase register. Ask the client whether the bill is theirs.'],
  ['apart', 'Handle separately', 'Reverse charge, imports, amended documents and the like. They follow their own rules in GSTR-3B.'],
  ['again', 'Matched before', 'Another month has already dealt with these bills. Claiming one again would be a double claim.'],
  ['barred', 'No credit', 'GSTR-2B itself marks these as not available.'],
  ['agree', 'Agrees', 'Same supplier, number and amounts on both sides. Counted unless you leave one out.'],
];
const ASKS = ['agree', 'likely', 'differs', 'portal_only', 'apart'];
const COLUMN: Record<string, string> = { gstin: 'Supplier’s GSTIN', name: 'Supplier’s name', no: 'Bill number', date: 'Bill date', kind: 'Bill or credit note', taxable: 'Taxable value', igst: 'IGST', cgst: 'CGST', sgst: 'SGST or UTGST', cess: 'Cess', total: 'Bill total' };
export const claimed = (s: any): number => s.igst + s.cgst + s.sgst + s.cess;

export function CreditPage({ id }: { id: string }) {
  const [kind, setKind] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const [page, setPage] = useState(0);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [again, setAgain] = useState(false);
  const head = useData(`/api/tasks/${id}/credit`);
  const first = KIND.find(([k]) => head.data?.totals?.some((x: any) => x.result === k))?.[0];
  const shown = kind ?? first ?? null;
  const url = head.data?.check && shown ? `/api/tasks/${id}/credit?${new URLSearchParams({ result: shown, q: dq, offset: String(page * 100) })}` : null;
  const r = useData(url);
  useEffect(() => { setPicked(new Set()); }, [url]);
  if (head.error) return <Page title="Purchases against GSTR-2B"><p>{head.error === 'Task not found' ? 'This work does not exist, or it is no longer yours.' : head.error}</p><p><Link href="/">Back to my work</Link></p></Page>;
  if (!head.data) return <Page title="Purchases against GSTR-2B"><Loading of={head} /></Page>;
  const d = head.data;
  const { task, check, summary: s } = d;
  const lines: any[] = r.data?.lines ?? [];
  const total = (k: string) => d.totals?.find((x: any) => x.result === k);
  const decide = (ids: string[], decision: 'take' | 'leave' | null, note?: string) => send('POST', `/api/tasks/${id}/credit/decide`, { ids, decision, note });
  const says = lines.some((l) => l.reason || l.note || l.settled_in);
  const answerable = d.may_change && shown !== null && ASKS.includes(shown);
  const pick = (k: string) => { setKind(k); setPage(0); setQ(''); };
  return (
    <Page title={`Purchases against GSTR-2B, ${period(task.period_key)}`} note={<><Link href={`/clients/${task.client_group_id}`}>{task.entity}</Link> · <Mono>{task.gstin}</Mono> · <Link href={`/t/${id}`}>{task.title}</Link></>}
      actions={check && <>{d.may_change && <Button onClick={() => setAgain(true)}>Check again</Button>}<a className="btn plain" href={`/api/tasks/${id}/credit.csv`}>Download for Excel</a></>}>
      {!check ? (d.may_change ? <Files d={d} /> : <Empty>No check was made for this return.</Empty>) : <>
        <p className="lead">{rs(claimed(s))} of credit can be claimed so far.{s.missing > 0 ? <> Another <a href="#lines" onClick={() => pick('books_only')}>{rs(s.missing)}</a> cannot, because {plural(s.missing_suppliers, 'supplier has', 'suppliers have')} not reported {plural(s.missing_n, 'bill')}.</> : ' Every bill in the books has been reported by its supplier.'}{s.undecided > 0 && <> {plural(s.undecided, 'line needs', 'lines need')} an answer from you.</>}</p>
        {check.warnings.map((w: string) => <div className="banner" key={w}>{w}</div>)}
        {d.later && <div className="banner"><b>{period(d.later)} was checked before this.</b> This check changed what is left over from {period(task.period_key)}, so run {period(d.later)} again.</div>}
        <div className="split">
          <Section title="Credit that can be claimed"><div className="scroll"><table><thead><tr><th className="n">IGST</th><th className="n">CGST</th><th className="n">SGST</th><th className="n">Cess</th><th className="n">Total</th></tr></thead><tbody><tr><td className="n">{rs(s.igst, 2)}</td><td className="n">{rs(s.cgst, 2)}</td><td className="n">{rs(s.sgst, 2)}</td><td className="n">{rs(s.cess, 2)}</td><td className="n"><b>{rs(claimed(s), 2)}</b></td></tr></tbody></table></div>
            <p className="small muted">This is what both files support, plus what you chose to claim. Blocked credit under section 17(5) and reversals are not worked out here. You decide the final figure.</p></Section>
          <Section title="What was compared"><div className="panel"><dl className="facts"><dt>GSTR-2B</dt><dd>{check.statement}{check.made_on && <span className="muted small"> made {day(check.made_on, true)}</span>}</dd><dt>Purchases</dt><dd>{check.register}</dd><dt>Checked</dt><dd>{check.run_by_name}, {time(check.run_at)}</dd>
            {check.unregistered?.n > 0 && <><dt>No GSTIN</dt><dd>{plural(check.unregistered.n, 'purchase')} worth {rs(check.unregistered.value)}, not compared</dd></>}
            {check.skipped.length > 0 && <><dt>Not read</dt><dd><details><summary className="risk-text">{check.skipped.length >= 200 ? 'More than 200 rows' : plural(check.skipped.length, 'row')}</summary><ul className="small">{check.skipped.map((x: any) => <li key={x.row}>Row {x.row}: {x.why}</li>)}</ul></details></dd></>}
            {d.old.n > 0 && <><dt>Older months</dt><dd>{plural(d.old.n, 'bill')} still not reported, {rs(d.old.amount)} of tax</dd></>}</dl></div></Section>
        </div>
        <div className="tabs" role="tablist" id="lines">{KIND.filter(([k]) => total(k)).map(([k, l]) => <button key={k} role="tab" aria-selected={k === shown} onClick={() => pick(k)}>{l} {count(total(k).n)}</button>)}</div>
        <p className="note" style={{ marginTop: 0, maxWidth: '65ch' }}>{KIND.find(([k]) => k === shown)?.[2]}</p>
        <div className="filters"><input type="search" aria-label="Search these lines" placeholder="Supplier, GSTIN or bill number" value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} />
          {shown === 'books_only' && s.missing_n > 0 && <Suppliers id={id} task={task} />}
          {picked.size > 0 && <><ActionButton kind="main" run={() => decide([...picked], 'take')} done="Counted in the claim">Claim {picked.size}</ActionButton><ActionButton run={() => decide([...picked], 'leave')} done="Left out">Leave {picked.size}</ActionButton></>}</div>
        {!r.data ? <Loading of={r} /> : !lines.length ? <Empty>Nothing matches.</Empty> : <div className="scroll"><table className="stack credit"><thead><tr>{answerable && <th className="tick"><input type="checkbox" aria-label="Select all shown" checked={picked.size > 0 && picked.size === lines.filter((l) => !l.settled_in).length} onChange={(e) => setPicked(new Set(e.target.checked ? lines.filter((l) => !l.settled_in).map((l) => l.id) : []))} /></th>}<th>Supplier</th><th>Bill</th><th className="n">Tax in the books</th><th className="n">Tax in GSTR-2B</th>{says && <th>What we found</th>}<th></th></tr></thead>
          <tbody>{lines.map((l) => <tr key={l.id} className={l.settled_in ? 'settled' : ''}>
            {answerable && <td className="tick">{!l.settled_in && <input type="checkbox" aria-label={`Select ${l.supplier}, ${(l.books ?? l.portal).no}`} checked={picked.has(l.id)} onChange={() => setPicked((x) => { const n = new Set(x); n.has(l.id) ? n.delete(l.id) : n.add(l.id); return n; })} />}</td>}
            <td>{l.supplier}<div className="mono small muted">{l.gstin}</div></td>
            <td><span className="mono">{(l.books ?? l.portal).no}</span><div className="small muted">{day((l.books ?? l.portal).date, true)}</div></td>
            <td className="n" data-l="Books"><Side b={l.books} /></td><td className="n" data-l="GSTR-2B"><Side b={l.portal} /></td>
            {says && <td className="small found-why">{l.settled_in ? `${l.books ? 'Dealt with' : 'Booked since. Dealt with'} in ${period(l.settled_in)}` : l.reason}{l.note && <div className="muted">{l.decided_by}: “{l.note}”</div>}</td>}
            <td>{answerable && !l.settled_in ? <Answer l={l} decide={decide} /> : l.decision && <span className="chip">{l.decision === 'take' ? 'Claimed' : 'Left out'}</span>}</td></tr>)}</tbody></table></div>}
        {r.data && <Pager page={page} size={100} total={r.data.found} got={lines.length} go={setPage} />}
      </>}
      {again && <Dialog wide title="Check again" onClose={() => setAgain(false)}><p>Your answers are kept for every line that comes out the same.</p><Files d={d} done={() => setAgain(false)} /></Dialog>}
    </Page>
  );
}
const Side = ({ b }: { b: any }) => (b ? <>{rs(claimed(b), 2)}<div className="small muted">on {rs(b.taxable, 2)}</div></> : <span className="muted">None</span>);

function Answer({ l, decide }: { l: any; decide: (ids: string[], d: 'take' | 'leave' | null, note?: string) => Promise<unknown> }) {
  const amount = l.igst + l.cgst + l.sgst + l.cess;
  const counted = l.decision === 'take' || (l.result === 'agree' && !l.decision);
  if (amount < 0 && l.result !== 'agree' && !l.decision && ['likely', 'differs', 'portal_only'].includes(l.result)) return <span className="row" style={{ flexWrap: 'nowrap' }}><span className="chip wait">Lowers it by {rs(-amount)}</span><ActionButton run={() => decide([l.id], 'take')}>Right</ActionButton><ActionButton kind="quiet" run={() => decide([l.id], 'leave')}>Leave out</ActionButton></span>;
  if (l.decision || l.result === 'agree') return <span className="row" style={{ flexWrap: 'nowrap' }}><span className={`chip ${counted ? 'done' : ''}`}>{counted ? `Claimed ${rs(amount)}` : 'Left out'}</span><ActionButton kind="quiet" run={() => decide([l.id], l.decision ? null : 'leave')}>{l.decision ? 'Undo' : 'Leave out'}</ActionButton></span>;
  return <span className="row" style={{ flexWrap: 'nowrap' }}>{amount !== 0 && <ActionButton run={() => decide([l.id], 'take')}>Claim {rs(amount)}</ActionButton>}<Popup label="Leave" title="Leave this out" kind="quiet">{(close) => <Form submit="Leave it out" after={close} onSave={(v) => decide([l.id], 'leave', v.note)}><Input label="Why (optional)" name="note" maxLength={500} placeholder="Not the client’s purchase" /></Form>}</Popup></span>;
}

/** Two files in, one answer out. Files already on the work are chosen first. */
function Files({ d, done }: { d: any; done?: () => void }) {
  const looks2b = (f: any) => /2b/i.test(f.filename) || /json|zip/.test(f.mime);
  const sheet = (f: any) => !/json|zip/.test(f.mime);
  const [st, setSt] = useState<string | null>(null);
  const [reg, setReg] = useState<string | null>(null);
  const statement = st ?? d.files.find(looks2b)?.id ?? '';
  const register = reg ?? (d.files.find((f: any) => /purchase/i.test(f.label ?? '') && sheet(f) && f.id !== statement) ?? d.files.find((f: any) => sheet(f) && !looks2b(f) && f.id !== statement))?.id ?? '';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [ask, setAsk] = useState<any>(null);
  const go = async (more: object = {}) => {
    setBusy(true); setError('');
    try {
      const x = await call('POST', `/api/tasks/${d.task.id}/credit`, { statement_id: statement, register_id: register, ...more });
      if (x.id) { setAsk(null); toast('Checked'); refresh(); done?.(); } else setAsk(x);
    } catch (e) { setError((e as Error).message); }
    setBusy(false);
  };
  if (ask) return <Columns ask={ask} busy={busy} error={error} go={go} back={() => { setAsk(null); setError(''); }} />;
  const slot = (label: string, hint: React.ReactNode, value: string, set: (v: string) => void, list: any[], meta: object) => <div className="panel"><label className="field"><span>{label}</span><select value={value} onChange={(e) => { set(e.target.value); setError(''); }}><option value="">{list.length ? 'Choose a file' : 'No file on this work yet'}</option>{list.map((f) => <option key={f.id} value={f.id}>{f.filename}</option>)}</select><small>{hint}</small></label><Uploader meta={meta as any} label={list.length ? 'Upload another' : 'Upload'} /></div>;
  return <div style={{ maxWidth: '60rem' }}>
    {!d.check && <p className="lead">See which purchases the suppliers have reported, which they have not, and how much credit depends on it.</p>}
    <div className="cols" style={{ gap: '1rem' }}>
      {slot('GSTR-2B', <>On the GST portal: Returns, the month, GSTR-2B, Download. Excel, JSON or zip, just as it comes.</>, statement, setSt, d.files, { task_id: d.task.id })}
      {slot('Purchase register', <>From Tally, Busy or Excel, as .xlsx or .csv. Any headings: we find the columns.</>, register, setReg, d.files.filter(sheet), d.item_id ? { item_id: d.item_id } : { task_id: d.task.id })}
    </div>
    {error && <p className="error" role="alert">{error}</p>}
    <div className="row" style={{ marginTop: '1rem' }}><Button kind="main" busy={busy} disabled={!statement || !register} onClick={() => go()}>Compare</Button>{statement && register && <Button kind="quiet" disabled={busy} onClick={() => go({ ask: true })}>Look at the columns first</Button>}</div>
  </div>;
}

/** The client's own rows, with a choice above each column: easier to answer than a list of headings. */
function Columns({ ask, busy, error, go, back }: { ask: any; busy: boolean; error: string; go: (x: object) => void; back: () => void }) {
  const [cols, setCols] = useState<(string | null)[]>(ask.columns);
  useEffect(() => { setCols(ask.columns); }, [ask]);
  return <div>
    <p className="lead">{ask.need ?? 'What each column of the purchase register holds'}</p>
    <p className="note">Several columns may hold the same tax, one for each rate: they are added up. We remember this for the client’s next register.</p>
    <div className="scroll"><table className="map"><thead><tr>{ask.headings.map((h: string, i: number) => <th key={i}><select aria-label={`Column ${i + 1}, ${h || 'no heading'}`} className={cols[i] ? '' : 'unset'} value={cols[i] ?? ''} onChange={(e) => setCols((c) => c.map((x, n) => (n === i ? e.target.value || null : x)))}><option value="">Not needed</option>{Object.entries(COLUMN).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select><div>{h || 'No heading'}</div></th>)}</tr></thead>
      <tbody>{ask.sample.map((row: string[], i: number) => <tr key={i}>{ask.headings.map((_: string, n: number) => <td key={n} className="small nowrap">{(row[n] ?? '').slice(0, 40)}</td>)}</tr>)}</tbody></table></div>
    {error && <p className="error" role="alert">{error}</p>}
    <div className="row" style={{ marginTop: '1rem' }}><Button kind="main" busy={busy} onClick={() => go({ header: ask.header, columns: cols })}>Compare</Button><Button kind="quiet" onClick={() => go({ header: ask.header + 1, ask: true })} disabled={busy}>The headings are one row lower</Button>{ask.header > 0 && <Button kind="quiet" onClick={() => go({ header: ask.header - 1, ask: true })} disabled={busy}>One row higher</Button>}<Button kind="quiet" onClick={back}>Back</Button></div>
  </div>;
}

/** What the client pastes to each supplier. Nothing is sent from here: suppliers never agreed to hear from the firm. */
function Suppliers({ id, task }: { id: string; task: any }) {
  const [open, set] = useState(false);
  const r = useData<any[]>(open ? `/api/tasks/${id}/credit/suppliers` : null);
  const list = (s: any) => s.bills.map((b: any) => `${b.no}${b.date ? ` dated ${day(b.date, true)}` : ''}, tax ${rs(b.tax, 2)}`).join('\n');
  const one = (s: any) => `To ${s.supplier},\n\nThese bills to ${task.entity} (GSTIN ${task.gstin}) are not in our GSTR-2B for ${period(task.period_key)}:\n\n${list(s)}\n\nPlease report them in your next GSTR-1, or tell us if you have already done so and under which GSTIN. We cannot claim the credit until then.`;
  const all = () => `Some of your suppliers have not reported these purchases to GST for ${period(task.period_key)}. Until they do, this credit cannot be claimed. Please ask them to report the bills in GSTR-1.\n\n${r.data!.map((s) => `${s.supplier} (${s.gstin}), ${rs(s.amount, 2)}\n${list(s)}`).join('\n\n')}`;
  return <><Button onClick={() => set(true)}>Write to the suppliers</Button>{open && <Dialog wide title="Bills the suppliers have not reported" onClose={() => set(false)}>{!r.data ? <Loading of={r} /> : <>
    <p>Copy one message for the client covering everything, or one for each supplier. Nothing is sent from here.</p><p><Button kind="main" onClick={() => copy(all(), 'Message for the client copied')}>Copy for the client</Button></p>
    <ul className="plain-list panel">{r.data.map((s) => <li key={s.gstin} className="between"><span>{s.supplier} <span className="muted small">{plural(s.bills.length, 'bill')}, {rs(s.amount)} of tax</span></span><Button onClick={() => copy(one(s), `Message for ${s.supplier} copied`)}>Copy</Button></li>)}</ul></>}</Dialog>}</>;
}

/** On the return itself: one line that says where the credit stands. */
export function CreditNote({ d }: { d: any }) {
  const c = d.credit;
  if (c === undefined) return null;
  const itc = d.versions.at(-1)?.figures?.itc;
  const over = c && itc !== undefined ? Math.round(itc * 100) - claimed(c) : 0;
  const open = ['not_started', 'in_progress', 'blocked', 'in_review'].includes(d.item.status);
  if (!c && !open) return null;
  return <Section title="Purchases against GSTR-2B" actions={c && <Link href={`/t/${d.item.task_id ?? d.task.id}/credit`} className="btn quiet">Open</Link>}><div className="panel">{!c ? <div className="between"><span>Compare the purchase register with GSTR-2B before claiming credit.</span><Link href={`/t/${d.task.id}/credit`} className="btn">Compare</Link></div> : <>
    <p>{rs(claimed(c))} can be claimed.{c.missing > 0 && <> <span className="risk-text">{rs(c.missing)} is not reported by {plural(c.missing_suppliers, 'supplier')}.</span></>}{c.undecided > 0 && <> {plural(c.undecided, 'line needs', 'lines need')} an answer.</>}</p>
    {over > 100 && <p className="wait-text">The return claims {rs(over)} more than this check supports.</p>}</>}</div></Section>;
}

export function CreditBoard() {
  const { today } = useMe();
  const params = new URLSearchParams(useSearch());
  const [, nav] = useLocation();
  const page = Number(params.get('page') ?? 0);
  const show = params.get('show') ?? 'all';
  const r = useData(`/api/credit?${new URLSearchParams({ ...(params.get('period') ? { period: params.get('period')! } : {}), show, offset: String(page * 50) })}`);
  const set = (k: string, v: string) => { const p = new URLSearchParams(params); v ? p.set(k, v) : p.delete(k); if (k !== 'page') p.delete('page'); nav(`/credit?${p}`); };
  const d = r.data;
  const t = d?.totals;
  return (
    <Page title="GST credit" note="Each client’s purchases checked against GSTR-2B, for one period at a time.">
      {!d ? <Loading of={r} /> : !d.period ? <Empty>There is no GSTR-3B work around now.</Empty> : <>
        <p className="lead">{t.checked === 0 ? <>None of the {count(t.n)} returns for {period(d.period)} have been checked yet.</> : <>{count(t.checked)} of {count(t.n)} returns for {period(d.period)} are checked. {t.missing > 0 ? <>{rs(t.missing)} of credit is waiting for suppliers to report, in {plural(t.risky, 'return')}.</> : 'Suppliers have reported everything in them.'}</>}</p>
        <div className="filters"><select aria-label="Period" value={d.period} onChange={(e) => set('period', e.target.value)}>{[...new Set([d.period, ...d.periods])].map((p: any) => <option key={p} value={p}>{period(p)}</option>)}</select><select aria-label="Show" value={show} onChange={(e) => set('show', e.target.value === 'all' ? '' : e.target.value)}><option value="all">Every return</option><option value="todo">Not checked yet</option><option value="risk">Credit at risk</option></select></div>
        {!d.rows.length ? <Empty>{show === 'todo' ? 'Every return for this period has been checked.' : 'No credit is at risk in the returns checked so far.'}</Empty> : <div className="scroll"><table className="stack"><thead><tr><th>Client</th><th>Owner</th><th className="n">Can be claimed</th><th className="n">Not reported</th><th>Check</th><th>Return</th></tr></thead><tbody>{d.rows.map((w: any) => <Fragment key={w.task_id}><tr><td><Link href={`/t/${w.task_id}/credit`}>{w.entity}</Link><div className="mono small muted">{w.gstin}</div></td><td><Who name={w.assignee} /></td><td className="n" data-l="Can be claimed">{w.run_at ? rs(w.claim) : ''}</td><td className={`n ${w.missing ? 'risk-text' : ''}`} data-l="Not reported">{w.run_at ? rs(w.missing) : ''}</td><td>{!w.run_at ? <span className="muted">Not yet</span> : w.undecided ? <span className="chip wait">{plural(w.undecided, 'line')} to answer</span> : <span className="chip done">Done</span>}</td><td><Status w={w} />{w.is_open && w.statutory_due < today && <span className="risk-text small"> due {day(w.statutory_due)}</span>}</td></tr></Fragment>)}</tbody></table></div>}
        <Pager page={page} size={50} total={d.total} got={d.rows.length} go={(p) => set('page', p ? String(p) : '')} />
      </>}
    </Page>
  );
}
