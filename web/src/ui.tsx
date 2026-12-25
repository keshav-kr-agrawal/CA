import { createContext, useContext, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError, call, codeBox, useData, useDebounced, useUpload } from './api.ts';
import { day, size } from './format.ts';
import { PRODUCT } from './brand.tsx';
import { X } from 'lucide-react';

export interface Me {
  mine: { mfa_enrolled: boolean; digest: boolean; email: string; recovery_left: number };
  user: { id: string; name: string; roles: string[]; perms: string[] };
  firm: any;
  people: { id: string; name: string; roles: string[]; status: string; approver: boolean }[];
  /** Repeating work this firm made for itself and gives to clients by name. */
  own: { code: string; name: string }[];
  today: string;
  session: string;
  mail: { email: boolean; inbound: string };
}
export const MeContext = createContext<Me>(null as any);
export const useMe = () => useContext(MeContext);
export const useCan = () => {
  const { user } = useMe();
  const has = (...r: string[]) => user.roles.some((x) => r.includes(x));
  const may = (p: string) => user.perms.includes(p);
  // What the server allows. A button hidden here is also refused there.
  return {
    admin: has('principal'), partner: has('principal', 'partner'), office: has('principal', 'partner', 'manager', 'admin') || may('assign_work') || may('see_all_clients'),
    add: may('add_clients'), edit: may('edit_clients'), share: may('share_clients'), assign: may('assign_work'), approve: may('approve_work'), message: may('message_clients'), fees: may('fees'), export: may('export'), dates: may('due_dates'), all: may('see_all_clients'),
  };
};

// ---- notices that appear after an action
type Note = { id: number; text: ReactNode; bad?: boolean };
let push: (n: Omit<Note, 'id'>) => void = () => {};
export const toast = (text: ReactNode, bad = false) => push({ text, bad });
export function Toasts() {
  const [list, set] = useState<Note[]>([]);
  useEffect(() => {
    let id = 0;
    push = (n) => {
      const x = { ...n, id: ++id };
      set((l) => [...l.slice(-2), x]);
      setTimeout(() => set((l) => l.filter((y) => y !== x)), n.bad ? 9000 : 6000);
    };
  }, []);
  return <div className="toasts" role="status">{list.map((n) => <div key={n.id} className={n.bad ? 'toast bad' : 'toast'}>{n.text}</div>)}</div>;
}
/** Run an action from a button: disables nothing, but reports the outcome either way. */
export async function act(fn: () => Promise<unknown>, done?: ReactNode | ((r: any) => ReactNode)): Promise<boolean> {
  try {
    const r = await fn();
    const text = typeof done === 'function' ? done(r) : done;
    if (text) toast(text);
    return true;
  } catch (e) {
    toast((e as Error).message, true);
    return false;
  }
}

export function Button({ children, busy, kind = 'plain', ...p }: { children: ReactNode; busy?: boolean; kind?: 'main' | 'plain' | 'quiet' | 'danger' } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" {...p} className={`btn ${kind} ${p.className ?? ''}`} disabled={p.disabled || busy}>{children}</button>;
}
/** A button that runs something on the server and cannot be pressed twice. */
export function ActionButton({ run, done, children, ...p }: { run: () => Promise<unknown>; done?: ReactNode | ((r: any) => ReactNode); children: ReactNode } & Omit<Parameters<typeof Button>[0], 'busy' | 'onClick'>) {
  const [busy, set] = useState(false);
  return <Button {...p} busy={busy} onClick={async () => { set(true); await act(run, done); set(false); }}>{children}</Button>;
}

export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (!ref.current!.open) ref.current!.showModal(); }, []);
  return (
    <dialog ref={ref} className={wide ? 'wide' : ''} onClose={onClose} onMouseDown={(e) => e.target === ref.current && onClose()}>
      <div className="dialog-in"><header><h2>{title}</h2><button type="button" className="x" aria-label="Close" onClick={onClose}><X className="i" /></button></header>{children}</div>
    </dialog>
  );
}
/** Opens a dialog from a button. The body gets a function that closes it. */
export function Popup({ label, title, kind, children, wide, disabled }: { label: ReactNode; title: string; kind?: 'main' | 'plain' | 'quiet' | 'danger'; wide?: boolean; disabled?: boolean; children: (close: () => void) => ReactNode }) {
  const [open, set] = useState(false);
  return <><Button kind={kind} disabled={disabled} onClick={() => set(true)}>{label}</Button>{open && <Dialog title={title} wide={wide} onClose={() => set(false)}>{children(() => set(false))}</Dialog>}</>;
}

/** Asks for a fresh code from the authenticator before something sensitive. One box serves the whole app. */
export function CodeBox() {
  const [answer, set] = useState<((ok: boolean) => void) | null>(null);
  useEffect(() => { codeBox.ask = () => new Promise<boolean>((done) => set(() => done)); return () => { codeBox.ask = null; }; }, []);
  if (!answer) return null;
  const end = (ok: boolean) => { set(null); answer(ok); };
  return <Dialog title="Is it still you?" onClose={() => end(false)}><Form submit="Continue" onSave={async (v) => { await call('POST', '/api/confirm', v); end(true); }}><p>Taking data out, or changing who gets in, needs a fresh code from your authenticator app. You will not be asked again for ten minutes.</p><Input label="6-digit code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required autoFocus /></Form></Dialog>;
}
/** A link to a file that needs a code first. */
export function Download({ href, children }: { href: string; children: ReactNode }) {
  return <Button onClick={() => void act(async () => { await call('GET', '/api/confirm'); location.assign(href); })}>{children}</Button>;
}

export type Values = Record<string, any>;
/** Plain HTML form. Reads named inputs, shows the server's own explanation when something is refused. */
export function Form({ onSave, children, submit = 'Save', kind = 'main', done, after }: { onSave: (v: Values) => Promise<unknown>; children: ReactNode; submit?: string; kind?: 'main' | 'danger'; done?: ReactNode | ((r: any) => ReactNode); after?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const v: Values = {};
    for (const el of Array.from(form.elements) as HTMLInputElement[]) {
      if (!el.name || el.type === 'submit') continue;
      if (el.type === 'checkbox') {
        if (el.dataset.list) (v[el.name] ??= []), el.checked && v[el.name].push(el.value);
        else v[el.name] = el.checked;
      } else if (el.type === 'radio') { if (el.checked) v[el.name] = el.value; }
      else if (el.type === 'number') v[el.name] = el.value === '' ? null : Number(el.value);
      else v[el.name] = el.value;
    }
    setBusy(true);
    setError('');
    try {
      const r = await onSave(v);
      const text = typeof done === 'function' ? done(r) : done;
      if (text) toast(text);
      after?.();
    } catch (x) {
      setError(x instanceof ApiError || x instanceof Error ? x.message : 'Something went wrong');
    }
    setBusy(false);
  };
  return <form onSubmit={go}>{children}{error && <p className="error" role="alert">{error}</p>}<div className="actions"><Button type="submit" kind={kind} busy={busy}>{submit}</Button></div></form>;
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}
type InputProps = { label: string; name: string; hint?: ReactNode } & React.InputHTMLAttributes<HTMLInputElement>;
export const Input = ({ label, hint, ...p }: InputProps) => <Field label={label} hint={hint}><input {...p} /></Field>;
export const Text = ({ label, hint, ...p }: { label: string; name: string; hint?: ReactNode } & React.TextareaHTMLAttributes<HTMLTextAreaElement>) => <Field label={label} hint={hint}><textarea rows={3} {...p} /></Field>;
export function Select({ label, hint, options, empty, ...p }: { label: string; name?: string; hint?: ReactNode; options: Record<string, string> | [string, string][]; empty?: string } & React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <Field label={label} hint={hint}><select {...p}>{empty !== undefined && <option value="">{empty}</option>}{(Array.isArray(options) ? options : Object.entries(options)).map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></Field>;
}
export const Check = ({ label, hint, ...p }: { label: ReactNode; hint?: ReactNode; name: string } & React.InputHTMLAttributes<HTMLInputElement>) => <label className="check"><input type="checkbox" {...p} /><span>{label}{hint && <small>{hint}</small>}</span></label>;
export function Person({ label = 'Person', name, roles, approver, empty, defaultValue, required }: { label?: string; name: string; roles?: string[]; approver?: boolean; empty?: string; defaultValue?: string | null; required?: boolean }) {
  const { people } = useMe();
  const list = people.filter((p) => p.status === 'active' && (!roles || p.roles.some((r) => roles.includes(r))) && (!approver || p.approver));
  return <Select label={label} name={name} empty={empty ?? 'Choose'} required={required} defaultValue={defaultValue ?? ''} options={list.map((p) => [p.id, p.name])} />;
}

/** Finds one client, or one entity inside a client, by typing part of a name, PAN or GSTIN. A firm can have lakhs, so nothing is listed in full. */
export interface Pick { id: string; name: string; client?: string; client_group_id?: string }
export const pickName = (p: Pick | null | undefined) => (!p ? '' : !p.client || p.client === p.name ? p.name : `${p.name} (${p.client})`);
export function ClientPick({ label, name, kind = 'client', group, required, value, onPick, hint, placeholder = 'Type a name, PAN or GSTIN' }: { label: string; name?: string; kind?: 'client' | 'entity'; group?: string; required?: boolean; value?: Pick | null; onPick?: (p: Pick | null) => void; hint?: ReactNode; placeholder?: string }) {
  const [picked, setPicked] = useState<Pick | null>(value ?? null);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const dq = useDebounced(q, 200);
  const r = useData<Pick[]>(open || group ? `/api/pick?kind=${kind}&q=${encodeURIComponent(open ? dq : '')}${group ? `&group=${group}` : ''}` : null);
  const list = r.data ?? [];
  const choose = (p: Pick | null) => { setPicked(p); setOpen(false); setQ(''); onPick?.(p); };
  // A client with a single entity needs no choosing.
  useEffect(() => { if (group && !picked && !open && list.length === 1) choose(list[0]!); }, [r.data]);
  const id = useId();
  return (
    <div className="field picker"><label htmlFor={id}>{label}</label>
      <input id={id} role="combobox" aria-expanded={open} aria-controls={`${id}-list`} autoComplete="off" required={required} placeholder={placeholder} value={open ? q : pickName(picked)}
        onFocus={() => { setOpen(true); setAt(0); }} onBlur={() => { setOpen(false); setQ(''); }} onChange={(e) => { setQ(e.target.value); setAt(0); setOpen(true); if (!e.target.value && picked) { setPicked(null); onPick?.(null); } }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setAt((a) => Math.min(list.length - 1, a + 1)); } else if (e.key === 'ArrowUp') { e.preventDefault(); setAt((a) => Math.max(0, a - 1)); }
          else if (e.key === 'Enter' && open) { e.preventDefault(); if (dq === q && list[at]) choose(list[at]!); } else if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); setOpen(false); setQ(''); }
        }} />
      {name && <input type="hidden" name={name} value={picked?.id ?? ''} />}
      {open && <div className="options" role="listbox" id={`${id}-list`}>
        {picked && !required && <button type="button" role="option" aria-selected={false} className="muted" onMouseDown={(e) => { e.preventDefault(); choose(null); }}>None</button>}
        {list.map((p, i) => <button type="button" key={p.id} role="option" aria-selected={i === at} className={i === at ? 'on' : ''} onMouseDown={(e) => { e.preventDefault(); choose(p); (document.activeElement as HTMLElement)?.blur(); }}>{pickName(p)}</button>)}
        {!list.length && <p className="small muted">{r.data ? 'No client you can see matches.' : 'Looking…'}</p>}
        {list.length === 20 && <p className="small muted">Keep typing to narrow this down.</p>}
      </div>}
      {hint && <small>{hint}</small>}
    </div>
  );
}
export const count = (n: number) => n.toLocaleString('en-IN');
/** Without a total, "older" is offered for as long as pages come back full. */
export function Pager({ page, size: per, total, got, go }: { page: number; size: number; total?: number; got: number; go: (page: number) => void }) {
  const more = total === undefined ? got === per : (page + 1) * per < total;
  if (!page && !more) return null;
  return <nav className="pager" aria-label="Pages"><Button disabled={!page} onClick={() => { go(page - 1); window.scrollTo(0, 0); }}>Previous</Button><span className="muted">{count(page * per + 1)} to {count(page * per + got)}{total !== undefined && ` of ${count(total)}`}</span><Button disabled={!more} onClick={() => { go(page + 1); window.scrollTo(0, 0); }}>Next</Button></nav>;
}

// ---- status. How we know something is always visible: solid for evidence, dashed for someone's word.
const STATUS: Record<string, [string, string]> = {
  not_started: ['Not started', ''], in_progress: ['In progress', 'go'], blocked: ['Blocked', 'risk'], in_review: ['In review', 'wait'], approved: ['Approved, not filed', 'wait'], filed: ['Filed', 'done'], verified: ['Verified', 'done'], closed: ['Closed', 'done'], cancelled: ['Cancelled', ''],
};
export function Status({ w }: { w: any }) {
  if (w.task_id === null) return <span className="chip risk">On hold</span>;
  // Tax is paid, not filed.
  const pays = /payment|instalment/i.test(w.title ?? '') && ({ approved: 'Approved, not paid', filed: 'Paid' } as Record<string, string>)[w.status];
  if (['filed', 'verified', 'closed'].includes(w.status) && w.filing_basis === 'staff') return <span className="chip word" title="Reported by a member of staff. There is no acknowledgement number.">{pays || STATUS[w.status]![0]}, on staff word</span>;
  if (w.status === 'filed' && w.verification_status === 'pending') return <span className="chip risk">Filed, not verified</span>;
  const [label, tone] = STATUS[w.status] ?? [w.status, ''];
  return <span className={`chip ${tone}`}>{w.status === 'in_review' && w.review_stage === 'sign' ? 'Waiting for signature' : pays || label}</span>;
}
/** A statutory date. Red once it has gone by with the work still open, wherever it is shown. */
export function Due({ w, today, year }: { w: any; today: string; year?: boolean }) {
  const late = w.is_open !== false && w.statutory_due < today;
  return <span className={`nowrap ${late ? 'risk-text' : ''}`}>{day(w.statutory_due, year)}{late && ', missed'}</span>;
}
export const Mono = ({ children }: { children: ReactNode }) => <span className="mono">{children}</span>;
export const Empty = ({ children }: { children: ReactNode }) => <p className="empty">{children}</p>;
/** The shape of what is coming. Appears only if the wait is long enough to notice. */
export function Bones({ rows = 7 }: { rows?: number }) {
  const [show, set] = useState(false);
  useEffect(() => { const t = setTimeout(() => set(true), 180); return () => clearTimeout(t); }, []);
  return <div className="bones" role="status" aria-label="Loading">{show && Array.from({ length: rows }, (_, i) => <i key={i} />)}</div>;
}
/** A person, recognisable at a glance down a long column. */
export function Who({ name }: { name: string | null | undefined }) {
  if (!name) return <span className="muted">Nobody yet</span>;
  return <span className="who"><span className="initials" aria-hidden="true">{name.split(' ').filter(Boolean).map((x) => x[0]).slice(0, 2).join('')}</span>{name}</span>;
}
export function Loading({ of }: { of: { data: unknown; error?: string } }) {
  return of.error ? <p className="error" role="alert">{of.error}</p> : <Bones />;
}
export function Page({ title, note, actions, children }: { title: ReactNode; note?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  useEffect(() => { if (typeof title === 'string') document.title = `${title} · ${PRODUCT}`; }, [title]);
  return <main><div className="page-head"><div><h1>{title}</h1>{note && <p className="note">{note}</p>}</div>{actions && <div className="page-actions">{actions}</div>}</div>{children}</main>;
}
export function Section({ title, actions, children }: { title: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return <section><div className="section-head"><h2>{title}</h2>{actions}</div>{children}</section>;
}
export function Load({ minutes, capacity }: { minutes: number; capacity: number }) {
  const k = capacity ? minutes / capacity : minutes ? 2 : 0;
  return <span className={k > 1 ? 'load over' : 'load'} role="img" aria-label={`${Math.round(k * 100)}% of weekly capacity`}><i style={{ width: `${Math.min(100, (k / 1.5) * 100)}%` }} /></span>;
}

export function Uploader({ base = '/api/uploads', meta, label = 'Upload', camera, kind = 'plain' }: { base?: string; meta: Record<string, unknown>; label?: string; camera?: boolean; kind?: 'main' | 'plain' | 'quiet' }) {
  const u = useUpload(base);
  const pick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length && (await u.start(files, meta))) toast(files.length === 1 ? 'Received' : `${files.length} files received`);
  };
  return (
    <span className="uploader">
      {u.busy ? <span className="progress"><progress value={u.busy.done} aria-label={`Uploading ${u.busy.name}`} />{u.busy.of > 1 ? `${u.busy.n} of ${u.busy.of}` : `${Math.round(u.busy.done * 100)}%`}</span> : (
        <><label className={`btn ${kind}`}>{label}<input type="file" multiple onChange={pick} accept=".pdf,image/*,.xlsx,.xls,.csv,.doc,.docx,.zip,.rar,.txt,.json,.xml" /></label>
        {camera && <label className={`btn ${kind} camera`}>Take photo<input type="file" accept="image/*" capture="environment" onChange={pick} /></label>}</>
      )}
      {u.error && <span className="error">{u.error}</span>}
    </span>
  );
}
export function DocLink({ d }: { d: any }) {
  const [open, set] = useState(false);
  if (d.purged_at) return <span className="muted">{d.filename} (deleted when its retention period ended)</span>;
  const inline = /^(application\/pdf|image\/(jpeg|png|webp)|text\/plain)$/.test(d.mime);
  const url = `/api/documents/${d.id}/file`;
  return <>
    {inline ? <button type="button" className="link" onClick={() => set(true)}>{d.filename}</button> : <a href={`${url}?download=1`}>{d.filename}</a>} <span className="muted small">{size(d.size)}{d.version > 1 ? `, version ${d.version}` : ''}</span>
    {open && <Dialog wide title={d.filename} onClose={() => set(false)}><div className="viewer">{d.mime.startsWith('image/') ? <img src={url} alt={d.filename} /> : <iframe src={url} title={d.filename} />}</div><div className="actions"><a className="btn plain" href={`${url}?download=1`}>Download</a></div></Dialog>}
  </>;
}
export const copy = (text: string, what = 'Link copied') => navigator.clipboard.writeText(text).then(() => toast(what), () => toast('Could not copy. Select the text and copy it by hand.', true));
