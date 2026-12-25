import { randomUUID } from 'node:crypto';
import nodemailer, { type Transporter } from 'nodemailer';
import { config } from '../config.ts';
import type { Tx } from '../db.ts';
import { fail } from '../errors.ts';
import { clientLink } from './links.ts';
import { outstandingGroups } from './tiles.ts';
import { periodName } from '../engine/dates.ts';

export const DEFAULT_TEMPLATES: Record<string, string> = {
  chase: 'Dear {name},\n\nWe need the following for {client}:\n{items}\n\nPlease upload them here, no password needed:\n{link}\n\n{firm}',
  approval: 'Dear {name},\n\nThe draft of {work} for {entity} ({period}) is ready for your approval. Please look at it and answer here:\n{link}\n\nIt asks for the last 5 characters of the PAN before it shows anything.\n\n{firm}',
  filed: 'Dear {name},\n\n{work} for {entity} ({period}) was filed on {date}. Reference: {reference}.\n\n{firm}',
  fee: 'Dear {name},\n\nInvoice {invoice} for Rs {amount} was due on {date}. Please arrange payment.\n\n{firm}',
  invoice: 'Dear {name},\n\nInvoice {invoice} for {entity}:\n{items}\n\nTotal with tax: Rs {amount}, due on {date}.\n\n{bank}\n\n{firm}',
  notice: 'Dear {name},\n\nA notice has been received for {entity}. We are preparing the reply and will contact you for the papers we need.\n\n{firm}',
};
export const fill = (tpl: string, v: Record<string, string>): string => tpl.replace(/\{(\w+)\}/g, (m, k) => v[k] ?? m);

export async function template(t: Tx, kind: string): Promise<{ text: string; firm: string; settings: any }> {
  const f = (await t.one('select legal_name, settings from firms'))!;
  return { text: f.settings.templates?.[kind] ?? DEFAULT_TEMPLATES[kind]!, firm: f.legal_name, settings: f.settings };
}

/** The person to write to, on a channel they have agreed to. */
export async function recipient(t: Tx, groupId: string, purpose: 'documents' | 'approvals' | 'payments') {
  const cs = await t.q('select * from contacts where client_group_id=$1 order by ($2 = any(primary_for)) desc, cardinality(primary_for) desc, created_at', [groupId, purpose]);
  for (const c of cs) {
    const order = c.preferred_channel === 'email' ? ['email', 'whatsapp'] : ['whatsapp', 'email'];
    for (const ch of order) {
      const address = ch === 'email' ? c.email : c.whatsapp;
      if (address && c.consent[ch]) return { contact: c, channel: ch as 'email' | 'whatsapp', address: address as string };
    }
  }
  return null;
}

/** Puts a message in the outbox. Email goes out by itself when SMTP is set up; WhatsApp waits for one tap by a person. */
export async function queue(t: Tx, m: { groupId: string; contactId?: string; taskId?: string | null; channel: 'email' | 'whatsapp' | 'phone'; to: string; subject?: string; body: string; kind: string; by?: string }): Promise<string> {
  const id = randomUUID();
  await t.insert('messages', { id, client_group_id: m.groupId, contact_id: m.contactId, task_id: m.taskId, channel: m.channel, direction: 'out', kind: m.kind, to_address: m.to,
    from_address: m.channel === 'email' ? config.mailFrom || null : null, subject: m.subject, body: m.body, status: 'to_send', created_by: m.by });
  return id;
}

export type ChaseOutcome = { group_id: string; name: string; result: 'queued' | 'no_contact' | 'nothing_due' | 'already_waiting'; message_id?: string; channel?: string };

/** One action, any number of clients: ask for everything still outstanding, on the channel each client reads. */
export async function chase(t: Tx, groupIds: string[], by?: string): Promise<ChaseOutcome[]> {
  const outstanding = new Map((await outstandingGroups(t, groupIds)).map((g) => [g.id as string, g]));
  const { text, firm } = await template(t, 'chase');
  const out: ChaseOutcome[] = [];
  for (const id of groupIds) {
    const g = outstanding.get(id);
    const name = g?.name ?? '';
    if (!g) { out.push({ group_id: id, name, result: 'nothing_due' }); continue; }
    if (await t.one(`select 1 from messages where client_group_id=$1 and kind='chase' and status='to_send'`, [id])) { out.push({ group_id: id, name, result: 'already_waiting' }); continue; }
    const r = await recipient(t, id, 'documents');
    if (!r) { out.push({ group_id: id, name, result: 'no_contact' }); continue; }
    const several = new Set(g.list.map((i: any) => i.entity + i.registration)).size > 1;
    const lines = g.list.map((i: any) => `- ${i.label}${several ? ` for ${i.entity}` : ''}, ${i.task}${i.period ? ` ${periodName(i.period)}` : ''}${i.reason ? ` (sent earlier but: ${i.reason})` : ''}`);
    const link = await clientLink(t, id, by);
    const messageId = await queue(t, { groupId: id, contactId: r.contact.id, channel: r.channel, to: r.address, kind: 'chase', by, subject: `Documents needed: ${g.items} pending`,
      body: fill(text, { name: r.contact.name, client: name, items: [...new Set(lines)].join('\n'), link, firm }) });
    // Rejected items keep their reason; everything else is now "asked", dated from the first request.
    await t.q(`update checklist_items set state = case when state='not_asked' then 'asked' else state end, asked_at = coalesce(asked_at, now()) where id = any($1)`, [g.list.flatMap((i: any) => i.item_ids)]);
    out.push({ group_id: id, name, result: 'queued', message_id: messageId, channel: r.channel });
  }
  return out;
}

let transport: Transporter | undefined;
export const canEmail = (): boolean => !!(config.smtpUrl && config.mailFrom);
/** Address that files replies and attachments under the client. */
export const inboundAddress = (groupId: string): string | null => (config.inboundDomain ? `client-${groupId.replace(/-/g, '')}@${config.inboundDomain}` : null);

/** Mail about someone's own account. Never carries anything about a client. */
export async function sendAccountEmail(to: string, subject: string, text: string): Promise<void> {
  transport ??= nodemailer.createTransport(config.smtpUrl, { requireTLS: config.production } as any);
  await transport.sendMail({ from: config.mailFrom, to, subject, text });
}

export async function deliverEmail(m: { to_address: string; subject: string | null; body: string; client_group_id: string }): Promise<string> {
  if (!canEmail()) fail(409, 'Email sending is not set up on this server');
  transport ??= nodemailer.createTransport(config.smtpUrl, { requireTLS: config.production } as any);
  const r = await transport.sendMail({ from: config.mailFrom, to: m.to_address, replyTo: inboundAddress(m.client_group_id) ?? undefined, subject: m.subject ?? 'Message from your accountants', text: m.body });
  return r.messageId;
}
