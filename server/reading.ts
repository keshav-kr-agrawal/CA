import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { constants, setPriority } from 'node:os';
import { fileURLToPath } from 'node:url';
import { AppError } from './errors.ts';

const READER = fileURLToPath(new URL('./reader.ts', import.meta.url));
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const LIMIT = {
  text: { seconds: 20, megabytes: 700, output: 8e6 },
  sheet: { seconds: 60, megabytes: 2000, output: 120e6 },
  statement: { seconds: 60, megabytes: 2000, output: 120e6 },
};

/** At most two files of each kind are read at a time, whoever they belong to. */
const slots = { text: { free: 2, waiting: [] as (() => void)[] }, sheet: { free: 2, waiting: [] as (() => void)[] }, statement: { free: 2, waiting: [] as (() => void)[] } };
async function slot<T>(kind: keyof typeof LIMIT, wait: boolean, fn: () => Promise<T>): Promise<T> {
  const s = slots[kind];
  if (s.free > 0) s.free--;
  else if (!wait) throw new AppError(429, 'Other files are being read right now. Try again in a minute.');
  else await new Promise<void>((r) => s.waiting.push(r)); // the slot is handed over, not freed
  try { return await fn(); } finally { const next = s.waiting.shift(); if (next) next(); else s.free++; }
}

/**
 * Reads a file in a process of its own. A file built to take hours or all the memory costs one slot for a few seconds;
 * the server keeps answering everybody else. Null means it could not be read or went over the limit.
 */
export function readFileApart<T>(kind: keyof typeof LIMIT, bytes: Buffer, name: string, wait = true): Promise<T | null> {
  return slot(kind, wait, () => new Promise<T | null>((resolve, reject) => {
    const limit = LIMIT[kind];
    const child = spawn(process.execPath, ['--permission', `--allow-fs-read=${ROOT}`, '--no-warnings', `--max-old-space-size=${limit.megabytes}`, READER, kind, name], { env: { NODE_ENV: 'production' }, stdio: ['pipe', 'pipe', 'ignore'] });
    try { setPriority(child.pid!, constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* it ended already */ }
    const out: Buffer[] = [];
    let size = 0;
    const kill = () => child.kill('SIGKILL');
    const timer = setTimeout(kill, limit.seconds * 1000);
    // The heap limit above does not count buffers, so the real size is watched too (Linux only; elsewhere the time limit does the work).
    const watch = setInterval(() => void readFile(`/proc/${child.pid}/statm`, 'utf8').then((s) => { if (Number(s.split(' ')[1]) * 4096 > limit.megabytes * 1e6) kill(); }, () => {}), 100);
    child.stdout.on('data', (d: Buffer) => { size += d.length; if (size > limit.output) kill(); else out.push(d); });
    child.stdin.on('error', () => {}); // it was stopped before it had read everything
    child.on('error', (e) => { clearTimeout(timer); clearInterval(watch); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      clearInterval(watch);
      if (code !== 0 || size > limit.output) return resolve(null);
      const r = JSON.parse(Buffer.concat(out).toString('utf8'));
      if (r.error) return reject(new AppError(r.error.status, r.error.message));
      resolve(r.ok ?? null);
    });
    child.stdin.end(bytes);
  }));
}
