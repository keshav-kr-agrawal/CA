import { randomUUID } from 'node:crypto';
import { tx, type Tx } from './db.ts';
import { AppError } from './errors.ts';
import { can, loadUser, PERMISSIONS, type Perm, type User } from './http.ts';
import { firmActive, kickBulk } from './jobs.ts';
import { syncObligations, type SyncResult } from './engine/sync.ts';

/**
 * Long work, done a batch at a time in the background. Each batch and the note of how far it got are saved in one
 * transaction, so after a crash or a restart the job carries on from the last batch: nothing is skipped or done twice.
 */
export interface Job { id: string; kind: Kind; params: any; total: number; done: number; cursor: string | null; result: any; created_by: string }
export type Kind = 'calendar' | 'import' | 'allocate' | 'assign' | 'chase' | 'bill' | 'issue';
/** These act for a person and see only what that person may see. The others keep the whole firm in order. */
const AS_PERSON: Kind[] = ['allocate', 'assign', 'chase', 'bill', 'issue'];
export interface Step { cursor: string | null; done: number; result?: any; finished: boolean }
export const STEPS = {} as Record<Kind, (t: Tx, job: Job) => Promise<Step>>;

export async function startJob(t: Tx, kind: Kind, label: string, params: unknown, total: number): Promise<{ job: string }> {
  const id = randomUUID();
  await t.insert('bulk_jobs', { id, kind, label, params: params as any, total, created_by: t.ctx.userId });
  kickBulk(t.ctx.firmId);
  return { job: id };
}

/** The person who started a job, checked again at every step: a permission taken away stops the job. */
export async function person(t: Tx, id: string, need: Perm): Promise<User> {
  const u = await loadUser(t, id);
  if (!u || !can(u, need)) throw new AppError(403, `Stopped: the person who started this no longer has permission (${PERMISSIONS[need].toLowerCase()})`);
  return u;
}

/** Runs every waiting job of one firm. A job whose server died is picked up again after two minutes of silence. */
export async function runBulk(firmId: string, stopping: () => boolean): Promise<void> {
  const sys = { firmId, system: true, actor: 'background job' };
  while (!stopping()) {
    const job = await tx(sys, (t) => t.one<Job>(`update bulk_jobs set state='running', touched_at=now() where id = (
        select id from bulk_jobs where state='queued' or (state='running' and touched_at < now() - interval '2 minutes') order by created_at limit 1 for update skip locked) returning *`));
    if (!job) return;
    try {
      for (let finished = false, waiting = false; !finished; ) {
        // Shutting down, or the firm was suspended: it carries on from here later.
        if (stopping() || waiting) { await tx(sys, (t) => t.q(`update bulk_jobs set state='queued' where id=$1`, [job.id])); return; }
        await tx({ firmId, userId: job.created_by, system: !AS_PERSON.includes(job.kind), actor: 'background job' }, async (t) => {
          if (!(await firmActive(t))) { waiting = true; return; }
          const s = await STEPS[job.kind](t, job);
          job.cursor = s.cursor;
          job.done += s.done;
          job.result = s.result ?? job.result;
          finished = s.finished;
          await t.q(`update bulk_jobs set cursor=$2, done=$3, result=$4, touched_at=now(), state=$5, finished_at=case when $5='done' then now() end where id=$1`, [job.id, job.cursor, job.done, JSON.stringify(job.result), finished ? 'done' : 'running']);
        });
      }
    } catch (e) {
      if (!(e instanceof AppError)) console.error(JSON.stringify({ level: 'error', job: job.kind, code: (e as any).code, message: (e as any).code ? undefined : (e as Error).message }));
      const why = e instanceof AppError ? e.message : 'Something went wrong. What was finished before this is saved.';
      await tx(sys, (t) => t.q(`update bulk_jobs set state='failed', error=$2, finished_at=now() where id=$1`, [job.id, why]));
    }
  }
}

// ---- the calendar for a whole firm
const BATCH = 250;
type SyncOptions = Omit<NonNullable<Parameters<typeof syncObligations>[1]>, 'entityIds'>;
const add = (a: Partial<SyncResult>, b: SyncResult): SyncResult => Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v + ((a as any)[k] ?? 0)])) as any;

async function nextEntities(t: Tx, after: string | null): Promise<string[]> {
  return (await t.q(`select id from entities where status='active' and ($1::uuid is null or id > $1) order by id limit ${BATCH}`, [after])).map((e) => e.id);
}
STEPS.calendar = async (t, job) => {
  const ids = await nextEntities(t, job.cursor);
  const r = ids.length ? await syncObligations(t, { ...job.params, entityIds: ids }) : null;
  return { cursor: ids.at(-1) ?? job.cursor, done: ids.length, result: r ? add(job.result, r) : job.result, finished: ids.length < BATCH };
};

/** A change that can touch every client: at once in a small firm, in the background in a large one. */
export async function syncFirm(t: Tx, opts: SyncOptions, label: string): Promise<{ sync: SyncResult; moved: number } | { job: string }> {
  const n = await t.asSystem(async () => (await t.one(`select count(*)::int n from entities where status='active'`))!.n as number);
  if (n > BATCH) return startJob(t, 'calendar', label, opts, n);
  const sync = await syncObligations(t, opts);
  return { sync, moved: sync.moved };
}
/** The daily run, in batches of its own so that no single transaction covers the firm. */
export async function dailyCalendar(firmId: string): Promise<SyncResult> {
  let total = {} as SyncResult;
  for (let after: string | null = null; ; ) {
    const ids: string[] = await tx({ firmId, system: true, actor: 'daily calendar' }, async (t) => {
      const batch = await nextEntities(t, after);
      if (batch.length || after === null) total = add(total, await syncObligations(t, { entityIds: batch }));
      return batch;
    });
    if (ids.length < BATCH) return total;
    after = ids.at(-1)!;
  }
}
