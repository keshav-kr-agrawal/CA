import type { FastifyInstance, FastifyReply } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { config } from '../config.ts';
import { readLinkToken } from '../crypto.ts';
import { preAuth, tx, type Tx } from '../db.ts';
import { addDocument, cleanName, readDocument, setRetention, receiveItem } from '../domain/documents.ts';
import { clientLink } from '../domain/links.ts';
import { fail, found } from '../errors.ts';
import { blank, limiter, onlyMine, route, text, uuid } from '../http.ts';
import { logo } from '../logo.ts';
import * as storage from '../storage.ts';
import { kickTextExtraction } from '../jobs.ts';
import { admins, tell } from '../tell.ts';

export const CHUNK = 512 * 1024;
/** What one client, and all clients of a firm together, can send through links in a day. A link needs no sign-in, so it must not be able to fill the disk. */
const LINK_DAY = 2e9;
const FIRM_DAY = 20e9;

const startInput = z.object({
  filename: text(300), size: z.number().int().min(1).max(config.maxFileBytes, 'Files can be up to 60 MB'),
  client_group_id: uuid.optional(), entity_id: blank(uuid), task_id: blank(uuid), item_id: blank(uuid), supersedes_id: blank(uuid),
  source: z.enum(['upload', 'share', 'whatsapp']).default('upload'),
});

/** Resumable upload: start, PUT 512 KB parts in order, and ask for `received` after a dropped connection. */
async function startUpload(t: Tx, b: z.output<typeof startInput>, who: { userId?: string; linkId?: string; groupId: string; source: string }) {
  const id = randomUUID();
  await t.insert('uploads', { id, client_group_id: who.groupId, entity_id: b.entity_id, task_id: b.task_id, checklist_item_id: b.item_id, supersedes_id: b.supersedes_id,
    link_id: who.linkId, user_id: who.userId, source: who.source, filename: cleanName(b.filename), size: b.size });
  return { id, received: 0, chunk: CHUNK };
}
async function putPart(t: Tx, id: string, offset: number, bytes: Buffer, who: { userId?: string; linkId?: string }) {
  const u = found(await t.one('select * from uploads where id=$1 and user_id is not distinct from $2 and link_id is not distinct from $3 for update', [id, who.userId ?? null, who.linkId ?? null]), 'Upload not found');
  if (u.document_id) return { received: u.size, document_id: u.document_id };
  if (offset !== u.received) return { received: u.received }; // a retry of a part we already have: tell the sender where to carry on
  if (!bytes.length || bytes.length > CHUNK || offset + bytes.length > u.size) fail(422, 'Bad part');
  const key = await storage.firmKey(t);
  const dir = `parts/${t.ctx.firmId}/${u.id}`;
  await storage.put(key, `${dir}/${u.parts}`, bytes);
  const received = offset + bytes.length;
  if (received < u.size) {
    await t.q('update uploads set received=$2, parts=parts+1 where id=$1', [id, received]);
    return { received };
  }
  const parts: Buffer[] = [];
  for (let i = 0; i <= u.parts; i++) parts.push(await storage.get(key, `${dir}/${i}`));
  const doc = await addDocument(t, { groupId: u.client_group_id, entityId: u.entity_id, taskId: u.task_id, itemId: u.checklist_item_id, supersedesId: u.supersedes_id, source: u.source, filename: u.filename, bytes: Buffer.concat(parts), userId: u.user_id, linkId: u.link_id });
  await t.q('update uploads set received=$2, parts=parts+1, document_id=$3 where id=$1', [id, received, doc.id]);
  // Whoever prepares the work hears about it once, however many files come.
  if (who.linkId && !doc.duplicate) {
    const k = await t.one(`select k.id, k.assigned_to from documents d join tasks k on k.id = d.task_id where d.id=$1 and not exists (select 1 from notifications n where n.task_id = k.id and n.kind='client_sent' and n.read_at is null)`, [doc.id]);
    if (k) await tell(t, [k.assigned_to], 'client_sent', { task: k.id });
  }
  await storage.remove(dir);
  kickTextExtraction(t.ctx.firmId);
  return { received, document_id: doc.id, duplicate: doc.duplicate };
}

const INLINE = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'text/plain'];
export function sendFile(reply: FastifyReply, name: string, mime: string, bytes: Buffer, download = false) {
  const inline = !download && INLINE.includes(mime);
  return reply
    .header('content-type', mime.startsWith('text/') ? 'text/plain; charset=utf-8' : mime)
    .header('content-disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}`)
    .header('cache-control', 'private, no-store')
    .header('x-frame-options', 'SAMEORIGIN')
    .header('content-security-policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; object-src 'self'; frame-ancestors 'self'")
    .send(bytes);
}

export const DOCUMENTS_A_DAY = 500;
/** Counts what one person opens in a day. Admins hear when it is unusual, and at the limit it stops until tomorrow or until an admin raises it. */
async function countOpen(t: Tx, userId: string, name: string): Promise<void> {
  const max = Number((await t.one(`select settings ->> 'documents_a_day' n from firms`))!.n ?? DOCUMENTS_A_DAY);
  const n = (await t.one('insert into document_opens (firm_id, user_id, day, n) values ($1,$2,app_today(),1) on conflict (user_id, day) do update set n = document_opens.n + 1 returning n', [t.ctx.firmId, userId]))!.n as number;
  if (n > max) fail(429, `You have opened ${max} documents today, which is the most your firm allows. An administrator can raise the limit in Settings.`);
  if (n === Math.ceil(max / 2) || n === max) await tell(t, await admins(t), 'security', { detail: { what: 'many_documents', says: `${name} has opened ${n} documents today${n === max ? ' and cannot open more until tomorrow' : `. It stops at ${max}`}.`, about: userId } });
}

export function documentRoutes(app: FastifyInstance): void {
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: CHUNK + 1024 }, (_r, body, done) => done(null, body));

  route(app, 'POST', '/api/uploads', { body: startInput }, async ({ t, body, user }) => {
    const ref = body.item_id ? await t.one('select client_group_id from checklist_items where id=$1', [body.item_id])
      : body.task_id ? await t.one('select client_group_id from tasks where id=$1', [body.task_id])
      : body.entity_id ? await t.one('select client_group_id from entities where id=$1', [body.entity_id])
      : body.client_group_id ? await t.one('select id as client_group_id from client_groups where id=$1', [body.client_group_id]) : fail(422, 'Choose what this document is for');
    return startUpload(t, body, { userId: user.id, groupId: found(ref, 'Client not found').client_group_id, source: body.source });
  });
  route(app, 'PUT', '/api/uploads/:id', { query: z.object({ offset: z.coerce.number().int().min(0) }) }, ({ t, params, query, req, user }) =>
    putPart(t, params.id!, query.offset, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), { userId: user.id }));

  route(app, 'GET', '/api/documents/:id/file', { query: z.object({ download: z.string().optional() }) }, async ({ t, params, query, reply, user }) => {
    await countOpen(t, user.id, user.name);
    const { row, bytes } = await readDocument(t, params.id!);
    await t.event(query.download ? 'download' : 'read', 'documents', row.id, row.client_group_id);
    return () => sendFile(reply, row.filename, row.mime, bytes, !!query.download);
  });

  route(app, 'GET', '/api/documents', { query: z.object({ q: z.string().max(200).optional(), unfiled: z.enum(['1']).optional(), offset: z.coerce.number().int().min(0).default(0) }) }, ({ t, user, query }) => {
    return t.q(
      `select d.id, d.filename, d.mime, d.size, d.source, d.received_at, d.version, d.client_group_id, d.entity_id, d.task_id, d.text_status, d.purged_at, g.name group_name, e.legal_name entity_name, k.title task,
              case when $1::text is not null then ts_headline('simple', left(x.body, 200000), websearch_to_tsquery('simple', $1), 'StartSel=«,StopSel=»,MaxWords=18,MinWords=8') end as excerpt
         from documents d join client_groups g on g.id = d.client_group_id left join entities e on e.id = d.entity_id left join tasks k on k.id = d.task_id left join document_text x on x.document_id = d.id
        where ($1::text is null or d.id in (select app_document_search($1))) and ${onlyMine(user, 'd.client_group_id')} and (not $2 or (d.task_id is null and d.source in ('email','share','whatsapp','client_link')))
        order by d.received_at desc limit 100 offset $3`, [query.q?.trim() || null, !!query.unfiled, query.offset]);
  });
  // File something that arrived by email or was shared from a phone against the work it belongs to.
  route(app, 'POST', '/api/documents/:id/file-to', { body: z.object({ task_id: uuid, item_id: blank(uuid) }) }, async ({ t, params, body }) => {
    const d = found(await t.one('select * from documents where id=$1', [params.id]), 'Document not found');
    const k = found(await t.one('select id, client_group_id, entity_id from tasks where id=$1', [body.task_id]), 'Task not found');
    if (k.client_group_id !== d.client_group_id) fail(422, 'That task belongs to a different client');
    if (await t.one('select 1 from documents where entity_id=$1 and sha256=$2 and id<>$3 and purged_at is null', [k.entity_id, d.sha256, d.id])) fail(409, 'This entity already has the same document');
    await t.update('documents', d.id, { task_id: k.id, entity_id: k.entity_id, checklist_item_id: body.item_id });
    if (body.item_id) {
      found(await t.one('select 1 from checklist_items where id=$1 and task_id=$2', [body.item_id, k.id]), 'Checklist item not found');
      await receiveItem(t, body.item_id, d.id, true);
    }
    await setRetention(t, [d.id]);
  });

  // ---- links for the client: one per client, listing everything outstanding
  route(app, 'POST', '/api/clients/:id/link', { can: 'message_clients' }, async ({ t, params, user }) => ({ url: await clientLink(t, params.id!, user.id) }));
  route(app, 'POST', '/api/clients/:id/link/revoke', { can: 'message_clients' }, async ({ t, params }) => {
    await t.q('update upload_links set revoked_at=now() where client_group_id=$1 and revoked_at is null', [params.id]);
  });

  // ---- the client's side. No login; the link is the credential, and it shows only what is asked of them.
  const limit = limiter(600, 60_000);
  const open = async (token: string, ip: string) => {
    limit(ip);
    const id = readLinkToken(token);
    const [l] = id ? await preAuth('select * from auth_upload_link($1)', [id]) : [];
    if (!l) return fail(410, 'This link has expired. Ask the firm for a new one.');
    return { linkId: id!, groupId: l.client_group_id as string, ctx: { firmId: l.firm_id as string, system: true, actor: 'client link', ip } };
  };
  app.get('/api/public/:token', async (req) => {
    const l = await open((req.params as any).token, req.ip);
    return tx(l.ctx, async (t) => {
      await t.q('update upload_links set last_opened_at=now(), open_count=open_count+1 where id=$1', [l.linkId]);
      await t.q(`update messages set read_at=now() where client_group_id=$1 and kind='chase' and direction='out' and read_at is null and status in ('sent','sent_by_hand')`, [l.groupId]);
      const head = await t.one('select g.name client, f.legal_name firm, f.settings #>> \'{contact_phone}\' phone from client_groups g cross join firms f where g.id=$1', [l.groupId]);
      const items = await t.q(
        `select id, label, state, rejected_reason, entity_name entity, registration, work, period_key period, due_on needed_by from document_requests where client_group_id=$1
         union all
         select * from (select distinct on (c.received_document_id, c.label) c.id, c.label, c.state, null, e.legal_name, r.identifier, k.title, o.period_key, k.due_on
           from checklist_items c join tasks k on k.id = c.task_id join entities e on e.id = k.entity_id left join obligations o on o.id = k.obligation_id left join registrations r on r.id = o.registration_id
          where c.client_group_id=$1 and c.state='received' and c.received_at > now() - interval '3 days' and k.status in ('not_started','in_progress','blocked')) x
          order by needed_by, entity, label`, [l.groupId]);
      return { ...head, logo: await logo(t), items };
    });
  });
  app.post('/api/public/:token/uploads', async (req) => {
    const l = await open((req.params as any).token, req.ip);
    const b = startInput.pick({ filename: true, size: true, item_id: true }).parse(req.body);
    return tx(l.ctx, async (t) => {
      if (b.item_id) found(await t.one(`select 1 from checklist_items c join tasks k on k.id = c.task_id where c.id=$1 and c.client_group_id=$2 and c.state <> 'waived' and k.status in ('not_started','in_progress','blocked')`, [b.item_id, l.groupId]), 'That request is no longer open');
      // One at a time per link, so that many uploads started together are still counted.
      await t.q('select 1 from upload_links where id=$1 for update', [l.linkId]);
      const recent = (await t.one(`select count(*) filter (where created_at > now() - interval '1 hour')::int n, coalesce(sum(size), 0)::float8 bytes from uploads where link_id=$1 and created_at > now() - interval '1 day'`, [l.linkId]))!;
      if (recent.n >= 200) fail(429, 'Too many files in one hour. Try again later.');
      const all = (await t.one(`select coalesce(sum(size), 0)::float8 bytes from uploads where source='client_link' and created_at > now() - interval '1 day'`))!;
      if (recent.bytes + b.size > LINK_DAY || all.bytes + b.size > FIRM_DAY) fail(429, 'That is more than can be sent in one day. Try again tomorrow, or ask the firm.');
      return startUpload(t, { ...b, entity_id: null, task_id: null, supersedes_id: null, source: 'upload' }, { linkId: l.linkId, groupId: l.groupId, source: 'client_link' });
    });
  });
  app.put('/api/public/:token/uploads/:id', async (req) => {
    const l = await open((req.params as any).token, req.ip);
    const { offset } = z.object({ offset: z.coerce.number().int().min(0) }).parse(req.query);
    return tx(l.ctx, (t) => putPart(t, uuid.parse((req.params as any).id), offset, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), { linkId: l.linkId }));
  });
}
