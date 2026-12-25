import { useEffect, useState } from 'react';
import { call } from '../api.ts';
import { day, num, plural, STATES, time, words } from '../format.ts';
import { ActionButton, Button, copy, Dialog, Empty, Form, Input, Popup, Section, Select, Toasts, toast } from '../ui.tsx';
import { Setup, SignIn } from './SignIn.tsx';

const API = '/api/platform';

/** For whoever runs the platform. It sees which firms exist and how big they are, and nothing about their clients. */
export default function Platform() {
  const [me, set] = useState<any>(undefined);
  const load = () => call('GET', `${API}/me`).then(set, () => set(null));
  useEffect(() => { void load(); document.title = 'Platform'; }, []);
  if (location.pathname === '/platform/setup') return <Setup url={`${API}/setup`} home="/platform" />;
  if (me === undefined) return null;
  if (me === null) return <SignIn platform onDone={load} />;
  return <><Console me={me} /><Toasts /></>;
}

function useList(url: string, again: number) {
  const [data, set] = useState<any[]>();
  useEffect(() => { let on = true; call('GET', url).then((d) => on && set(d), (e) => toast(e.message, true)); return () => { on = false; }; }, [url, again]);
  return data;
}

function Console({ me }: { me: any }) {
  const [tab, setTab] = useState('waiting');
  const [again, setAgain] = useState(0);
  const [link, setLink] = useState<{ name: string; url: string } | null>(null);
  const waiting = useList(`${API}/requests`, again);
  const refresh = () => setAgain((n) => n + 1);
  /** The first link goes by email when the server can send it. Otherwise the operator passes it on. */
  const handed = (r: any, name: string, email: string) => { if (r.setup_link) setLink({ name, url: r.setup_link }); else toast(`The link was emailed to ${email}.`); refresh(); };
  const tabs = [['waiting', `Waiting ${waiting?.length || ''}`], ['firms', 'Firms'], ['approved', 'Approved'], ['refused', 'Refused'], ['log', 'What operators did']];
  return <main className="platform">
    <header className="between"><h1>Platform</h1><span className="row"><span className="muted">{me.name}</span><Button kind="quiet" onClick={() => call('POST', `${API}/logout`, {}).finally(() => location.reload())}>Sign out</Button></span></header>
    <p className="note">Firms that use this platform. You see how many people and clients a firm has, never who they are.{!me.mail && ' Email is not set up on this server, so you pass on each first sign-in link yourself.'}</p>
    <div className="between"><div className="tabs" role="tablist">{tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k!)}>{l}</button>)}</div>
      <Popup label="Add a firm" title="Add a firm" kind="main">{(close) => <Form submit="Create the firm" after={close} onSave={async (v) => handed(await call('POST', `${API}/firms`, v), v.admin_name, v.admin_email)}><FirmFields /></Form>}</Popup></div>
    {tab === 'waiting' && <Requests rows={waiting} handed={handed} refresh={refresh} />}
    {(tab === 'approved' || tab === 'refused') && <Decided status={tab} again={again} />}
    {tab === 'firms' && <Firms again={again} handed={handed} refresh={refresh} />}
    {tab === 'log' && <Log again={again} />}
    {link && <Dialog title={`Send this to ${link.name}`} onClose={() => setLink(null)}><p>They choose their password with this link. It works once and expires in 72 hours. Whoever holds it becomes the firm's administrator, so send it privately.</p><p className="message mono small">{link.url}</p><div className="actions"><Button kind="main" onClick={() => copy(link.url)}>Copy</Button></div></Dialog>}
  </main>;
}

function FirmFields({ r = {} as any }) {
  return <><Input label="Firm name" name="name" defaultValue={r.firm_name} required /><Select label="State" name="state" defaultValue={r.state} options={STATES.map((s) => [s, s])} /><div className="cols"><Input label="First administrator" name="admin_name" defaultValue={r.admin_name} required /><Input label="Their email" name="admin_email" type="email" defaultValue={r.admin_email} required /></div></>;
}

function Requests({ rows, handed, refresh }: { rows?: any[]; handed: (r: any, name: string, email: string) => void; refresh: () => void }) {
  if (!rows) return null;
  if (!rows.length) return <Empty>No firm is waiting.</Empty>;
  return <ul className="plain-list panel">{rows.map((r) => <li key={r.id} className="between"><span><b>{r.firm_name}</b> <span className="muted">{r.state}</span><div className="small">{r.admin_name}, {r.admin_email}{r.phone && `, ${r.phone}`}{r.frn && `. Firm registration no. ${r.frn}`}</div>{r.note && <p className="small muted">{r.note}</p>}<div className="small muted">Asked {time(r.created_at)}</div>{r.email_taken && <p className="small risk-text">Someone on the platform already uses this email address.</p>}</span>
    <span className="row"><Popup label="Approve" title={`Approve ${r.firm_name}`} kind="main">{(close) => <Form submit="Create the firm" after={close} onSave={async (v) => handed(await call('POST', `${API}/firms`, { ...v, request_id: r.id }), v.admin_name, v.admin_email)}><p>Check first that this is a real firm and that this person belongs to it, for example by calling the number ICAI lists for it. The person named here gets full access to the new firm.</p><FirmFields r={r} /></Form>}</Popup>
      <Popup label="Refuse" title={`Refuse ${r.firm_name}`}>{(close) => <Form submit="Refuse" kind="danger" after={() => { close(); refresh(); }} onSave={(v) => call('POST', `${API}/requests/${r.id}/refuse`, v)}><Input label="Why" name="reason" required hint="Kept here. Nothing is sent to them." /></Form>}</Popup></span></li>)}</ul>;
}

function Decided({ status, again }: { status: string; again: number }) {
  const rows = useList(`${API}/requests?status=${status}`, again);
  if (!rows) return null;
  if (!rows.length) return <Empty>None.</Empty>;
  return <ul className="plain-list panel">{rows.map((r) => <li key={r.id}><b>{r.firm_name}</b> <span className="muted">{r.state}, {r.admin_name}, {r.admin_email}</span><div className="small muted">{words(r.status)} by {r.decided_by_name}, {time(r.decided_at)}{r.reason && `. ${r.reason}`}</div></li>)}</ul>;
}

function Firms({ again, handed, refresh }: { again: number; handed: (r: any, name: string, email: string) => void; refresh: () => void }) {
  const [q, setQ] = useState('');
  const [page, setPage] = useState(0);
  const rows = useList(`${API}/firms?q=${encodeURIComponent(q)}&offset=${page * 50}`, again);
  const total = rows?.[0]?.total ?? 0;
  return <Section title={rows ? plural(total, 'firm') : 'Firms'}><div className="filters"><input type="search" aria-label="Find a firm" placeholder="Find a firm" value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} /></div>
    {rows && (rows.length ? <div className="scroll"><table className="stack"><thead><tr><th>Firm</th><th className="n">People</th><th className="n">Admins</th><th className="n">Clients</th><th>Last used</th><th></th></tr></thead><tbody>{rows.map((f) => <tr key={f.id}>
      <td><b>{f.name}</b>{f.status === 'suspended' && <span className="chip risk"> Suspended</span>}<div className="small muted">{f.state}, since {day(f.created_at, true)}{f.contact && `. ${f.contact.name}, ${f.contact.email}${f.contact.phone ? `, ${f.contact.phone}` : ''}`}</div></td>
      <td className="n" data-l="People">{num(f.people)}</td><td className="n" data-l="Admins">{num(f.admins)}</td><td className="n" data-l="Clients">{num(f.clients)}</td><td data-l="Last used">{f.last_login ? time(f.last_login) : <span className="wait-text">Never</span>}</td>
      <td><span className="row">{!f.last_login && f.status === 'active' && <ActionButton run={async () => handed(await call('POST', `${API}/firms/${f.id}/link`, {}), f.contact?.name ?? f.name, f.contact?.email ?? 'the administrator')}>New first link</ActionButton>}
        {f.status === 'active' ? <Popup label="Suspend" title={`Suspend ${f.name}`}>{(close) => <Form submit="Suspend" kind="danger" done="Suspended" after={() => { close(); refresh(); }} onSave={(v) => call('POST', `${API}/firms/${f.id}/status`, { status: 'suspended', reason: v.reason })}><p>All {num(f.people)} people are signed out at once, client links stop working and nothing is sent. Nothing is deleted, and you can undo it.</p><Input label="Why" name="reason" required hint="Also written in the firm's own log" /></Form>}</Popup>
          : <Popup label="Resume" title={`Resume ${f.name}`} kind="main">{(close) => <Form submit="Resume" done="They can sign in again" after={() => { close(); refresh(); }} onSave={(v) => call('POST', `${API}/firms/${f.id}/status`, { status: 'active', reason: v.reason })}><Input label="Why" name="reason" required /></Form>}</Popup>}</span></td></tr>)}</tbody></table></div> : <Empty>No firm matches.</Empty>)}
    {total > 50 && <div className="row"><Button disabled={!page} onClick={() => setPage(page - 1)}>Previous</Button><span className="muted">{page * 50 + 1} to {Math.min(total, page * 50 + 50)} of {num(total)}</span><Button disabled={(page + 1) * 50 >= total} onClick={() => setPage(page + 1)}>Next</Button></div>}</Section>;
}

function Log({ again }: { again: number }) {
  const rows = useList(`${API}/log`, again);
  if (!rows) return null;
  return rows.length ? <div className="scroll"><table><thead><tr><th>When</th><th>Who</th><th>What</th><th>Firm</th><th>From</th></tr></thead><tbody>{rows.map((l) => <tr key={l.id}><td className="nowrap">{time(l.at)}</td><td>{l.who}</td><td>{words(l.action)}{l.detail?.reason && <span className="muted">: {l.detail.reason}</span>}</td><td>{l.firm}</td><td className="small muted">{l.ip}</td></tr>)}</tbody></table></div> : <Empty>Nothing yet.</Empty>;
}
