import { useState } from 'react';
import { Link, useSearch } from 'wouter';
import { call, send, useData } from '../api.ts';
import { day, hours, num, period, plural, rs, STATES } from '../format.ts';
import { ActionButton, Button, Check, ClientPick, Empty, Form, Input, Loading, Page, Pager, Popup, Section, Select, useCan, useMe } from '../ui.tsx';

const paise = (n: number) => Math.round(n * 100);
export function Billing() {
  const { today } = useMe();
  const params = new URLSearchParams(useSearch());
  const [tab, setTab] = useState('invoices');
  const [show, setShow] = useState(params.get('over') ? `over=${params.get('over')}` : 'status=unpaid');
  const [page, setPage] = useState(0);
  const r = useData(`/api/invoices?${tab === 'ageing' ? 'status=unpaid' : `${show}&offset=${page * 100}`}`);
  const wip = useData(tab === 'wip' ? '/api/wip' : null);
  const fy = Number(today.slice(5, 7)) < 4 ? Number(today.slice(0, 4)) - 1 : Number(today.slice(0, 4));
  return (
    <Page title="Billing" actions={<><Popup label="Export for Tally" title="Export invoices">{(close) => <Form submit="Download" after={close} onSave={async (v) => { await call('GET', '/api/confirm'); location.assign(`/api/export/invoices.csv?from=${v.from}&to=${v.to}`); }}><div className="cols"><Input label="From" name="from" type="date" defaultValue={`${fy}-04-01`} required /><Input label="To" name="to" type="date" defaultValue={today} required /></div><p className="small muted">A CSV with one line per invoice and the tax split out. Map the columns once in your accounting software's import.</p></Form>}</Popup><BillMany today={today} /><NewInvoice today={today} /></>}>
      <Drafts />
      <div className="tabs" role="tablist"><button role="tab" aria-selected={tab === 'invoices'} onClick={() => setTab('invoices')}>Invoices</button><button role="tab" aria-selected={tab === 'ageing'} onClick={() => setTab('ageing')}>Who owes what</button><button role="tab" aria-selected={tab === 'wip'} onClick={() => setTab('wip')}>Work against fees</button></div>
      {tab === 'invoices' && <><div className="filters"><select aria-label="Show" value={show} onChange={(e) => { setShow(e.target.value); setPage(0); }}><option value="status=unpaid">Unpaid</option><option value="over=0">Past due</option><option value="over=60">Over 60 days late</option><option value="status=draft">Drafts</option><option value="status=sent">All issued</option><option value="status=cancelled">Cancelled</option></select>{show.startsWith('over') || show === 'status=unpaid' ? r.data && <span><b>{rs(r.data.totals.unpaid)}</b> owed by {plural(r.data.totals.clients, 'client')}</span> : null}</div>
        {!r.data ? <Loading of={r} /> : !r.data.rows.length ? <Empty>No invoices here.</Empty> : <div className="scroll"><table className="stack"><thead><tr><th>Invoice</th><th>Client</th><th>Due</th><th className="n">Total</th><th className="n">Outstanding</th><th></th></tr></thead><tbody>{r.data.rows.map((i: any) => <tr key={i.id}><td><a href={`/print/invoice/${i.id}`} target="_blank" rel="noreferrer">{i.status === 'draft' ? 'Draft' : i.number}</a><div className="small muted">{day(i.issued_on, true)}</div></td><td><Link href={`/clients/${i.client_group_id}`}>{i.entity_name}</Link></td><td data-l="Due">{day(i.due_on, true)}{i.status === 'sent' && i.balance_paise > 0 && i.days_over > 0 && <div className="small risk-text">{i.days_over} days late</div>}</td><td className="n" data-l="Total">{rs(i.total_paise, 2)}</td><td className="n" data-l="Outstanding">{i.status === 'sent' ? rs(i.balance_paise, 2) : ''}</td><td><span className="row">
          {i.status === 'draft' && <ActionButton kind="main" run={() => send('POST', `/api/invoices/${i.id}/issue`)} done={(x) => `Issued as ${x.number}`}>Issue</ActionButton>}
          {i.status === 'sent' && i.balance_paise > 0 && <><Popup label="Record receipt" title={`Receipt for ${i.number}`}>{(close) => <Form after={close} done="Receipt recorded" onSave={(v) => send('POST', `/api/invoices/${i.id}/receipts`, { ...v, amount: undefined, tds: undefined, amount_paise: paise(v.amount ?? 0), tds_paise: paise(v.tds ?? 0) })}><p>{rs(i.balance_paise, 2)} outstanding.</p><div className="cols"><Input label="Received (Rs)" name="amount" type="number" min={0} step="0.01" defaultValue={i.balance_paise / 100} /><Input label="TDS they deducted (Rs)" name="tds" type="number" min={0} step="0.01" /><Input label="Date" name="received_on" type="date" max={today} defaultValue={today} required /><Select label="How" name="mode" options={Object.fromEntries(['Bank transfer', 'UPI', 'Cheque', 'Cash', 'TDS only'].map((x) => [x, x]))} /></div><Input label="Reference" name="reference" /></Form>}</Popup><ActionButton run={() => send('POST', `/api/invoices/${i.id}/remind`)} done={<>Reminder ready in the <Link href="/chase?tab=outbox">outbox</Link></>}>Remind</ActionButton></>}
          {i.status !== 'cancelled' && i.paid_paise === 0 && <Popup label="Cancel" title="Cancel this invoice" kind="quiet">{(close) => <Form submit="Cancel invoice" kind="danger" after={close} onSave={(v) => send('POST', `/api/invoices/${i.id}/cancel`, v)}><p>It keeps its number, so the series stays complete. If the client has already claimed the tax, issue a credit note from your accounting software instead.</p><Input label="Why" name="reason" required /></Form>}</Popup>}</span></td></tr>)}</tbody></table></div>}{r.data && <Pager page={page} size={100} got={r.data.rows.length} go={setPage} />}</>}
      {tab === 'ageing' && (!r.data ? <Loading of={r} /> : r.data.ageing.length ? <><p>{rs(r.data.totals.unpaid)} unpaid by {plural(r.data.totals.clients, 'client')}.{r.data.totals.clients > r.data.ageing.length && ` The ${r.data.ageing.length} who owe most are listed.`}</p><div className="scroll"><table><thead><tr><th>Client</th><th className="n">Not due</th><th className="n">1 to 30 days</th><th className="n">31 to 60</th><th className="n">61 to 90</th><th className="n">Over 90</th><th className="n">Total</th></tr></thead><tbody>{r.data.ageing.map((a: any) => <tr key={a.client_group_id}><td><Link href={`/clients/${a.client_group_id}`}>{a.group_name}</Link></td>{['current', 'd30', 'd60', 'd90', 'older'].map((k) => <td key={k} className={`n ${k === 'd90' || k === 'older' ? 'risk-text' : ''}`}>{a[k] ? rs(a[k]) : ''}</td>)}<td className="n"><b>{rs(a.total)}</b></td></tr>)}</tbody></table></div></> : <Empty>Nobody owes anything.</Empty>)}
      {tab === 'wip' && <Section title="Last twelve months"><p className="note">Work is valued at each person's hourly rate, set under Settings. Where nobody logged time, the usual estimate for that type of work is used, so unbilled effort shows without timesheets. The 200 clients with the most unbilled work come first.</p>{!wip.data ? <Loading of={wip} /> : !wip.data.length ? <Empty>No finished work or fees yet.</Empty> : <div className="scroll"><table><thead><tr><th>Client</th><th className="n">Time logged</th><th className="n">Time assumed</th><th className="n">Extra jobs</th><th className="n">Value of work</th><th className="n">Agreed yearly fee</th><th className="n">Billed</th><th className="n">Not billed</th></tr></thead><tbody>{wip.data.map((w: any) => <tr key={w.id}><td><Link href={`/clients/${w.id}`}>{w.name}</Link></td><td className="n">{hours(w.logged_minutes)}</td><td className="n muted">{hours(w.assumed_minutes)}</td><td className="n">{w.adhoc || ''}</td><td className="n">{rs(w.value_paise)}</td><td className={`n ${w.quoted_paise !== null && w.value_paise > w.quoted_paise ? 'risk-text' : ''}`}>{rs(w.quoted_paise)}</td><td className="n">{rs(w.billed_paise)}</td><td className="n">{w.unbilled_paise > 0 ? rs(w.unbilled_paise) : ''}</td></tr>)}</tbody></table></div>}</Section>}
    </Page>
  );
}

const BASES = { monthly: 'Monthly fees', quarterly: 'Quarterly fees', annual: 'Yearly fees', per_filing: 'Fees per filing', one_time: 'One-time fees' };
/** Invoices for everyone whose fee falls in a period. It only makes drafts, and never bills the same fee twice for a period. */
function BillMany({ today }: { today: string }) {
  const y = Number(today.slice(0, 4)) - (Number(today.slice(5, 7)) < 4 ? 1 : 0);
  const fy = (n: number) => `${n}-${String((n + 1) % 100).padStart(2, '0')}`;
  const months = Array.from({ length: 14 }, (_, i) => new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - i, 1)).toISOString().slice(0, 7));
  const PERIODS: Record<string, string[]> = { monthly: months, per_filing: months, quarterly: [y, y - 1].flatMap((n) => ['Q4', 'Q3', 'Q2', 'Q1'].map((q) => `${fy(n)}-${q}`)), annual: [fy(y + 1), fy(y), fy(y - 1)], one_time: [] };
  const NOW: Record<string, string> = { monthly: today.slice(0, 7), per_filing: today.slice(0, 7), quarterly: `${fy(y)}-Q${Math.floor(((Number(today.slice(5, 7)) + 8) % 12) / 3) + 1}`, annual: fy(y), one_time: '' };
  const [basis, setBasis] = useState('monthly');
  const [p, setP] = useState(NOW.monthly!);
  const r = useData(`/api/billing/run?basis=${basis}&period=${p}`);
  const later = new Date(Date.parse(today) + 30 * 86400000).toISOString().slice(0, 10);
  return <Popup label="Invoice many clients" title="Invoice many clients">{(close) => <Form submit="Prepare the drafts" after={() => { close(); dispatchEvent(new Event('job-started')); }} done="Started. The bar at the top shows how far it has got." onSave={(v) => send('POST', '/api/billing/run', { basis, period: p, issued_on: v.issued_on, due_on: v.due_on })}>
    <div className="cols"><Select label="Which fees" value={basis} onChange={(e) => { setBasis(e.target.value); setP(NOW[e.target.value]!); }} options={BASES} />{basis !== 'one_time' && <Select label={basis === 'per_filing' ? 'Filed in' : 'For'} value={p} onChange={(e) => setP(e.target.value)} options={PERIODS[basis]!.map((x) => [x, period(x)])} />}</div>
    <div className="cols"><Input label="Invoice date" name="issued_on" type="date" defaultValue={today} required /><Input label="Due" name="due_on" type="date" defaultValue={later} required /></div>
    <p>{!r.data ? 'Counting…' : r.data.clients ? <><b>{plural(r.data.clients, 'client')}</b>, {plural(r.data.fees, 'charge')}, {rs(r.data.amount_paise)} before GST. These are made as drafts: look at them, then issue.</> : 'Nothing is left to bill for this. Fees already billed for the period are not billed again.'}</p>
    <p className="small muted">Fees come from the Fees tab of each client. Hourly fees are left out: raise those by hand from Work against fees.</p></Form>}</Popup>;
}

function Drafts() {
  const d = useData('/api/billing/drafts').data;
  const can = useCan();
  if (!d || d.n < 2) return null;
  return <div className="banner between"><span><b>{plural(d.n, 'draft')}</b> not issued yet, {rs(d.total_paise)} with tax.</span><Popup label={`Issue all ${num(d.n)}`} title={`Issue ${num(d.n)} invoices`} kind="main">{(close) => <Form submit="Issue them" after={() => { close(); dispatchEvent(new Event('job-started')); }} done="Started. The bar at the top shows how far it has got." onSave={(v) => send('POST', '/api/billing/issue', { tell: !!v.tell, expect: d.n })}>
    <p>Each gets the next number in the series, in order of date. An issued invoice cannot be edited, only cancelled, so look through the drafts first.</p><p>They come to {rs(d.total_paise, 2)} with tax, dated {day(d.first, true)}{d.last !== d.first && ` to ${day(d.last, true)}`}.</p>
    {can.message && <Check name="tell" label="Write to each client with the amount, what it is for and the due date" hint="Email goes out by itself if it is set up. WhatsApp messages wait in the outbox. Clients who have not agreed to be written to are skipped." />}</Form>}</Popup></div>;
}

function NewInvoice({ today }: { today: string }) {
  const [lines, setLines] = useState([{ d: '', a: '' }]);
  const total = lines.reduce((s, l) => s + (Number(l.a) || 0), 0);
  const { firm } = useMe();
  const later = new Date(Date.parse(today) + 30 * 86400000).toISOString().slice(0, 10);
  return <Popup label="New invoice" title="New invoice" kind="main" wide>{(close) => <Form submit="Save draft" done="Draft saved. Issue it to give it a number." after={() => { close(); setLines([{ d: '', a: '' }]); }} onSave={(v) => send('POST', '/api/invoices', { entity_id: v.entity_id, issued_on: v.issued_on, due_on: v.due_on, ...(v.place_of_supply ? { place_of_supply: v.place_of_supply } : {}), lines: lines.filter((l) => l.d && l.a).map((l) => ({ description: l.d, amount_paise: paise(Number(l.a)) })) })}>
    <ClientPick label="Bill to" name="entity_id" kind="entity" required />
    <div className="cols"><Input label="Invoice date" name="issued_on" type="date" defaultValue={today} required /><Input label="Due" name="due_on" type="date" defaultValue={later} required /><Select label="Place of supply" name="place_of_supply" empty="The client's State" options={STATES.map((s) => [s, s])} hint={`${firm.state}: CGST and SGST. Elsewhere: IGST.`} /></div>
    {lines.map((l, i) => <div key={i} style={{ display: 'grid', gridTemplateColumns: '1fr 9rem', gap: '1rem' }}><Input label={i ? '' : 'Service'} aria-label="Service" name="" value={l.d} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, d: e.target.value } : x)))} /><Input label={i ? '' : 'Amount (Rs)'} aria-label="Amount" name="" type="number" min={0} step="0.01" value={l.a} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, a: e.target.value } : x)))} /></div>)}
    <div className="between"><Button onClick={() => setLines([...lines, { d: '', a: '' }])}>Add a line</Button><span>{rs(paise(total), 2)} before GST</span></div></Form>}</Popup>;
}
