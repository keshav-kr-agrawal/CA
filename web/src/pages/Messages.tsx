import { useState } from 'react';
import { Link } from 'wouter';
import { useData, useDebounced } from '../api.ts';
import { time, words } from '../format.ts';
import { Empty, Loading, Page, Pager } from '../ui.tsx';

const KIND: Record<string, string> = { chase: 'Reminder', filed: 'Return filed', invoice: 'Invoice', fee: 'Fee reminder', notice: 'Notice' };
const STATUS: Record<string, string> = { to_send: 'In the outbox', sending: 'Sending', failed: 'Not sent', dismissed: 'Discarded' };

/** "What did we tell them about the 3B?" Every message with every client this person may see, in one search. */
export function Messages() {
  const [q, setQ] = useState('');
  const [page, setPage] = useState(0);
  const text = useDebounced(q.trim(), 300);
  const r = useData<any[]>(`/api/messages?offset=${page * 100}${text ? `&q=${encodeURIComponent(text)}` : ''}`);
  return <Page title="Messages" note="Everything written to clients or received from them by email, WhatsApp and phone, newest first.">
    <div className="filters"><input type="search" aria-label="Search every message" placeholder="Search every message" value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} style={{ minWidth: '18rem' }} /></div>
    {!r.data ? <Loading of={r} /> : !r.data.length ? <Empty>{text ? `No message mentions “${text}”.` : 'No messages yet.'}</Empty> : <ul className="plain-list panel">{r.data.map((m) => <li key={m.id}>
      <div className="between"><span><b><Link href={`/clients/${m.client_group_id}`}>{m.group_name}</Link></b> <span className="muted">{m.direction === 'in' ? 'from' : 'to'} {m.contact_name ?? m.from_address ?? m.to_address ?? 'the client'}, {m.channel === 'whatsapp' ? 'WhatsApp' : m.channel}</span></span><span className="small muted">{KIND[m.kind] && `${KIND[m.kind]} · `}{STATUS[m.status] && <span className={m.status === 'failed' ? 'risk-text' : 'wait-text'}>{STATUS[m.status]} · </span>}{time(m.sent_at ?? m.created_at)}</span></div>
      {m.subject && <div className="small"><b>{m.subject}</b></div>}<Body text={m.body} find={text} />{m.task && <div className="small"><Link href={`/t/${m.task_id}`}>{words(m.task)}</Link></div>}</li>)}</ul>}
    {r.data && <Pager page={page} size={100} got={r.data.length} go={setPage} />}
  </Page>;
}

/** The part of a long message that holds the word searched for, with the word marked. */
function Body({ text, find }: { text: string; find: string }) {
  const [all, show] = useState(false);
  const word = find.replace(/["-]/g, ' ').trim().split(/\s+/).sort((a, b) => b.length - a.length)[0] ?? '';
  const at = word ? text.toLowerCase().indexOf(word.toLowerCase()) : -1;
  const from = all || at < 160 ? 0 : at - 100;
  const part = all ? text : text.slice(from, from + 260);
  const i = word ? part.toLowerCase().indexOf(word.toLowerCase()) : -1;
  return <div className="small" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{from > 0 && '… '}{i < 0 ? part : <>{part.slice(0, i)}<mark>{part.slice(i, i + word.length)}</mark>{part.slice(i + word.length)}</>}{!all && from + 260 < text.length && <>… <button className="link" onClick={() => show(true)}>Show all</button></>}</div>;
}
