import { randomUUID } from 'node:crypto';
import type { Tx } from '../db.ts';
import { sha256 } from '../crypto.ts';
import { fail, found } from '../errors.ts';
import * as storage from '../storage.ts';

/** Decide the type from the bytes, not from what the sender claims. */
export function sniff(b: Buffer, name: string): string | null {
  const hex = b.subarray(0, 12).toString('hex');
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (b.subarray(0, 1024).includes('%PDF-')) return 'application/pdf';
  if (hex.startsWith('ffd8ff')) return 'image/jpeg';
  if (hex.startsWith('89504e470d0a1a0a')) return 'image/png';
  if (hex.startsWith('52494646') && b.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  if (b.subarray(4, 8).toString() === 'ftyp' && /^(heic|heix|mif1|hevc)/.test(b.subarray(8, 12).toString())) return 'image/heic';
  if (hex.startsWith('504b0304'))
    return { xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }[ext] ?? 'application/zip';
  if (hex.startsWith('d0cf11e0')) return ext === 'doc' ? 'application/msword' : 'application/vnd.ms-excel';
  if (hex.startsWith('52617221')) return 'application/vnd.rar';
  if (['csv', 'txt', 'json', 'xml', 'fvu'].includes(ext) && !b.subarray(0, 4096).includes(0)) return { json: 'application/json', csv: 'text/csv', xml: 'text/xml' }[ext] ?? 'text/plain';
  return null;
}
export const cleanName = (n: string): string => n.replace(/[\x00-\x1f\x7f/\\<>:"|?*]/g, '_').replace(/^\.+/, '_').trim().slice(0, 180) || 'file';

export interface NewDocument {
  groupId: string | null;
  entityId?: string | null;
  taskId?: string | null;
  itemId?: string | null;
  supersedesId?: string | null;
  source: 'upload' | 'client_link' | 'email' | 'whatsapp' | 'portal' | 'import' | 'share';
  filename: string;
  bytes: Buffer;
  userId?: string | null;
  linkId?: string | null;
}

/** Stores the original bytes once per client entity and files them against the checklist item. */
export async function addDocument(t: Tx, d: NewDocument): Promise<{ id: string; duplicate: boolean }> {
  const filename = cleanName(d.filename);
  const mime = sniff(d.bytes, filename) ?? fail(415, `${filename}: this kind of file is not accepted. Send a PDF, photo, Excel, Word, CSV or zip file.`);
  let entityId = d.entityId ?? null;
  let taskId = d.taskId ?? null;
  if (d.itemId) {
    const item = found(await t.one('select c.id, c.task_id, k.entity_id, c.client_group_id from checklist_items c join tasks k on k.id = c.task_id where c.id=$1', [d.itemId]), 'Checklist item not found');
    if (item.client_group_id !== d.groupId) fail(404, 'Checklist item not found');
    taskId = item.task_id;
    entityId = item.entity_id;
  } else if (taskId) {
    const k = found(await t.one('select entity_id, client_group_id from tasks where id=$1', [taskId]), 'Task not found');
    if (k.client_group_id !== d.groupId) fail(404, 'Task not found');
    entityId = k.entity_id;
  }
  const digest = sha256(d.bytes).toString('hex');
  const receive = async (docId: string) => {
    if (d.itemId) await receiveItem(t, d.itemId, docId);
  };
  const same = await t.one(`select id from documents where client_group_id is not distinct from $1 and entity_id is not distinct from $2 and sha256=$3 and purged_at is null`, [d.groupId, entityId, digest]);
  if (same) {
    await receive(same.id);
    return { id: same.id, duplicate: true };
  }
  let version = 1;
  if (d.supersedesId) version = found(await t.one('select version from documents where id=$1 and client_group_id=$2', [d.supersedesId, d.groupId]), 'Earlier version not found').version + 1;
  const id = randomUUID();
  const storageKey = `files/${t.ctx.firmId}/${id.slice(0, 2)}/${id}`;
  await storage.put(await storage.firmKey(t), storageKey, d.bytes);
  await t.insert('documents', {
    id, client_group_id: d.groupId, entity_id: entityId, task_id: taskId, checklist_item_id: d.itemId ?? null, uploaded_by: d.userId ?? null, upload_link_id: d.linkId ?? null,
    source: d.source, filename, mime, size: d.bytes.length, storage_key: storageKey, sha256: digest, version, supersedes_id: d.supersedesId ?? null,
    is_client_visible: d.source === 'client_link', // a tracker belongs to no client, and searching it would show every client's name
    text_status: d.groupId && (mime === 'application/pdf' || mime.startsWith('text/')) ? 'pending' : 'none',
  });
  await setRetention(t, [id]);
  await receive(id);
  return { id, duplicate: false };
}

/** Marks the item received, and with it the same document wanted by other open work for the same entity, registration and period. */
export async function receiveItem(t: Tx, itemId: string, documentId: string): Promise<void> {
  await t.q(
    `update checklist_items set state='received', received_at=now(), received_document_id=$2, rejected_reason=null, waived_by=null, waived_at=null, waived_reason=null
      where id=$1 or id in (
        select s.id from checklist_items c join tasks k on k.id = c.task_id join obligations o on o.id = k.obligation_id
          join obligations p on p.entity_id = o.entity_id and p.period_key = o.period_key and p.registration_id is not distinct from o.registration_id
          join tasks x on x.obligation_id = p.id and x.status in ('not_started','in_progress','blocked')
          join checklist_items s on s.task_id = x.id and s.label = c.label and s.state in ('not_asked','asked','rejected')
         where c.id=$1)`, [itemId, documentId]);
}

export async function readDocument(t: Tx, id: string): Promise<{ row: any; bytes: Buffer }> {
  const row = found(await t.one('select * from documents where id=$1', [id]), 'Document not found');
  if (row.purged_at) fail(410, 'This document was deleted when its retention period ended');
  return { row, bytes: await storage.get(await storage.firmKey(t), row.storage_key) };
}

/**
 * The date before which a document may not be deleted: the latest of the clocks that apply to it.
 * Years come from firms.settings.retention, which the firm must confirm (README section 12, item 6).
 */
export async function setRetention(t: Tx, ids: string[]): Promise<void> {
  await t.q(
    `update documents d set retention_until = r.until, retention_basis = r.basis from (
       select d.id, x.until, x.basis from documents d
       left join tasks k on k.id = d.task_id left join obligations o on o.id = k.obligation_id cross join firms f
       cross join lateral (
         select c.until, c.basis from (values
           ((coalesce((select max(signed_on) from udins u where u.task_id = k.id and u.revoked_at is null), case when k.requires_udin then k.due_on end)
              + make_interval(years => coalesce((f.settings #>> '{retention,audit_years}')::int, 7)))::date, 'Audit documentation (SQC 1)'),
           (case when o.portal = 'gst' then ((make_date(extract(year from o.period_end - interval '3 months')::int + 1, 12, 31))
              + make_interval(months => coalesce((f.settings #>> '{retention,gst_months}')::int, 72)))::date end, 'GST records'),
           (((coalesce(o.period_end, d.received_at::date)) + make_interval(years => coalesce((f.settings #>> '{retention,income_tax_years}')::int, 8)))::date, 'Income tax records')
         ) c(until, basis) where c.until is not null order by c.until desc limit 1) x
       where d.id = any($1)) r where r.id = d.id and (d.retention_until is distinct from r.until or d.retention_basis is distinct from r.basis)`, [ids]);
}

/** Pulls searchable text out of PDFs. A scan without a text layer ends up as 'none', never as a guess. */
export async function extractText(bytes: Buffer, mime: string): Promise<string> {
  if (mime !== 'application/pdf') return bytes.toString('utf8').slice(0, 1_000_000);
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, useSystemFonts: false, verbosity: 0 } as any);
  const pdf = await task.promise;
  let out = '';
  for (let n = 1; n <= Math.min(pdf.numPages, 300) && out.length < 1_000_000; n++) {
    const content = await (await pdf.getPage(n)).getTextContent();
    out += `${content.items.map((i: any) => i.str ?? '').join(' ')}\n`;
  }
  await task.destroy();
  return out.trim();
}
