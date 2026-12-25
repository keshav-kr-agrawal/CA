import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

export class ApiError extends Error {
  status: number;
  detail: any;
  constructor(status: number, message: string, detail?: any) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

/** Shows the box that asks for an authenticator code. Filled in by <CodeBox />; answers true once the code was right. */
export const codeBox: { ask: (() => Promise<boolean>) | null } = { ask: null };

export async function call<T = any>(method: string, url: string, body?: unknown, type?: string): Promise<T> {
  let r: Response;
  try {
    r = await fetch(url, { method, headers: { 'x-ca': '1', ...(body === undefined ? {} : { 'content-type': type ?? 'application/json' }) }, body: body === undefined ? undefined : type ? (body as BodyInit) : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, 'No connection. Check your internet and try again.');
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    // Something sensitive: ask for a code, then do what was asked for in the first place.
    if (r.status === 403 && data.detail?.confirm && codeBox.ask) {
      if (await codeBox.ask()) return call<T>(method, url, body, type);
      throw new ApiError(403, 'Cancelled. Nothing was changed.');
    }
    if (r.status === 401 && !url.startsWith('/api/login') && !url.startsWith('/api/mfa') && url !== '/api/confirm' && url !== '/api/me') signedOut.fire();
    throw new ApiError(r.status, data.error ?? 'Something went wrong', data.detail);
  }
  return data;
}

function signal() {
  let n = 0;
  const subs = new Set<() => void>();
  return { fire: () => { n++; subs.forEach((f) => f()); }, on: (f: () => void) => { subs.add(f); return () => void subs.delete(f); }, get: () => n };
}
export const signedOut = signal();
/** Every change to data refreshes every list on screen, so a count can never go stale next to the thing it counts. */
const changed = signal();

export async function send<T = any>(method: string, url: string, body: unknown = {}): Promise<T> {
  const r = await call<T>(method, url, body);
  changed.fire();
  return r;
}
export const refresh = changed.fire;

export function useData<T = any>(url: string | null): { data: T | undefined; error: string | undefined; loading: boolean } {
  const version = useSyncExternalStore(changed.on, changed.get);
  const [state, set] = useState<{ url: string | null; data?: T; error?: string }>({ url: null });
  const latest = useRef(0);
  useEffect(() => {
    if (!url) return;
    const mine = ++latest.current;
    call<T>('GET', url).then(
      (data) => mine === latest.current && set({ url, data }),
      (e) => mine === latest.current && set((s) => ({ url, data: s.url === url ? s.data : undefined, error: e.message })),
    );
  }, [url, version]);
  const current = state.url === url;
  return { data: current ? state.data : undefined, error: current ? state.error : undefined, loading: !!url && !current };
}

export function useDebounced<T>(v: T, ms = 250): T {
  const [d, set] = useState(v);
  useEffect(() => {
    const t = setTimeout(() => set(v), ms);
    return () => clearTimeout(t);
  }, [v, ms]);
  return d;
}

// ---- uploads: photos are shrunk on the phone, then sent in parts that survive a dropped connection

async function shrink(f: File): Promise<Blob> {
  if (!/^image\/(jpeg|png|webp)$/.test(f.type) || f.size < 700_000) return f;
  try {
    const img = await createImageBitmap(f);
    const k = Math.min(1, 2200 / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * k);
    c.height = Math.round(img.height * k);
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    img.close();
    const out = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.82));
    return out && out.size < f.size ? out : f;
  } catch {
    return f;
  }
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function upload(base: string, file: File, meta: Record<string, unknown>, onProgress: (fraction: number) => void): Promise<{ document_id: string; duplicate?: boolean }> {
  const blob = await shrink(file);
  const filename = blob === file ? file.name : file.name.replace(/\.\w+$/, '') + '.jpg';
  const retry = async <T,>(fn: () => Promise<T>): Promise<T> => {
    for (let n = 0; ; n++) {
      try {
        return await fn();
      } catch (e) {
        if (!(e instanceof ApiError) || (e.status !== 0 && e.status < 500) || n >= 8) throw e;
        if (!navigator.onLine) await Promise.race([new Promise((r) => addEventListener('online', r, { once: true })), wait(60_000)]);
        else await wait(Math.min(15_000, 700 * 2 ** n));
      }
    }
  };
  const u = await retry(() => call('POST', base, { ...meta, filename, size: blob.size }));
  let r: any = { received: 0 };
  while (!r.document_id) {
    const from = r.received;
    r = await retry(() => call('PUT', `${base}/${u.id}?offset=${from}`, blob.slice(from, from + u.chunk), 'application/octet-stream'));
    onProgress(r.received / blob.size);
  }
  return r;
}

export function useUpload(base: string) {
  const [busy, setBusy] = useState<{ name: string; done: number; n: number; of: number } | null>(null);
  const [error, setError] = useState('');
  const start = useCallback(async (files: File[], meta: Record<string, unknown>) => {
    setError('');
    const failed: string[] = [];
    for (const [i, f] of files.entries()) {
      setBusy({ name: f.name, done: 0, n: i + 1, of: files.length });
      try {
        await upload(base, f, meta, (done) => setBusy({ name: f.name, done, n: i + 1, of: files.length }));
      } catch (e) {
        failed.push(e instanceof ApiError ? e.message : 'Upload failed');
      }
    }
    setBusy(null);
    if (failed.length) setError([...new Set(failed)].join(' '));
    refresh();
    return failed.length === 0;
  }, [base]);
  return { busy, error, start };
}
