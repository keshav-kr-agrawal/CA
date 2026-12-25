import { useEffect } from 'react';
import { useData } from '../api.ts';
import { day, period } from '../format.ts';
import { todayIST } from '../today.ts';
import { Bones, Toasts, Uploader } from '../ui.tsx';

/** What the client sees. No login, no internal notes, nothing about other work. */
export function ClientUpload({ token }: { token: string }) {
  const { data, error } = useData(`/api/public/${token}`);
  useEffect(() => { document.title = data ? `Documents for ${data.firm}` : 'Documents'; }, [data]);
  if (error && !data) return <div className="client-page"><h1>This link does not work</h1><p>{error}</p></div>;
  if (!data) return <div className="client-page"><Bones /></div>;
  const waiting = data.items.filter((i: any) => i.state !== 'received');
  const received = data.items.filter((i: any) => i.state === 'received');
  const several = new Set(data.items.map((i: any) => i.registration).filter(Boolean)).size > 1;
  const base = `/api/public/${token}/uploads`;
  return (
    <div className="client-page">
      <div className="client-firm">{data.logo && <img src={data.logo} alt="" />}{data.firm}</div>
      <h1>{waiting.length ? `${waiting.length} ${waiting.length === 1 ? 'document' : 'documents'} needed for ${data.client}` : `Nothing more is needed for ${data.client}`}</h1>
      {waiting.length > 0 && <p>Photos and PDFs both work. For a long document, choose all its pages together. If your connection drops, the upload carries on by itself.</p>}
      <div className="cards" style={{ margin: '1.2rem 0' }}>
        {waiting.map((i: any) => (
          <div className="card" key={i.id}>
            <h3>{i.label}</h3>
            <p className="muted small">{i.entity}{several && i.registration && <> (<span className="mono">{i.registration}</span>)</>} · {i.work}{i.period ? `, ${period(i.period)}` : ''} · {i.needed_by < todayIST() ? <b>was needed by {day(i.needed_by)}</b> : <>by {day(i.needed_by)}</>}</p>
            {i.rejected_reason && <p className="risk-text">Please send this again: {i.rejected_reason}</p>}
            <div className="row"><Uploader base={base} meta={{ item_id: i.id }} label="Choose files" kind="main" camera /></div>
          </div>
        ))}
      </div>
      {received.length > 0 && <><h2>Received</h2><ul className="plain-list">{received.map((i: any) => <li key={i.id} className="between"><span>{i.label} <span className="muted small">{i.entity}, {period(i.period)}</span></span><span className="chip done">Received</span></li>)}</ul></>}
      <h2 style={{ marginTop: '1.6rem' }}>Something else to send?</h2>
      <p className="muted">It goes to the same people.</p>
      <Uploader base={base} meta={{}} label="Choose files" camera />
      <footer>{data.phone && <p>Questions? Call <a href={`tel:${data.phone}`}>{data.phone}</a>.</p>}<p>Files go straight to {data.firm} over an encrypted connection. This page only sends files. It cannot show them to anyone who opens the link.</p></footer>
      <Toasts />
    </div>
  );
}
