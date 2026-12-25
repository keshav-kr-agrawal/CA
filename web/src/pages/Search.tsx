import { Building2, CornerDownLeft, FileCheck2, Search as Glass, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'wouter';
import { useData, useDebounced } from '../api.ts';
import { period } from '../format.ts';
import { pickName, Status, type Pick } from '../ui.tsx';
import type { Item } from '../App.tsx';

export const openSearch = () => dispatchEvent(new Event('find'));

/** One box for everything: a client among lakhs, a piece of work, or a page. Ctrl K or Cmd K from anywhere. */
export function Search({ pages }: { pages: Item[] }) {
  const [open, set] = useState(false);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); set((o) => o || !document.querySelector('dialog[open]')); } };
    const show = () => set(true);
    addEventListener('keydown', key); addEventListener('find', show);
    return () => { removeEventListener('keydown', key); removeEventListener('find', show); };
  }, []);
  return open ? <Box pages={pages} onClose={() => set(false)} /> : null;
}

function Box({ pages, onClose }: { pages: Item[]; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const [, nav] = useLocation();
  const dq = useDebounced(q.trim(), 180);
  const clients = useData<Pick[]>(dq.length > 1 ? `/api/pick?kind=client&q=${encodeURIComponent(dq)}` : null);
  const work = useData(dq.length > 2 ? `/api/work?slice=open&limit=5&q=${encodeURIComponent(dq)}` : null);
  useEffect(() => { if (!ref.current!.open) ref.current!.showModal(); }, []);
  useEffect(() => { ref.current?.querySelector('.hit.on')?.scrollIntoView({ block: 'nearest' }); }, [at]);
  const wanted = q.trim().toLowerCase();
  const groups: { name: string; hits: { key: string; to: string; icon: typeof Glass; text: React.ReactNode; side?: React.ReactNode }[] }[] = [
    { name: 'Clients', hits: (dq.length > 1 ? clients.data ?? [] : []).slice(0, 7).map((c) => ({ key: c.id, to: `/clients/${c.id}`, icon: Building2, text: pickName(c) })) },
    { name: 'Open work', hits: (dq.length > 2 ? work.data?.rows ?? [] : []).map((w: any) => ({ key: w.id, to: w.task_id ? `/t/${w.task_id}` : `/clients/${w.client_group_id}`, icon: FileCheck2, text: <>{w.title}{w.period_key && `, ${period(w.period_key)}`} <span className="muted">{w.entity_name}</span></>, side: <Status w={w} /> })) },
    { name: 'Go to', hits: pages.filter((p) => !wanted || p.label.toLowerCase().includes(wanted) || p.also?.includes(wanted)).slice(0, wanted ? 4 : 20).map((p) => ({ key: p.to, to: p.to, icon: p.icon, text: p.label })) },
  ].filter((g) => g.hits.length);
  const flat = groups.flatMap((g) => g.hits);
  const go = (to?: string) => { if (to) { onClose(); nav(to); } };
  const waiting = q.trim() !== dq || clients.loading || work.loading;
  return <dialog ref={ref} className="palette" aria-label="Search" onClose={onClose} onMouseDown={(e) => e.target === ref.current && onClose()}>
    <div className="head"><Glass className="i" aria-hidden="true" /><input autoFocus role="combobox" aria-expanded="true" aria-controls="hits" aria-label="Search clients, work and pages" placeholder="Client, PAN, GSTIN, work or page" value={q} onChange={(e) => { setQ(e.target.value); setAt(0); }} onKeyDown={(e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); setAt((a) => Math.min(flat.length - 1, a + 1)); } else if (e.key === 'ArrowUp') { e.preventDefault(); setAt((a) => Math.max(0, a - 1)); } else if (e.key === 'Enter' && !waiting) go(flat[at]?.to);
    }} /><button type="button" className="x" aria-label="Close" onClick={onClose}><X className="i" /></button></div>
    <div className="hits" id="hits" role="listbox">{groups.map((g) => <div key={g.name}><h3>{g.name}</h3>{g.hits.map((h) => { const i = flat.indexOf(h); return <button type="button" key={h.key} role="option" aria-selected={i === at} className={`hit ${i === at ? 'on' : ''}`} onMouseMove={() => i !== at && setAt(i)} onClick={() => go(h.to)}><h.icon className="i" aria-hidden="true" /><span>{h.text}</span><span>{h.side ?? (i === at && <CornerDownLeft className="i" aria-hidden="true" />)}</span></button>; })}</div>)}
      {!flat.length && <p className="empty" style={{ border: 0 }}>{waiting ? 'Looking…' : 'Nothing you can see matches.'}</p>}</div>
  </dialog>;
}
