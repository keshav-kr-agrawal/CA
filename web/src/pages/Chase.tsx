import { useState } from 'react';
import { Link, useSearch } from 'wouter';
import { call, refresh, send, useData } from '../api.ts';
import { day, period, plural, time } from '../format.ts';
import { ActionButton, Button, copy, count, Empty, Form, Loading, Mono, Page, Pager, Popup, toast, useCan, useMe } from '../ui.tsx';

export function Chase() {
  const params = new URLSearchParams(useSearch());
  const [tab, setTab] = useState(params.get('tab') ?? 'needed');
  const [days, setDays] = useState(params.get('days') ?? '0');
  const [page, setPage] = useState(0);
  const r = useData(`/api/outstanding?days=${days}&offset=${page * 50}`);
  const outbox = useData('/api/messages?status=to_send');
  const failed = useData('/api/messages?status=failed');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const { mail } = useMe();
  const can = useCan();
  const rows: any[] = r.data?.rows ?? [];
  const total: number = r.data?.total ?? 0;
  const chase = async (ids: string[]) => {
    setBusy(true);
    try {
      const out: any[] = await call('POST', '/api/chase', { group_ids: ids });
      const n = (k: string) => out.filter((o) => o.result === k);
      toast(<>{plural(n('queued').length, 'reminder')} ready. {n('queued').some((o) => o.channel === 'whatsapp' || !mail.email) && <button className="link" onClick={() => setTab('outbox')}>Send them from the outbox</button>}{n('already_waiting').length > 0 && <p>{n('already_waiting').length} already waiting in the outbox.</p>}{n('no_contact').length > 0 && <p>No contact has agreed to messages: {n('no_contact').map((o) => o.name).join(', ')}.</p>}</>, n('queued').length === 0);
      setPicked(new Set());
      refresh();
    } catch (e) { toast((e as Error).message, true); }
    setBusy(false);
  };
  const waiting = [...(failed.data ?? []), ...(outbox.data ?? [])].filter((m: any) => m.channel !== 'email' || !mail.email || m.status === 'failed');
  return (
    <Page title="Documents needed" note="One reminder per client, listing everything still missing, with a link they can use without a password.">
      <div className="tabs" role="tablist"><button role="tab" aria-selected={tab === 'needed'} onClick={() => setTab('needed')}>Still missing {total ? count(total) : ''}</button><button role="tab" aria-selected={tab === 'outbox'} onClick={() => setTab('outbox')}>Outbox {waiting.length ? `${waiting.length}${waiting.length >= 100 ? '+' : ''}` : ''}</button></div>
      {tab === 'needed' ? <>
        <div className="filters"><select aria-label="Asked" value={days} onChange={(e) => { setDays(e.target.value); setPage(0); setPicked(new Set()); }}><option value="0">Everything missing</option><option value="3">Asked over 3 days ago</option><option value="7">Asked over 7 days ago</option><option value="14">Asked over 14 days ago</option></select>{picked.size > 0 && <Button kind="main" busy={busy} onClick={() => chase([...picked])}>Remind {plural(picked.size, 'client')}</Button>}{can.message && total > rows.length && <Popup label={`Remind all ${count(total)}`} title={`Remind ${count(total)} clients`}>{(close) => <Form submit="Prepare the reminders" after={close} done="Started. The bar at the top shows how far it has got." onSave={() => send('POST', '/api/chase/all', { days: Number(days) })}><p>One message for each client, with their own list and link. Email goes out by itself{!mail.email && ' once it is set up on this server'}. WhatsApp messages wait in the outbox and are sent one at a time by a person, so for a large number email is the practical way.</p><p>Clients who have not agreed to be written to are skipped.</p></Form>}</Popup>}</div>
        {!r.data ? <Loading of={r} /> : !rows.length ? <Empty>No documents are outstanding.</Empty> : <div className="scroll"><table className="stack"><thead><tr><th className="tick"><input type="checkbox" aria-label="Select all" checked={picked.size === rows.length} onChange={(e) => setPicked(new Set(e.target.checked ? rows.map((g: any) => g.id) : []))} /></th><th>Client</th><th>Missing</th><th>Needed by</th><th>Reminded</th><th></th></tr></thead><tbody>{rows.map((g: any) => (
          <tr key={g.id}><td className="tick"><input type="checkbox" aria-label={`Select ${g.name}`} checked={picked.has(g.id)} onChange={() => setPicked((s) => { const n = new Set(s); n.has(g.id) ? n.delete(g.id) : n.add(g.id); return n; })} /></td>
            <td><Link href={`/clients/${g.id}`}><b>{g.name}</b></Link></td><td><details><summary>{plural(g.items, 'document')}</summary><ul className="small">{g.list.map((i: any) => <li key={i.id}>{i.label}, <Link href={`/t/${i.task_id}`}>{i.task} {period(i.period)}</Link>{i.asked_at ? ` (asked ${day(i.asked_at)})` : ''}{i.reason && <span className="risk-text"> sent back: {i.reason}</span>}</li>)}</ul></details></td>
            <td data-l="Needed by">{day(g.next_due)}</td><td className="small" data-l="Reminded">{g.chased ? <>{g.chased.waiting ? 'In the outbox' : `${plural(g.chased.n, 'time')}, last ${day(g.chased.at)}`}{g.chased.read_at && <div className="muted">link opened {day(g.chased.read_at)}</div>}</> : <span className="muted">Never</span>}</td><td>{can.message && <Button busy={busy} onClick={() => chase([g.id])}>Remind</Button>}</td></tr>))}</tbody></table></div>}
        {r.data && <Pager page={page} size={50} total={total} got={rows.length} go={(p) => { setPage(p); setPicked(new Set()); }} />}
      </> : <Outbox rows={waiting} email={mail.email} />}
    </Page>
  );
}

function Outbox({ rows, email }: { rows: any[]; email: boolean }) {
  if (!rows.length) return <Empty>Nothing is waiting to be sent.</Empty>;
  return <><p className="note">WhatsApp opens with the message written. Send it from the firm's number, then press Sent so the record is right.{!email && ' Email is not set up on this server, so email works the same way for now.'}</p>
    <ul className="plain-list panel">{rows.map((m) => { const url = m.channel === 'whatsapp' ? `https://wa.me/${m.to_address.replace(/\D/g, '').replace(/^(\d{10})$/, '91$1')}?text=${encodeURIComponent(m.body)}` : `mailto:${m.to_address}?subject=${encodeURIComponent(m.subject ?? '')}&body=${encodeURIComponent(m.body)}`; return (
      <li key={m.id}><div className="between"><span><b>{m.group_name}</b> <span className="muted">{m.contact_name}, <Mono>{m.to_address}</Mono>, {time(m.created_at)}</span></span><span className="row"><a className="btn main" href={url} target="_blank" rel="noreferrer">Open in {m.channel === 'whatsapp' ? 'WhatsApp' : 'email'}</a><ActionButton run={() => send('POST', `/api/messages/${m.id}`, { status: 'sent_by_hand' })}>Sent</ActionButton><Button onClick={() => copy(m.body, 'Message copied')}>Copy</Button><ActionButton kind="quiet" run={() => send('POST', `/api/messages/${m.id}`, { status: 'dismissed' })}>Discard</ActionButton></span></div>{m.error && <p className="risk-text small">{m.error}</p>}<details><summary className="small">Read it</summary><div className="message">{m.body}</div></details></li>); })}</ul></>;
}
