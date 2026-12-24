import { useState } from 'react';
import { Link } from 'wouter';
import { useData, useDebounced } from '../api.ts';
import { day, ENTITY } from '../format.ts';
import { Empty, Loading, Page, useCan } from '../ui.tsx';

export function Clients() {
  const can = useCan();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('active');
  const r = useData(`/api/clients?status=${status}&q=${encodeURIComponent(useDebounced(q))}`);
  return (
    <Page title="Clients" actions={can.money && <><Link className="btn plain" href="/import">Import from Excel</Link><Link className="btn main" href="/pipeline?new=1">New client</Link></>}>
      <div className="filters"><input type="search" autoFocus placeholder="Name, PAN, GSTIN, TAN or CIN" aria-label="Search clients" value={q} onChange={(e) => setQ(e.target.value)} /><select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="active">Active</option><option value="dormant">Dormant</option><option value="exited">Left the firm</option></select></div>
      {!r.data ? <Loading of={r} /> : !r.data.length ? <Empty>{q ? 'No client you can see matches.' : 'No clients yet. Import your tracker, or add one from an enquiry.'}</Empty> : (
        <div className="scroll"><table className="stack"><thead><tr><th>Client</th><th>Entities</th><th>Partner</th><th>Manager</th><th className="n">Open</th><th className="n">At risk</th><th>Next statutory date</th></tr></thead><tbody>{r.data.map((g: any) => (
          <tr key={g.id}><td><Link href={`/clients/${g.id}`}><b>{g.name}</b></Link>{g.held > 0 && <div className="small risk-text">{g.held} owed but not opened</div>}</td>
            <td>{(g.entities ?? []).map((e: any) => <div key={e.id} className="small">{e.name} <span className="muted">{ENTITY[e.type]}{e.pan_tail && <>, PAN …<span className="mono">{e.pan_tail}</span></>}{e.gstins > 1 && `, ${e.gstins} GSTINs`}</span></div>)}</td>
            <td data-l="Partner">{g.partner}</td><td data-l="Manager">{g.manager}</td><td className="n" data-l="Open">{g.open_items}</td><td className={`n ${g.at_risk ? 'risk-text' : ''}`} data-l="At risk">{g.at_risk}</td><td data-l="Next">{day(g.next_due)}</td></tr>))}</tbody></table></div>)}
    </Page>
  );
}
