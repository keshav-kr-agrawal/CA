import { useEffect, useState } from 'react';
import { call } from '../api.ts';
import { num, period, size } from '../format.ts';
import { Button, Dialog, Form, Input, Text } from '../ui.tsx';

/** Where a client looks at a draft and says yes or no. Nothing shows until part of the PAN has been given. */
export function ClientApprove({ token }: { token: string }) {
  const [check, setCheck] = useState('');
  const [d, setD] = useState<any>(null);
  const [done, setDone] = useState<'' | 'approved' | 'changes'>('');
  const [no, setNo] = useState(false);
  const [file, setFile] = useState<{ url: string; error?: string } | null>(null);
  useEffect(() => { document.title = d ? `For your approval: ${d.work}` : 'For your approval'; }, [d]);
  const api = `/api/approve/${token}`;
  if (done) return <div className="client-page"><h1>Thank you</h1><p>{done === 'approved' ? 'The firm has your approval and can go ahead.' : 'The firm has your message and will come back to you.'}</p></div>;
  if (!d) return <div className="client-page"><h1>A draft is waiting for your approval</h1><p>To show it only to you, please type the last 5 characters of the PAN it is for: four numbers and a letter.</p>
    <Form submit="Open" onSave={async (v) => { setD(await call('POST', api, v)); setCheck(v.check); }}><Input label="Last 5 characters of the PAN" name="check" required minLength={5} maxLength={10} autoComplete="off" autoCapitalize="characters" className="mono" autoFocus /></Form></div>;
  const look = async () => {
    try {
      const r = await fetch(`${api}/file`, { method: 'POST', headers: { 'x-ca': '1', 'content-type': 'application/json' }, body: JSON.stringify({ check }) });
      if (!r.ok) throw new Error((await r.json()).error);
      const url = URL.createObjectURL(await r.blob());
      if (/^(image\/|application\/pdf)/.test(d.document.mime)) return setFile({ url });
      const a = document.createElement('a'); a.href = url; a.download = d.document.filename; a.click();
    } catch (e) { setFile({ url: '', error: (e as Error).message }); }
  };
  const answer = (value: 'approved' | 'changes') => async (v: any) => { await call('POST', `${api}/answer`, { check, answer: value, name: v.name, comment: v.comment ?? '' }); setDone(value); };
  const name = <Input label="Your name" name="name" required maxLength={120} defaultValue={d.contact ?? ''} autoComplete="name" />;
  return <div className="client-page"><div className="client-firm">{d.logo && <img src={d.logo} alt="" />}{d.firm}</div><h1>{d.work}{d.period && `, ${period(d.period)}`}</h1><p>For <b>{d.entity}</b>. This has not been filed yet. {d.asked_by} is asking you to look at it first.</p>
    {d.note && <p className="message">{d.note}</p>}
    {d.figures.length > 0 && <table className="panel" style={{ margin: '1rem 0' }}><tbody>{d.figures.map((f: any) => <tr key={f.label}><td>{f.label}</td><td className="n"><b>{num(f.value)}</b></td></tr>)}</tbody></table>}
    {d.document && <p><Button onClick={() => void look()}>Open {d.document.filename}</Button> <span className="muted small">{size(d.document.size)}</span></p>}
    {file?.error && <p className="error">{file.error}</p>}
    {no ? <Form submit="Send" onSave={answer('changes')} key="no"><Text label="What has to change?" name="comment" required maxLength={2000} autoFocus />{name}<button type="button" className="link" onClick={() => setNo(false)}>Go back</button></Form>
      : <><Form submit="Yes, go ahead and file it" onSave={answer('approved')} key="yes">{name}</Form><p><button className="link" onClick={() => setNo(true)}>Something is not right</button></p><p className="muted small">Your answer is kept with your name, the time and your internet address.</p></>}
    {d.phone && <footer><p>Questions? Call <a href={`tel:${d.phone}`}>{d.phone}</a>.</p></footer>}
    {file?.url && <Dialog wide title={d.document.filename} onClose={() => { URL.revokeObjectURL(file.url); setFile(null); }}><div className="viewer">{d.document.mime.startsWith('image/') ? <img src={file.url} alt={d.document.filename} /> : <iframe src={file.url} title={d.document.filename} />}</div></Dialog>}
  </div>;
}
