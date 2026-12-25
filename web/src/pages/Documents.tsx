import { useEffect, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { send, useData, useDebounced, useUpload } from '../api.ts';
import { day, period, size, words } from '../format.ts';
import { Button, ClientPick, DocLink, Empty, Form, Loading, Page, Pager, Popup, Section, Select, toast } from '../ui.tsx';

export function Documents() {
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const [page, setPage] = useState(0);
  const inbox = useData('/api/documents?unfiled=1');
  const r = useData(`/api/documents?q=${encodeURIComponent(dq)}&offset=${page * 100}`);
  return (
    <Page title="Documents" note="Search looks inside PDFs that contain text. Scans are found by file name only.">
      {(inbox.data?.length ?? 0) > 0 && <Section title={`Arrived, not filed yet (${inbox.data.length}${inbox.data.length === 100 ? ' or more' : ''})`}><ul className="plain-list panel">{inbox.data.map((d: any) => <li key={d.id} className="between"><span><DocLink d={d} /><div className="small muted">{d.group_name}, by {words(d.source).toLowerCase()}, {day(d.received_at)}</div></span><FileTo d={d} /></li>)}</ul></Section>}
      <div className="filters"><input type="search" aria-label="Search documents" placeholder="File name, or words inside the document" value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} /></div>
      {!r.data ? <Loading of={r} /> : !r.data.length ? <Empty>{dq ? 'Nothing you can see matches.' : 'No documents yet.'}</Empty> : <div className="scroll"><table className="stack"><thead><tr><th>File</th><th>Client</th><th>For</th><th>Received</th></tr></thead><tbody>{r.data.map((d: any) => <tr key={d.id}><td><DocLink d={d} />{dq && d.excerpt?.includes('«') && <p className="small muted">{d.excerpt.split(/(«.*?»)/).map((x: string, i: number) => (x.startsWith('«') ? <mark key={i}>{x.slice(1, -1)}</mark> : x))}</p>}</td><td><Link href={`/clients/${d.client_group_id}`}>{d.group_name}</Link> <span className="small muted">{d.entity_name !== d.group_name && d.entity_name}</span></td><td>{d.task ? <Link href={`/t/${d.task_id}`}>{d.task}</Link> : ''}</td><td>{day(d.received_at, true)}</td></tr>)}</tbody></table></div>}
      {r.data && <Pager page={page} size={100} got={r.data.length} go={setPage} />}
    </Page>
  );
}

function FileTo({ d }: { d: any }) {
  return <Popup label="File it" title={`What is ${d.filename} for?`}>{(close) => <FileForm d={d} close={close} />}</Popup>;
}
function FileForm({ d, close }: { d: any; close: () => void }) {
  const work = useData(`/api/work?group=${d.client_group_id}&slice=open&limit=500`).data?.rows.filter((w: any) => w.task_id) ?? [];
  const [task, setTask] = useState('');
  const items = useData(task ? `/api/tasks/${task}` : null).data?.checklist ?? [];
  return <Form submit="File it" after={close} done="Filed" onSave={(v) => send('POST', `/api/documents/${d.id}/file-to`, v)}>
    <Select label="Work" name="task_id" value={task} onChange={(e) => setTask(e.target.value)} empty="Choose" required options={work.map((w: any) => [w.task_id, `${w.title} ${period(w.period_key)}, ${w.entity_name}`])} />
    <Select label="Which document" name="item_id" empty="Something else" options={items.map((c: any) => [c.id, `${c.label}${c.state === 'received' ? ' (already have one)' : ''}`])} /></Form>;
}

/** Files shared from WhatsApp or the gallery on an Android phone land here. */
export function Share() {
  const [files, setFiles] = useState<File[]>();
  const [client, setClient] = useState('');
  const [task, setTask] = useState('');
  const [, nav] = useLocation();
  const up = useUpload('/api/uploads');
  const work = useData(client ? `/api/work?group=${client}&slice=open&limit=500` : null).data?.rows.filter((w: any) => w.task_id) ?? [];
  const items = useData(task ? `/api/tasks/${task}` : null).data?.checklist.filter((c: any) => c.state !== 'waived') ?? [];
  const [item, setItem] = useState('');
  useEffect(() => { void (async () => {
    if (!('caches' in window)) return setFiles([]);
    const cache = await caches.open('shared');
    setFiles(await Promise.all((await cache.keys()).map(async (k) => { const r = (await cache.match(k))!; return new File([await r.blob()], decodeURIComponent(r.headers.get('x-name') ?? 'file'), { type: r.headers.get('content-type') ?? '' }); })));
  })(); }, []);
  const go = async () => {
    if (!(await up.start(files!, { source: 'share', ...(item ? { item_id: item } : task ? { task_id: task } : { client_group_id: client }) }))) return;
    await caches.delete('shared');
    toast('Saved to the firm. You can delete it from your phone.');
    nav(task ? `/t/${task}` : '/');
  };
  return (
    <Page title="Save to a client">
      {!files ? null : !files.length ? <Empty>Nothing was shared. In WhatsApp, open a document, tap Share and choose Practice.</Empty> : <div className="panel" style={{ maxWidth: '32rem' }}>
        <ul className="plain-list">{files.map((f, i) => <li key={i}>{f.name} <span className="muted small">{size(f.size)}</span></li>)}</ul>
        <ClientPick label="Client" required onPick={(c) => { setClient(c?.id ?? ''); setTask(''); setItem(''); }} />
        {client && <Select label="Work" value={task} onChange={(e) => { setTask(e.target.value); setItem(''); }} empty="Sort it later" options={work.map((w: any) => [w.task_id, `${w.title} ${period(w.period_key)}, ${w.entity_name}`])} />}
        {task && <Select label="Which document" value={item} onChange={(e) => setItem(e.target.value)} empty="Something else" options={items.map((c: any) => [c.id, c.label])} />}
        {up.busy && <p><progress value={up.busy.done} /> {up.busy.n} of {up.busy.of}</p>}{up.error && <p className="error">{up.error}</p>}
        <Button kind="main" disabled={!client} busy={!!up.busy} onClick={go}>Save</Button>
      </div>}
    </Page>
  );
}
