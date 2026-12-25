import { useEffect, useRef, useState } from 'react';
import { call, refresh } from '../api.ts';
import { plural } from '../format.ts';
import { Button, count, Popup, useMe } from '../ui.tsx';
import { Rows } from './Import.tsx';

const SEEN = 'jobs-seen';
const said = (j: any): string => j.kind === 'import' ? `${plural(j.result.clients ?? 0, 'client')} added${j.result.left_out ? `, ${plural(j.result.left_out, 'row')} left out` : ''}.`
  : j.kind === 'chase' ? `${plural(j.result.queued ?? 0, 'reminder')} ready${j.result.no_contact ? `, ${count(j.result.no_contact)} skipped because no contact has agreed` : ''}.`
  : j.kind === 'bill' ? `${plural(j.result.invoices ?? 0, 'draft')} ready to look at under Billing.`
  : j.kind === 'issue' ? `${plural(j.result.invoices ?? 0, 'invoice')} issued${j.result.told ? `, ${plural(j.result.told, 'message')} written` : ''}${j.result.no_contact ? `, ${count(j.result.no_contact)} not told because no contact has agreed` : ''}.`
  : j.kind === 'calendar' ? `${count(j.result.moved ?? 0)} dates moved, ${count(j.result.created ?? 0)} filings added.` : `${count(j.done)} done.`;

/** Long work started by this person (or, for an admin, by anyone): how far it has got, and how it ended. */
export function Jobs() {
  const { user } = useMe();
  const [jobs, setJobs] = useState<any[]>([]);
  const [seen, setSeen] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem(SEEN) ?? '[]'); } catch { return []; } });
  const ended = useRef<Set<string> | null>(null);
  useEffect(() => {
    let timer = 0;
    let gone = false;
    const look = async () => {
      const list: any[] = await call('GET', '/api/jobs').catch(() => []);
      if (gone) return;
      setJobs(list);
      const busy = list.some((j) => ['queued', 'running'].includes(j.state));
      const over = new Set(list.filter((j) => !['queued', 'running'].includes(j.state)).map((j) => j.id as string));
      // Something finished since the last look, perhaps too fast to have been seen running: the lists on screen are out of date.
      if (ended.current && [...over].some((id) => !ended.current!.has(id))) refresh();
      ended.current = over;
      timer = window.setTimeout(look, busy ? 2500 : 20_000);
    };
    void look();
    const soon = () => { clearTimeout(timer); timer = window.setTimeout(look, 600); };
    addEventListener('job-started', soon);
    return () => { gone = true; clearTimeout(timer); removeEventListener('job-started', soon); };
  }, []);
  const show = jobs.filter((j) => ['queued', 'running'].includes(j.state) || (!seen.includes(j.id) && j.by === user.name));
  if (!show.length) return null;
  const hide = (id: string) => { const next = [...seen, id].slice(-50); setSeen(next); localStorage.setItem(SEEN, JSON.stringify(next)); };
  return <div className="jobs" role="status">{show.map((j) => <div key={j.id} className="panel between">
    {['queued', 'running'].includes(j.state) ? <><span>{j.label}{j.by !== user.name && j.by && <span className="muted">, started by {j.by}</span>}</span><span className="row"><progress value={j.done} max={Math.max(1, j.total)} aria-label={j.label} /><span className="muted small">{count(j.done)} of {count(j.total)}</span></span></>
      : <><span>{j.state === 'failed' ? <span className="risk-text">{j.label}: {j.error}</span> : <>{j.label}: finished. {said(j)}</>}</span><span className="row">{j.result?.rows?.length > 0 && <Popup wide label="Rows left out" title="Rows left out">{() => <Rows rows={j.result.rows} title="Correct these and import them again" />}</Popup>}<Button kind="quiet" onClick={() => hide(j.id)}>Dismiss</Button></span></>}</div>)}</div>;
}
