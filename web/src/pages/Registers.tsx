import { useState } from 'react';
import { Link } from 'wouter';
import { send, useData, useDebounced } from '../api.ts';
import { day, daysTo, PORTAL, time, words } from '../format.ts';
import { Check, ClientPick, Empty, Form, Input, Loading, Mono, Page, Pager, Person, Popup, Section, Select, useMe } from '../ui.tsx';

export function Registers() {
  const [tab, setTab] = useState('dsc');
  const { today } = useMe();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(0);
  const dsc = useData(`/api/dsc?q=${encodeURIComponent(useDebounced(q))}&offset=${page * 100}`);
  const [upage, setUpage] = useState(0);
  const udin = useData(`/api/udins?offset=${upage * 100}`);
  const soon = dsc.data?.tokens.filter((t: any) => t.status === 'active' && t.days_left <= 30) ?? [];
  return (
    <Page title="DSC and UDIN" actions={tab === 'dsc' && <Popup label="Add a token" title="Add a DSC token" kind="main">{(close) => <Form after={close} onSave={(v) => send('POST', '/api/dsc', v)}><Input label="Whose signature" name="holder_name" required /><ClientPick label="Client" name="client_group_id" hint="Leave empty for someone at the firm" /><div className="cols"><Input label="Expires" name="expires_on" type="date" required /><Input label="Issued by" name="provider" /><Input label="Serial" name="serial" /><Person label="Held by" name="custodian_id" empty="Nobody" /></div><Input label="Kept in" name="location" placeholder="Locker 2" /><div className="checks">{Object.entries(PORTAL).map(([k, v]) => <Check key={k} name="portals" value={k} data-list="1" label={`Registered on ${v}`} />)}</div></Form>}</Popup>}>
      <div className="tabs" role="tablist"><button role="tab" aria-selected={tab === 'dsc'} onClick={() => setTab('dsc')}>DSC tokens</button><button role="tab" aria-selected={tab === 'udin'} onClick={() => setTab('udin')}>UDIN {udin.data?.pending.length || ''}</button></div>
      {tab === 'dsc' ? <>
        {soon.length > 0 && <div className="banner"><b>Expired or expiring within 30 days:</b> {soon.map((t: any) => `${t.holder_name} (${day(t.expires_on, true)})`).join(', ')}</div>}
        <div className="filters"><input type="search" aria-label="Search tokens" placeholder="Holder, client, serial or custodian" value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} /></div>
        {!dsc.data ? <Loading of={dsc} /> : !dsc.data.tokens.length ? <Empty>{q ? 'No token matches.' : 'No tokens recorded.'}</Empty> : <div className="scroll"><table className="stack"><thead><tr><th>Signature of</th><th>Expires</th><th>Held by</th><th>Last use</th><th></th></tr></thead><tbody>{dsc.data.tokens.map((t: any) => <tr key={t.id}><td><b>{t.holder_name}</b> <span className="muted small">{t.group_name ?? 'Firm'}</span><div className="small muted">{t.portals.map((p: string) => PORTAL[p]).join(', ')}</div></td><td>{day(t.expires_on, true)}{t.status === 'active' ? t.days_left <= 30 && <div className="small risk-text">{t.days_left < 0 ? 'Expired' : `${t.days_left} days left`}</div> : <div><span className="chip risk">{words(t.status)}</span></div>}</td><td>{t.custodian ?? '–'} <span className="small muted">{t.location}</span></td><td><details><summary className="small">{t.log?.[0] ? `${words(t.log[0].action)} by ${t.log[0].by}, ${day(t.log[0].at)}` : 'Never'}</summary><ul className="small">{(t.log ?? []).map((l: any, i: number) => <li key={i}>{time(l.at)}: {words(l.action).toLowerCase()} by {l.by}{l.to && ` to ${l.to}`}{l.note && `. ${l.note}`}</li>)}</ul></details></td>
          <td>{t.status === 'active' && <Popup label="Log" title={`Log for ${t.holder_name}`}>{(close) => <Form after={close} done="Logged" onSave={(v) => send('POST', `/api/dsc/${t.id}/log`, v)}><Select label="What happened" name="action" options={{ used: 'It was used to sign', handed_over: 'It changed hands', returned: 'Returned to its owner', lost: 'Lost', revoked: 'Revoked' }} /><Person label="Who has it now" name="to_user_id" empty="No change" /><Input label="Note" name="note" placeholder="AOC-4 for Asha Foods" /></Form>}</Popup>}</td></tr>)}</tbody></table></div>}
        {dsc.data && <Pager page={page} size={100} got={dsc.data.tokens.length} go={setPage} />}
      </> : !udin.data ? <Loading of={udin} /> : <>
        <Section title="Signed off, no UDIN yet">{udin.data.pending.length ? <ul className="plain-list panel">{udin.data.pending.map((p: any) => { const left = daysTo(p.last_day, today); return <li key={p.task_id} className="between"><span><Link href={`/t/${p.task_id}`}>{p.title}</Link> <span className="muted">{p.group_name}, {p.signer_name}</span></span><span className={left <= 15 ? 'risk-text' : ''}>Last day {day(p.last_day, true)}</span></li>; })}</ul> : <Empty>None pending.</Empty>}<p className="small muted">Counted from the day of sign-off here. If the document was signed earlier, the 60 days ran from then.</p></Section>
        <Section title="Recorded">{udin.data.recorded.length ? <div className="scroll"><table><thead><tr><th>UDIN</th><th>Document</th><th>Client</th><th>Signed</th></tr></thead><tbody>{udin.data.recorded.map((u: any) => <tr key={u.id}><td><Mono>{u.udin}</Mono>{u.revoked_at && <span className="chip risk"> Revoked</span>}</td><td><Link href={`/t/${u.task_id}`}>{u.document_type}</Link></td><td>{u.group_name}</td><td>{day(u.signed_on, true)}, {u.signer_name}</td></tr>)}</tbody></table></div> : <Empty>None yet.</Empty>}<Pager page={upage} size={100} got={udin.data.recorded.length} go={setUpage} /></Section></>}
    </Page>
  );
}
