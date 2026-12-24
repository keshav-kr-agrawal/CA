import type { FastifyInstance } from 'fastify';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import PostalMime from 'postal-mime';
import { z } from 'zod';
import { config } from '../config.ts';
import { preAuth, tx } from '../db.ts';
import { addDocument } from '../domain/documents.ts';
import { canEmail, chase, DEFAULT_TEMPLATES, fill, inboundAddress, queue, recipient, template } from '../domain/messages.ts';
import { outstandingGroups } from '../domain/tiles.ts';
import { periodName } from '../engine/dates.ts';
import { fail, found } from '../errors.ts';
import { blank, OFFICE, route, text, uuid } from '../http.ts';
import { kickOutbox, kickTextExtraction } from '../jobs.ts';

export function messageRoutes(app: FastifyInstance): void {
  route(app, 'GET', '/api/outstanding', { roles: OFFICE, query: z.object({ days: z.coerce.number().int().min(0).max(365).default(0) }) }, async ({ t, query }) => {
    const groups = await outstandingGroups(t, query.days);
    const last = new Map((await t.q(`select client_group_id, max(coalesce(sent_at, created_at)) at, count(*)::int n, max(read_at) read_at, bool_or(status='to_send') waiting
      from messages where kind='chase' and direction='out' and client_group_id = any($1) and status <> 'dismissed' group by 1`, [groups.map((g) => g.id)])).map((r) => [r.client_group_id, r]));
    return groups.map((g) => ({ ...g, chased: last.get(g.id) ?? null }));
  });
  route(app, 'POST', '/api/chase', { roles: OFFICE, body: z.object({ group_ids: z.array(uuid).min(1).max(300) }) }, async ({ t, body, user }) => {
    const r = await chase(t, body.group_ids, user.id);
    kickOutbox(t.ctx.firmId);
    return r;
  });

  route(app, 'GET', '/api/messages', { roles: OFFICE, query: z.object({ status: z.enum(['to_send', 'failed', 'received']).optional(), q: z.string().max(200).optional() }) }, ({ t, query }) =>
    t.q(`select m.*, g.name group_name, c.name contact_name, u.name sent_by_name, k.title task from messages m join client_groups g on g.id = m.client_group_id left join contacts c on c.id = m.contact_id
           left join users u on u.id = m.sent_by left join tasks k on k.id = m.task_id
          where ($1::text is null or m.status=$1) and ($2::text is null or m.tsv @@ websearch_to_tsquery('simple', $2)) order by m.created_at desc limit 200`, [query.status ?? null, query.q?.trim() || null]));

  route(app, 'POST', '/api/clients/:id/messages', {
    roles: OFFICE, body: z.object({ channel: z.enum(['email', 'whatsapp', 'phone']), direction: z.enum(['in', 'out']).default('out'), contact_id: blank(uuid), task_id: blank(uuid), subject: blank(text(200)), body: text(5000) }),
  }, async ({ t, params, body, user }) => {
    const c = body.contact_id ? found(await t.one('select * from contacts where id=$1 and client_group_id=$2', [body.contact_id, params.id]), 'Contact not found') : null;
    // A phone call, or a message that came in on someone's own phone, is recorded rather than sent.
    if (body.direction === 'in' || body.channel === 'phone') {
      await t.insert('messages', { id: randomUUID(), client_group_id: params.id, contact_id: c?.id, task_id: body.task_id, channel: body.channel, direction: body.direction, body: body.body, subject: body.subject, status: body.direction === 'in' ? 'received' : 'sent_by_hand', created_by: user.id, sent_at: new Date(), sent_by: user.id });
      return;
    }
    const to = body.channel === 'email' ? c?.email : c?.whatsapp;
    if (!c || !to) return fail(422, `This contact has no ${body.channel === 'email' ? 'email address' : 'WhatsApp number'}`);
    if (!c.consent[body.channel]) fail(409, `${c.name} has not agreed to be contacted by ${body.channel === 'email' ? 'email' : 'WhatsApp'}. Record their consent first.`);
    const id = await queue(t, { groupId: params.id!, contactId: c.id, taskId: body.task_id, channel: body.channel, to, subject: body.subject ?? undefined, body: body.body, kind: 'manual', by: user.id });
    kickOutbox(t.ctx.firmId);
    return { id };
  });

  // WhatsApp, and email when SMTP is not configured: a person sends it from the firm's own phone or mailbox, then says so.
  route(app, 'POST', '/api/messages/:id', { roles: OFFICE, body: z.object({ status: z.enum(['sent_by_hand', 'dismissed', 'to_send']) }) }, async ({ t, params, body, user }) => {
    const n = await t.run(`update messages set status=$2, error=null, sent_at=case when $2='sent_by_hand' then now() end, sent_by=case when $2='sent_by_hand' then $3::uuid end where id=$1 and status in ('to_send','failed')`, [params.id, body.status, user.id]);
    if (!n) fail(409, 'This message has already been dealt with');
  });

  route(app, 'POST', '/api/tasks/:id/tell-client', { roles: OFFICE }, async ({ t, params, user }) => {
    const w = found(await t.one('select * from work_items where task_id=$1', [params.id]), 'Task not found');
    if (!w.filed_on) fail(409, 'There is nothing filed to report yet');
    const r = (await recipient(t, w.client_group_id, 'approvals')) ?? fail(409, 'No contact at this client has agreed to be written to');
    const { text: body, firm } = await template(t, 'filed');
    const id = await queue(t, { groupId: w.client_group_id, contactId: r.contact.id, taskId: w.task_id, channel: r.channel, to: r.address, kind: 'filed', by: user.id, subject: `${w.title} filed`,
      body: fill(body, { name: r.contact.name, client: w.group_name, entity: w.entity_name, work: w.title, period: periodName(w.period_key), date: w.filed_on, reference: w.ack_value ?? 'to follow', firm }) });
    kickOutbox(t.ctx.firmId);
    return { id, channel: r.channel };
  });

  route(app, 'GET', '/api/message-templates', { roles: OFFICE }, async ({ t }) => ({ ...DEFAULT_TEMPLATES, ...((await t.one('select settings from firms'))!.settings.templates ?? {}) }));
  route(app, 'GET', '/api/clients/:id/address', { roles: OFFICE }, async ({ params }) => ({ address: inboundAddress(params.id!), email: canEmail() }));

  /**
   * Inbound mail. Point a mail route (Postfix pipe, Cloudflare Email Worker, SES rule) at this with the raw message as the body and
   *   x-ca-recipient: client-<id>@your-domain     x-ca-signature: hex HMAC-SHA256(INBOUND_SECRET, recipient + "\n" + body)
   */
  app.addContentTypeParser('message/rfc822', { parseAs: 'buffer', bodyLimit: 40 * 1024 * 1024 }, (_r, b, done) => done(null, b));
  app.post('/api/inbound/email', async (req) => {
    if (!config.inboundSecret) fail(404, 'Not found');
    const raw = Buffer.isBuffer(req.body) ? req.body : fail(415, 'Send the raw message');
    const to = String(req.headers['x-ca-recipient'] ?? '').toLowerCase();
    const want = createHmac('sha256', config.inboundSecret).update(`${to}\n`).update(raw).digest();
    const got = Buffer.from(String(req.headers['x-ca-signature'] ?? ''), 'hex');
    if (got.length !== want.length || !timingSafeEqual(got, want)) fail(401, 'Bad signature');
    const hex = to.match(/^client-([0-9a-f]{32})@/)?.[1] ?? fail(422, 'Unknown recipient');
    const groupId = hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
    const mail = await PostalMime.parse(raw);
    for (const firmId of (await preAuth<{ id: string }>('select all_firm_ids() id', [])).map((r) => r.id)) {
      const done = await tx({ firmId, system: true, actor: 'inbound email', ip: req.ip }, async (t) => {
        if (!(await t.one('select 1 from client_groups where id=$1', [groupId]))) return false;
        const pid = mail.messageId ?? null;
        if (pid && (await t.one('select 1 from messages where provider_message_id=$1', [pid]))) return true; // redelivery
        const docs: string[] = [];
        const refused: string[] = [];
        for (const a of mail.attachments) {
          if (a.disposition === 'inline' && a.mimeType.startsWith('image/') && (a.content as ArrayBuffer).byteLength < 20_000) continue; // signature logos
          try {
            docs.push((await addDocument(t, { groupId, source: 'email', filename: a.filename ?? 'attachment', bytes: Buffer.from(a.content as ArrayBuffer) })).id);
          } catch (e: any) {
            if (e.status !== 415) throw e;
            refused.push(a.filename ?? 'attachment');
          }
        }
        const from = mail.from?.address ?? null;
        const contact = from ? await t.one('select id from contacts where client_group_id=$1 and lower(email)=lower($2)', [groupId, from]) : undefined;
        await t.insert('messages', { id: randomUUID(), client_group_id: groupId, contact_id: contact?.id, channel: 'email', direction: 'in', from_address: from, to_address: to, subject: mail.subject ?? null,
          body: `${(mail.text ?? '').slice(0, 50_000) || '(no text)'}${refused.length ? `\n\n[Attachments of an unsupported type were not kept: ${refused.join(', ')}]` : ''}`, status: 'received', provider_message_id: pid, document_ids: docs, sent_at: new Date() });
        return true;
      });
      if (done) {
        kickTextExtraction(firmId);
        return { ok: true };
      }
    }
    return fail(422, 'Unknown recipient');
  });
}
