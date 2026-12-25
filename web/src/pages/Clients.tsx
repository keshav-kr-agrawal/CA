import { useState } from 'react';
import { Link } from 'wouter';
import { send, useData, useDebounced } from '../api.ts';
import { ENTITY, plural } from '../format.ts';
import { Button, count, Dialog, Due, Empty, Form, Input, Loading, Page, Pager, Person, Select, toast, useCan, useMe } from '../ui.tsx';

const SIZE = 50;
export function Clients() {
  const can = useCan();
  const { people, today } = useMe();
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const [f, setF] = useState<Record<string, string>>({ status: 'active' });
  const [page, setPage] = useState(0);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [allocating, setAllocating] = useState<{ ids?: string[]; filter?: Record<string, string>; n: number } | null>(null);
  const filter = Object.fromEntries(Object.entries({ ...f, q: dq }).filter(([, v]) => v));
  const r = useData(`/api/clients?${new URLSearchParams({ ...filter, limit: String(SIZE), offset: String(page * SIZE) })}`);
  const rows: any[] = r.data?.rows ?? [];
  const set = (k: string, v: string) => { setF({ ...f, [k]: v }); setPage(0); setPicked(new Set()); };
  const who = (label: string, k: string, roles?: string[], none?: string) => <select aria-label={label} className={f[k] ? '' : 'unset'} value={f[k] ?? ''} onChange={(e) => set(k, e.target.value)}><option value="">{label}: anyone</option>{none && <option value="none">{none}</option>}{people.filter((p) => p.status === 'active' && (!roles || p.roles.some((x) => roles.includes(x)))).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>;
  const share = can.share && f.status !== 'exited';
  return (
    <Page title="Clients" note={r.data ? `${count(r.data.total)} ${f.status === 'exited' ? 'have left' : dq || Object.keys(filter).length > 1 ? 'match' : can.all ? 'in the firm' : 'given to you'}` : undefined} actions={can.add && <><Link className="btn plain" href="/import">Import from Excel</Link><Link className="btn main" href="/pipeline?new=1">New client</Link></>}>
      <div className="filters"><input type="search" autoFocus placeholder="Name, PAN, GSTIN, TAN or CIN" aria-label="Search clients" value={q} onChange={(e) => { setQ(e.target.value); setPage(0); setPicked(new Set()); }} />
        <select aria-label="Status" value={f.status} onChange={(e) => set('status', e.target.value)}><option value="active">Active</option><option value="dormant">Dormant</option><option value="exited">Left the firm</option></select>
        {can.all && who('CA', 'partner', ['partner', 'principal'])}{can.office && who('Manager', 'manager', ['manager', 'partner', 'principal'])}{can.office && who('Prepared by', 'preparer', undefined, 'Not set')}</div>
      {share && rows.length > 0 && <div className="between" style={{ marginBottom: '.6rem', minHeight: '2.2rem' }}><span className="muted small">{picked.size ? `${picked.size} selected` : 'Tick clients to give them to a CA, a manager or an assistant.'}</span><span className="row">
        {picked.size > 0 && <><Button kind="main" onClick={() => setAllocating({ ids: [...picked], n: picked.size })}>Allocate {picked.size}</Button><Button onClick={() => setPicked(new Set())}>Clear</Button></>}
        {r.data.total > rows.length && <Button onClick={() => setAllocating({ filter, n: r.data.total })}>Allocate all {count(r.data.total)}</Button>}</span></div>}
      {!r.data ? <Loading of={r} /> : !rows.length ? <Empty>{dq || Object.keys(filter).length > 1 ? 'No client you can see matches.' : can.all ? 'No clients yet. Import your tracker, or add one from an enquiry.' : 'No clients have been given to you yet. An admin does this.'}</Empty> : (
        <div className="scroll"><table className="stack"><thead><tr>{share && <th className="tick"><input type="checkbox" aria-label="Select all on this page" checked={rows.every((g) => picked.has(g.id))} onChange={(e) => setPicked((s) => { const n = new Set(s); for (const g of rows) e.target.checked ? n.add(g.id) : n.delete(g.id); return n; })} /></th>}<th>Client</th><th>Entities</th><th>CA</th><th>Manager</th><th>Prepared by</th><th className="n">Open</th><th className="n">At risk</th><th>Next statutory date</th></tr></thead><tbody>{rows.map((g: any) => (
          <tr key={g.id}>{share && <td className="tick"><input type="checkbox" aria-label={`Select ${g.name}`} checked={picked.has(g.id)} onChange={() => setPicked((s) => { const n = new Set(s); n.has(g.id) ? n.delete(g.id) : n.add(g.id); return n; })} /></td>}<td><Link href={`/clients/${g.id}`}><b>{g.name}</b></Link>{g.held > 0 && <div className="small risk-text">{g.held} owed but not opened</div>}</td>
            <td>{(g.entities ?? []).map((e: any) => <div key={e.id} className="small">{e.name} <span className="muted">{ENTITY[e.type]}{e.pan_tail && <>, PAN …<span className="mono">{e.pan_tail}</span></>}{e.gstins > 1 && `, ${e.gstins} GSTINs`}</span></div>)}</td>
            <td data-l="CA">{g.partner}</td><td data-l="Manager">{g.manager}</td><td data-l="Prepared by">{g.preparer ?? <span className="muted">Manager</span>}</td><td className="n" data-l="Open">{g.open_items}</td><td className={`n ${g.at_risk ? 'risk-text' : 'muted'}`} data-l="At risk">{g.at_risk}</td><td data-l="Next">{g.next_due && <Due w={{ statutory_due: g.next_due }} today={today} />}</td></tr>))}</tbody></table></div>)}
      {r.data && <Pager page={page} size={SIZE} total={r.data.total} got={rows.length} go={setPage} />}
      {allocating && <Allocate of={allocating} onClose={() => { setAllocating(null); setPicked(new Set()); }} />}
    </Page>
  );
}

/** Two different things: who runs these clients, and who else may look at them. */
function Allocate({ of, onClose }: { of: { ids?: string[]; filter?: Record<string, string>; n: number }; onClose: () => void }) {
  const [what, setWhat] = useState<'team' | 'access'>('team');
  const { today } = useMe();
  return <Dialog title={`Allocate ${plural(of.n, 'client')}`} onClose={onClose}>
    <div className="tabs" role="tablist"><button role="tab" aria-selected={what === 'team'} onClick={() => setWhat('team')}>Who runs them</button><button role="tab" aria-selected={what === 'access'} onClick={() => setWhat('access')}>Who else can see them</button></div>
    <Form key={what} submit={of.n > 200 ? `Change all ${count(of.n)}` : 'Save'} onSave={async (v) => {
      const pick = (o: Record<string, any>) => Object.fromEntries(Object.entries(o).filter(([, x]) => x));
      const r = await send('POST', '/api/clients/allocate', { ...(of.ids ? { ids: of.ids } : { filter: of.filter }), ...(what === 'team' ? { team: pick({ primary_partner_id: v.p, primary_manager_id: v.m, default_preparer_id: v.d }) } : { access: { user_id: v.user_id, mode: v.mode, reason: v.reason, expires_on: v.expires_on } }) });
      if (r.job) dispatchEvent(new Event('job-started'));
      toast(r.job ? 'Started. The bar at the top shows how far it has got.' : `${plural(r.changed, 'client')} changed`);
      onClose();
    }}>
      {what === 'team' ? <><Person label="CA in charge" name="p" roles={['partner', 'principal']} empty="No change" /><Person label="Manager" name="m" roles={['manager', 'partner', 'principal']} empty="No change" /><Person label="Prepared by" name="d" empty="No change" /><p className="small muted">Open work moves with the clients. The previous people stop seeing them as soon as this is done.</p></>
        : <><Person name="user_id" required /><Select label="Access" name="mode" options={{ allow: 'Give access', deny: 'Block, whatever their role allows', none: 'Back to normal' }} /><Input label="Reason" name="reason" required /><Input label="Until" name="expires_on" type="date" min={today} hint="Leave empty for no end date" /></>}
    </Form></Dialog>;
}
