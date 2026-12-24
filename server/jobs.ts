import { randomUUID } from 'node:crypto';
import { preAuth, tx } from './db.ts';
import { sha256 } from './crypto.ts';
import { extractText, readDocument, setRetention } from './domain/documents.ts';
import { canEmail, chase, deliverEmail } from './domain/messages.ts';
import { syncObligations } from './engine/sync.ts';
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

/** Sends queued email one at a time. Each message is claimed first, so a crash cannot send it twice; tick() reports the ones left hanging. */
export async function sendOutbox(firmId: string): Promise<number> {
  if (!canEmail()) return 0;
  let n = 0;
  for (;;) {
    if (stopping) return n;
    const m = await tx(sys(firmId, 'outbox'), async (t) => {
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
      body = (await extractText(d.bytes, d.row.mime)).replaceAll('\0', '');
      if (!body) status = 'none';
    } catch {
      status = 'failed'; // damaged or password-protected
    }
    const save = (st: string, text: string) => tx(sys(firmId, 'text extraction'), async (t) => {
      if (text) await t.insert('document_text', { document_id: d.row.id, client_group_id: d.row.client_group_id, body: text });
      await t.q('update documents set text_status=$2 where id=$1', [d.row.id, st]);
    });
    // One document that cannot be saved must not stop the ones after it. If the database is down, this fails too and all of them wait.
    await save(status, body).catch((e) => { log('text of one document', e); return save('failed', ''); });
    n++;
  }
}

/** Requests run inside a transaction, so give it a moment to commit before looking for work. */
export const kickOutbox = (firmId: string): void => void setTimeout(() => once(`outbox:${firmId}`, () => sendOutbox(firmId)), 300).unref();
export const kickTextExtraction = (firmId: string): void => void setTimeout(() => once(`text:${firmId}`, () => indexDocuments(firmId)), 300).unref();

/** Deletes documents of clients who have left once every retention clock has run out. The database refuses anything earlier. */
export async function purgeExpired(firmId: string): Promise<number> {
  const due = await tx(sys(firmId, 'retention'), async (t) => {
    await setRetention(t, (await t.q('select d.id from documents d where purged_at is null')).map((d) => d.id));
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
  return tx(sys(firmId, 'scheduled reminder'), async (t) => {
    const s = (await t.one('select settings from firms'))!.settings.chase ?? {};
    if (!s.enabled) return 0;
    const every = Number(s.every_days ?? 4);
    const max = Number(s.max_reminders ?? 5);
    const due = await t.q(
      `select c.client_group_id id from checklist_items c join tasks k on k.id = c.task_id
        where c.required and c.state in ('asked','rejected') and k.status in ('not_started','in_progress','blocked')
          and (select count(*) from messages m where m.client_group_id = c.client_group_id and m.kind='chase' and m.status in ('sent','sent_by_hand') and m.created_at >= c.asked_at - interval '1 minute') < $2
          and not exists (select 1 from messages m where m.client_group_id = c.client_group_id and m.kind='chase' and m.status <> 'dismissed' and m.created_at > now() - make_interval(days => $1))
        group by c.client_group_id`, [every, max]);
    return (await chase(t, due.map((d) => d.id))).filter((r) => r.result === 'queued').length;
  });
}

const DAILY: [string, (firmId: string) => Promise<unknown>][] = [
  ['calendar', (f) => tx(sys(f, 'daily calendar'), (t) => syncObligations(t))],
  ['chase', scheduledChase],
  ['retention', purgeExpired],
  ['expiry', (f) => tx(sys(f, 'expiry'), (t) => t.run(`update dsc_tokens set status='expired' where status='active' and expires_on < app_today()`))],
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
    await once(`outbox:${firmId}`, () => sendOutbox(firmId));
    await once(`text:${firmId}`, () => indexDocuments(firmId));
  }
}
