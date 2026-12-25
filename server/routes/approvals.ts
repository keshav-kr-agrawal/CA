import { logo } from '../logo.ts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { config } from '../config.ts';
import { linkToken, readLinkToken, sha256 } from '../crypto.ts';
import { json, preAuth, tx, type Tx } from '../db.ts';
import { readDocument } from '../domain/documents.ts';
import { fill, queue, recipient, template } from '../domain/messages.ts';
import { periodName } from '../engine/dates.ts';
import { fail, found } from '../errors.ts';
import { blank, limiter, route, text, uuid } from '../http.ts';
import { kickOutbox } from '../jobs.ts';
import { tell } from '../tell.ts';
import { sendFile } from './documents.ts';

const DAYS = 14;
const link = (id: string) => `${config.baseUrl}/a/${linkToken(id, 'approval')}`;
export const taskApprovals = (t: Tx, taskId: string) => t.q(`select a.id, a.version, a.shown, a.note, a.document_id, a.asked_at, a.expires_at, a.expires_at < now() expired, a.status, a.tries, a.opened_at, a.answered_at, a.answered_name, a.answered_ip, a.comment, u.name asked_by, c.name contact, c.role contact_role
    from client_approvals a join users u on u.id = a.asked_by left join contacts c on c.id = a.contact_id where a.task_id=$1 order by a.asked_at desc`, [taskId]);

/**
 * The client says yes to the figures before they are filed. A member of staff chooses to send it, one version at a time. The page
 * opens only with part of the PAN, because these links are forwarded on WhatsApp; five wrong tries and the link is dead.
 */
export function approvalRoutes(app: FastifyInstance): void {
  route(app, 'POST', '/api/tasks/:id/ask-client', { can: 'message_clients', body: z.object({ note: blank(text(1000)), document_id: blank(uuid) }) }, async ({ t, params, body, user }) => {
    const w = found(await t.one('select * from work_items where task_id=$1', [params.id]), 'Task not found');
    if (w.status !== 'approved') fail(409, 'The client is asked after the work has been reviewed and before it is filed');
    const pan = (await t.one('select pan from entities where id=$1', [w.entity_id]))?.pan ?? fail(409, 'Add the PAN of this entity first. The client has to give part of it to open the page.');
    if (body.document_id) found(await t.one('select 1 from documents where id=$1 and task_id=$2 and purged_at is null', [body.document_id, w.task_id]), 'Choose a file that belongs to this work');
    const r = (await recipient(t, w.client_group_id, 'approvals')) ?? fail(409, 'No contact at this client has agreed to be written to');
    const v = (await t.one('select version, figures from work_versions where task_id=$1 and version=$2', [w.task_id, w.current_version])) ?? fail(409, 'There is no version to show');
    const labels: { key: string; label: string }[] = (await t.one('select figures from task_templates where task_type=$1', [w.task_type]))?.figures ?? [];
    const shown = labels.filter((f) => v.figures[f.key] !== undefined).map((f) => ({ label: f.label, value: v.figures[f.key] }));
    if (!shown.length && !body.document_id && !body.note) fail(422, 'This work has no figures to show. Choose a file, or write what the client is approving.');
    await t.q(`update client_approvals set status='withdrawn' where task_id=$1 and status='waiting'`, [w.task_id]);
    const id = randomUUID();
    await t.insert('client_approvals', { id, client_group_id: w.client_group_id, task_id: w.task_id, version: v.version, shown: json(shown), note: body.note, document_id: body.document_id, contact_id: r.contact.id, asked_by: user.id, expires_at: new Date(Date.now() + DAYS * 86400_000) });
    const { text: wording, firm } = await template(t, 'approval');
    await queue(t, { groupId: w.client_group_id, contactId: r.contact.id, taskId: w.task_id, channel: r.channel, to: r.address, kind: 'approval', by: user.id, subject: `Please approve: ${w.title}`,
      body: fill(wording, { name: r.contact.name, client: w.group_name, entity: w.entity_name, work: w.title, period: periodName(w.period_key), link: link(id), firm }) });
    kickOutbox(t.ctx.firmId);
    return { channel: r.channel, contact: r.contact.name, url: link(id), pan_ends: pan.slice(5) };
  });
  route(app, 'POST', '/api/approvals/:id/withdraw', { can: 'message_clients' }, async ({ t, params }) => {
    if (!(await t.run(`update client_approvals set status='withdrawn' where id=$1 and status='waiting'`, [params.id]))) fail(409, 'This has already been answered or withdrawn');
  });

  // ---- the client's side
  const limit = limiter(120, 60_000);
  const checkInput = z.object({ check: z.string().max(20) });
  /** Counts the try first, so that many sent together gain nothing, then runs `then` with firm-wide sight of this one request. */
  const opened = async <R>(req: FastifyRequest, then: (t: Tx, a: any) => Promise<R>): Promise<R> => {
    limit(req.ip);
    const id = readLinkToken((req.params as any).token, 'approval');
    const [l] = id ? await preAuth('select * from auth_approval($1)', [id]) : [];
    if (!l) return fail(410, 'This link has expired or was withdrawn. Ask the firm for a new one.');
    const ctx = { firmId: l.firm_id as string, system: true, actor: 'client approval', ip: req.ip, ua: req.headers['user-agent'], seconds: 30 };
    const { check } = checkInput.parse(req.body);
    const a = await tx(ctx, async (t) => {
      const row = await t.one(`update client_approvals set tries = tries + 1 where id=$1 and status='waiting' and tries < 5 returning id, tries, task_id, asked_by`, [id]);
      if (row?.tries === 5) await tell(t, [row.asked_by], 'security', { task: row.task_id, detail: { what: 'approval_locked', says: 'A client\'s approval link was closed after five wrong tries at the PAN. Ask again to send a new one.' } });
      return row;
    });
    if (!a) return fail(410, 'This has already been answered, or the link is no longer open. Ask the firm if you are not sure.');
    return tx(ctx, async (t) => {
      const x = (await t.one(`select a.*, e.pan, e.legal_name entity, k.title work, k.status task_status, k.current_version, k.assigned_to, k.reviewer_id, o.period_key, c.name contact, u.name asked_name, f.legal_name firm, f.settings #>> '{contact_phone}' phone
          from client_approvals a join tasks k on k.id = a.task_id join entities e on e.id = k.entity_id left join obligations o on o.id = k.obligation_id left join contacts c on c.id = a.contact_id join users u on u.id = a.asked_by cross join firms f where a.id=$1 for update of a`, [id]))!;
      if (!timingSafeEqual(sha256(String(x.pan ?? randomUUID()).slice(5)), sha256(check.trim().toUpperCase().slice(-5)))) return fail(403, `That does not match. ${5 - a.tries ? `${5 - a.tries} ${a.tries === 4 ? 'try' : 'tries'} left.` : 'This link is now closed. Ask the firm for a new one.'}`);
      if (x.status !== 'waiting' || x.task_status !== 'approved' || x.version !== x.current_version) return fail(410, 'The firm has changed this since it was sent. They will send you a new link.');
      await t.q('update client_approvals set tries=0, opened_at=coalesce(opened_at, now()) where id=$1', [id]);
      return then(t, x);
    });
  };
  app.post('/api/approve/:token', (req) => opened(req, async (t, a) => {
    const d = a.document_id ? await t.one('select filename, mime, size from documents where id=$1 and purged_at is null', [a.document_id]) : null;
    return { firm: a.firm, logo: await logo(t), phone: a.phone, entity: a.entity, work: a.work, period: a.period_key, contact: a.contact, asked_by: a.asked_name, figures: a.shown, note: a.note, document: d ?? null };
  }));
  app.post('/api/approve/:token/file', async (req, reply) => {
    const f = await opened(req, async (t, a) => {
      if (!a.document_id) fail(404, 'Not found');
      await t.event('read', 'documents', a.document_id, a.client_group_id);
      return readDocument(t, a.document_id);
    });
    return sendFile(reply, f.row.filename, f.row.mime, f.bytes);
  });
  app.post('/api/approve/:token/answer', async (req) => {
    const b = z.object({ answer: z.enum(['approved', 'changes']), name: text(120), comment: blank(text(2000)) }).parse(req.body);
    if (b.answer === 'changes' && !b.comment) fail(422, 'Say what has to change');
    return opened(req, async (t, a) => {
      await t.q(`update client_approvals set status=$2, answered_at=now(), answered_name=$3, answered_ip=$4, answered_ua=$5, comment=$6 where id=$1`, [a.id, b.answer, b.name, req.ip, (req.headers['user-agent'] ?? '').slice(0, 300), b.comment]);
      await t.event('client_answered', 'tasks', a.task_id, a.client_group_id, { answer: b.answer, version: a.version });
      await tell(t, [a.asked_by, a.assigned_to, a.reviewer_id], 'client_answer', { task: a.task_id, detail: { answer: b.answer } });
      return { ok: true };
    });
  });
}
