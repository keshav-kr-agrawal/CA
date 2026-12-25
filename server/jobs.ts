import { randomUUID } from 'node:crypto';
import { preAuth, tx, type Tx } from './db.ts';
import { sha256 } from './crypto.ts';
import { readDocument, setRetention } from './domain/documents.ts';
import { canEmail, chase, deliverEmail } from './domain/messages.ts';
import { dailyCalendar, runBulk } from './bulk.ts';
import { refreshRules } from './engine/refresh.ts';
import { morningEmails } from './digest.ts';
import { readFileApart } from './reading.ts';
import * as storage from './storage.ts';

const sys = (firmId: string, actor: string) => ({ firmId, system: true, actor });
const log = (what: string, e: unknown) => console.error(JSON.stringify({ level: 'error', job: what, message: (e as Error).message })); // message only: never client data
const running = new Map<string, Promise<unknown>>();
let stopping = false;
function once(key: string, fn: () => Promise<unknown>): Promise<unknown> {
  if (stopping || running.has(key)) return Promise.resolve();
  const p = fn().catch((e) => log(key, e)).finally(() => running.delete(key));
  running.set(key, p);
  return p;
}
/** Starts nothing new and waits for the email or document in hand. Call before closing the database pool. */
export async function stopJobs(): Promise<void> {
  stopping = true;
  await Promise.all(running.values());
}

/** A firm can be suspended while its work is under way. */
export const firmActive = async (t: Tx): Promise<boolean> => (await t.one('select status from firms'))?.status === 'active';

/** Sends queued email one at a time. Each message is claimed first, so a crash cannot send it twice; tick() reports the ones left hanging. */
export async function sendOutbox(firmId: string): Promise<number> {
  if (!canEmail()) return 0;
  let n = 0;
  for (;;) {
    if (stopping) return n;
    const m = await tx(sys(firmId, 'outbox'), async (t) => {
      if (!(await firmActive(t))) return undefined;
      const row = await t.one(`select * from messages where status='to_send' and channel='email' order by created_at limit 1 for update skip locked`);
      if (row) await t.q(`update messages set status='sending', sent_at=now() where id=$1`, [row.id]);
      return row;
    });
    if (!m) return n;
    try {
      const pid = await deliverEmail(m as any);
      await tx(sys(firmId, 'outbox'), (t) => t.q(`update messages set status='sent', provider_message_id=$2 where id=$1`, [m.id, pid]));
      n++;
    } catch (e) {
      await tx(sys(firmId, 'outbox'), (t) => t.q(`update messages set status='failed', sent_at=null, error=$2 where id=$1`, [m.id, String((e as Error).message).slice(0, 300)]));
    }
  }
}

export async function indexDocuments(firmId: string): Promise<number> {
  let n = 0;
  for (;;) {
    if (stopping) return n;
    const d = await tx(sys(firmId, 'text extraction'), async (t) => {
      const r = await t.one(`select id from documents where text_status='pending' and purged_at is null order by received_at limit 1`);
      return r ? await readDocument(t, r.id) : undefined;
    });
    if (!d) return n;
    let status = 'done';
    let body = '';
    try {
      const text = await readFileApart<string>('text', d.bytes, d.row.mime);
      body = (text ?? '').replaceAll('\0', '');
      if (text === null) status = 'failed'; // damaged, password-protected, or built to never finish
      else if (!body) status = 'none';
    } catch {
      status = 'failed';
    }
    const save = (st: string, text: string) => tx(sys(firmId, 'text extraction'), async (t) => {
      // Two copies of the app may read the same file at once; the second changes nothing.
      if (text) await t.q('insert into document_text (firm_id, document_id, client_group_id, body) values (app_firm(), $1, $2, $3) on conflict do nothing', [d.row.id, d.row.client_group_id, text]);
      await t.q('update documents set text_status=$2 where id=$1', [d.row.id, st]);
    });
    // One document that cannot be saved must not stop the ones after it. If the database is down, this fails too and all of them wait.
    await save(status, body).catch((e) => { log('text of one document', e); return save('failed', ''); });
    n++;
  }
}

/** Requests run inside a transaction, so give it a moment to commit before looking for work. */
export const kickOutbox = (firmId: string): void => void setTimeout(() => once(`outbox:${firmId}`, () => sendOutbox(firmId)), 300).unref();
/** The same for long work, which carries on a batch at a time. */
export const kickBulk = (firmId: string): void => void setTimeout(() => once(`bulk:${firmId}`, () => runBulk(firmId, () => stopping)), 300).unref();
export const kickTextExtraction = (firmId: string): void => void setTimeout(() => once(`text:${firmId}`, () => indexDocuments(firmId)), 300).unref();

/** Deletes documents of clients who have left once every retention clock has run out. The database refuses anything earlier. */
export async function purgeExpired(firmId: string): Promise<number> {
  for (let after = '00000000-0000-0000-0000-000000000000'; ; ) {
    const ids: string[] = await tx(sys(firmId, 'retention'), async (t) => {
      const batch = (await t.q('select id from documents where purged_at is null and id > $1 order by id limit 2000', [after])).map((d) => d.id);
      await setRetention(t, batch);
      return batch;
    });
    if (ids.length < 2000) break;
    after = ids.at(-1)!;
  }
  const due = await tx(sys(firmId, 'retention'), async (t) => {
    return t.q(`select d.id, d.storage_key, d.sha256, d.filename, d.client_group_id, d.retention_until from documents d join client_groups g on g.id = d.client_group_id
      where d.purged_at is null and g.status='exited' and g.legal_hold_reason is null and d.retention_until < app_today()`);
  });
  for (const d of due) {
    await tx(sys(firmId, 'retention'), async (t) => {
      await t.q('update documents set purged_at=now() where id=$1', [d.id]);
      await t.q('delete from document_text where document_id=$1', [d.id]);
      await t.insert('deletion_log', { id: randomUUID(), client_group_id: d.client_group_id, document_id: d.id, sha256: d.sha256, filename_hash: sha256(d.filename).toString('hex'), reason: 'Retention period ended after the client left', retention_until: d.retention_until });
    });
    await storage.remove(d.storage_key);
  }
  return due.length;
}

/** Reminders that follow the schedule the firm set. Off until the firm turns it on. */
export async function scheduledChase(firmId: string): Promise<number> {
  const due = await tx(sys(firmId, 'scheduled reminder'), async (t) => {
    const s = (await t.one('select settings from firms'))!.settings.chase ?? {};
    if (!s.enabled) return [];
    const every = Number(s.every_days ?? 4);
    const max = Number(s.max_reminders ?? 5);
    return t.q(
      `select c.client_group_id id from checklist_items c join tasks k on k.id = c.task_id
        where c.required and c.state in ('asked','rejected') and k.status in ('not_started','in_progress','blocked')
          and (select count(*) from messages m where m.client_group_id = c.client_group_id and m.kind='chase' and m.status in ('sent','sent_by_hand') and m.created_at >= c.asked_at - interval '1 minute') < $2
          and not exists (select 1 from messages m where m.client_group_id = c.client_group_id and m.kind='chase' and m.status <> 'dismissed' and m.created_at > now() - make_interval(days => $1))
        group by c.client_group_id`, [every, max]);
  });
  let sent = 0;
  for (let i = 0; i < due.length && !stopping; i += 100)
    sent += await tx(sys(firmId, 'scheduled reminder'), async (t) => (await chase(t, due.slice(i, i + 100).map((d) => d.id))).filter((r) => r.result === 'queued').length);
  return sent;
}

/** Remembers the last full check of the audit log. */
export const saveCheck = (t: Tx, r: any) => t.q('insert into audit_checks (firm_id, entries, head, broken_at) values ($1,$2,$3,$4) on conflict (firm_id) do update set entries=excluded.entries, head=excluded.head, broken_at=excluded.broken_at, checked_at=now()', [t.ctx.firmId, r.entries, r.head, r.broken_at]);

const DAILY: [string, (firmId: string) => Promise<unknown>][] = [
  ['calendar', async (f) => { const corrected = await tx(sys(f, 'starting rules'), refreshRules); return { corrected, ...(await dailyCalendar(f)) }; }],
  ['chase', scheduledChase],
  ['retention', purgeExpired],
  ['audit', (f) => tx(sys(f, 'audit check'), async (t) => { const r = (await t.one('select * from audit_verify()'))!; await saveCheck(t, r); return r; })],
  ['expiry', (f) => tx(sys(f, 'expiry'), (t) => t.run(`update dsc_tokens set status='expired' where status='active' and expires_on < app_today()`))],
  ['morning-email', (f) => morningEmails(f, () => stopping)],
  ['old-notices', (f) => tx(sys(f, 'cleanup'), (t) => t.run(`delete from notifications where created_at < now() - interval '180 days'`))],
  ['stale-uploads', (f) => tx(sys(f, 'cleanup'), async (t) => {
    const old = await t.q(`delete from uploads where document_id is null and created_at < now() - interval '3 days' returning id`);
    for (const u of old) await storage.remove(`parts/${f}/${u.id}`);
    return old.length;
  })],
];

/** Runs each daily job once per firm per day, after 06:00 IST. Several servers can run this; the job_runs row decides who does the work. */
export async function tick(): Promise<void> {
  const hour = Number(new Date().toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hour12: false }));
  for (const { id: firmId } of await preAuth<{ id: string }>('select all_firm_ids() id', [])) {
    if (hour >= 6)
      for (const [name, fn] of DAILY)
        await once(`${name}:${firmId}`, async () => {
          const mine = await tx(sys(firmId, 'scheduler'), (t) => t.run('insert into job_runs (firm_id, job, day) values ($1,$2,app_today()) on conflict do nothing', [firmId, name]));
          if (!mine) return;
          const result = await fn(firmId).catch((e) => ({ error: String(e.message).slice(0, 300) }));
          await tx(sys(firmId, 'scheduler'), (t) => t.q('update job_runs set finished_at=now(), result=$2 where job=$1 and day=app_today()', [name, JSON.stringify(result ?? null)]));
        });
    await tx(sys(firmId, 'outbox'), (t) => t.q(`update messages set status='failed', error='Interrupted while sending. It may have gone out; check before sending again.' where status='sending' and sent_at < now() - interval '10 minutes'`));
    void once(`bulk:${firmId}`, () => runBulk(firmId, () => stopping));
    await once(`outbox:${firmId}`, () => sendOutbox(firmId));
    await once(`text:${firmId}`, () => indexDocuments(firmId));
  }
}
