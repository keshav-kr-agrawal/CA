import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { addDays, daysBetween } from '../engine/dates.ts';
import { fail, found } from '../errors.ts';
import { blank, can, dayString, onlyMine, route, text, uuid } from '../http.ts';

/** A UDIN can be generated on the day of signing or up to 60 days from it, counting both days (ICAI, 2021). The README's 15 days is out of date. */
export const UDIN_WINDOW_DAYS = 60;
export const lastUdinDay = (signedOn: string): string => addDays(signedOn, UDIN_WINDOW_DAYS - 1);

export function registerRoutes(app: FastifyInstance): void {
  route(app, 'GET', '/api/udins', { office: true, query: z.object({ offset: z.coerce.number().int().min(0).default(0) }) }, async ({ t, user, query }) => ({
    recorded: await t.q(`select x.*, u.name signer_name, g.name group_name, k.title from udins x join users u on u.id = x.signer_id join client_groups g on g.id = x.client_group_id join tasks k on k.id = x.task_id where ${onlyMine(user, 'x.client_group_id')} order by x.signed_on desc, x.id limit 100 offset $1`, [query.offset]),
    // Approved attest work with no UDIN yet. The clock is shown from the approval date, the latest day it can have been signed.
    pending: (await t.q(`select k.id task_id, k.title, k.status_changed_at::date::text approved_on, g.name group_name, u.name signer_name from tasks k join client_groups g on g.id = k.client_group_id left join users u on u.id = k.signer_id
        where k.requires_udin and k.status = 'approved' and not exists (select 1 from udins x where x.task_id = k.id and x.revoked_at is null) and ${onlyMine(user, 'k.client_group_id')} order by k.status_changed_at limit 300`))
      .map((r) => ({ ...r, last_day: lastUdinDay(r.approved_on) })),
  }));
  route(app, 'POST', '/api/tasks/:id/udin', {
    body: z.object({ udin: z.string().trim().toUpperCase().regex(/^\d{8}[A-Z0-9]{10}$/, 'A UDIN is 18 characters: 2-digit year, 6-digit membership number, then 10 letters or digits'), document_type: text(120), signed_on: dayString, generated_on: dayString, signer_id: uuid, document_id: blank(uuid), dsc_id: blank(uuid) }),
  }, async ({ t, params, body, user }) => {
    const k = found(await t.one('select * from tasks where id=$1', [params.id]), 'Task not found');
    const s = found(await t.one('select * from users where id=$1', [body.signer_id]), 'Signer not found');
    if (!can(user, 'approve_work') && user.id !== k.assigned_to) fail(403, 'Only the owner or a manager can record a UDIN');
    if (s.icai_membership_no && body.udin.slice(2, 8) !== s.icai_membership_no) fail(422, `This UDIN carries membership number ${body.udin.slice(2, 8)}, which is not ${s.name}'s`);
    if (body.generated_on < body.signed_on) fail(422, 'A UDIN cannot be generated before the document is signed');
    if (body.generated_on > (await t.today())) fail(422, 'The generation date cannot be in the future');
    if (daysBetween(body.signed_on, body.generated_on) >= UDIN_WINDOW_DAYS) fail(422, `ICAI allows ${UDIN_WINDOW_DAYS} days from signing. The last day for this document was ${lastUdinDay(body.signed_on)}.`);
    // The token used has to be this client's or one of the firm's own.
    const token = body.dsc_id ? found(await t.one('select client_group_id from dsc_tokens where id=$1 and (client_group_id is null or client_group_id=$2)', [body.dsc_id, k.client_group_id]), 'Signature token not found') : null;
    if (body.document_id) found(await t.one('select 1 from documents where id=$1 and client_group_id=$2', [body.document_id, k.client_group_id]), 'Document not found');
    const id = randomUUID();
    await t.insert('udins', { id, client_group_id: k.client_group_id, task_id: k.id, ...body });
    if (token) await t.insert('dsc_log', { id: randomUUID(), client_group_id: token.client_group_id, token_id: body.dsc_id, action: 'used', user_id: user.id, task_id: k.id, note: `Signed ${body.document_type}` });
    return { id };
  });
  route(app, 'POST', '/api/udins/:id/revoke', { can: 'approve_work' }, async ({ t, params }) => {
    if (!(await t.run('update udins set revoked_at=now() where id=$1 and revoked_at is null', [params.id]))) fail(404, 'UDIN not found');
  });

  // ---- digital signature tokens: who holds which, until when, and every use
  route(app, 'GET', '/api/dsc', { office: true, query: z.object({ q: z.string().trim().max(100).default(''), offset: z.coerce.number().int().min(0).default(0) }) }, async ({ t, query }) => ({
    tokens: await t.q(`select d.*, u.name custodian, g.name group_name, d.expires_on - app_today() as days_left,
        (select json_agg(json_build_object('action', l.action, 'by', a.name, 'to', b.name, 'at', l.at, 'note', l.note) order by l.at desc) from (select * from dsc_log where token_id = d.id order by at desc limit 10) l join users a on a.id = l.user_id left join users b on b.id = l.to_user_id) as log
      from dsc_tokens d left join users u on u.id = d.custodian_id left join client_groups g on g.id = d.client_group_id
       where $1 = '' or strpos(lower(concat_ws(' ', d.holder_name, d.serial, g.name, u.name)), lower($1)) > 0 order by d.status, d.expires_on, d.id limit 100 offset $2`, [query.q, query.offset]),
  }));
  route(app, 'POST', '/api/dsc', { office: true, body: z.object({ client_group_id: blank(uuid), holder_name: text(160), holder_user_id: blank(uuid), class: text(40).default('Class 3'), serial: blank(text(80)), provider: blank(text(80)), expires_on: dayString, custodian_id: blank(uuid), location: blank(text(120)), portals: z.array(z.enum(['incometax', 'gst', 'mca', 'traces'])).default([]) }) }, async ({ t, body, user }) => {
    const id = randomUUID();
    await t.insert('dsc_tokens', { id, ...body });
    await t.insert('dsc_log', { id: randomUUID(), client_group_id: body.client_group_id, token_id: id, action: 'received', user_id: user.id, to_user_id: body.custodian_id });
    return { id };
  });
  route(app, 'POST', '/api/dsc/:id/log', { office: true, body: z.object({ action: z.enum(['handed_over', 'used', 'returned', 'lost', 'revoked']), to_user_id: blank(uuid), task_id: blank(uuid), note: blank(text(300)) }) }, async ({ t, params, body, user }) => {
    const d = found(await t.one('select * from dsc_tokens where id=$1 for update', [params.id]), 'Token not found');
    if (body.action === 'handed_over' && !body.to_user_id) fail(422, 'Choose who took the token');
    if (body.action === 'used' && d.status !== 'active') fail(409, `This token is ${d.status}`);
    await t.insert('dsc_log', { id: randomUUID(), client_group_id: d.client_group_id, token_id: d.id, ...body, user_id: user.id });
    if (body.action === 'handed_over') await t.update('dsc_tokens', d.id, { custodian_id: body.to_user_id });
    else if (body.action !== 'used') await t.update('dsc_tokens', d.id, { status: body.action, custodian_id: null });
  });
}
