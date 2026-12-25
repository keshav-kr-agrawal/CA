import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Tx } from '../db.ts';
import { RULES } from '../engine/catalogue.ts';
import { AppError, fail } from '../errors.ts';
import { blank, dayString, text, uuid } from '../http.ts';
import { isPan, panFits, parseGstin, STATE_NAMES } from './identifiers.ts';

export const ENTITY_TYPES = ['individual', 'proprietorship', 'huf', 'partnership', 'llp', 'private_limited', 'public_limited', 'opc', 'trust', 'society', 'aop'] as const;
export const SERVICES = ['gst', 'tds', 'itr', 'tax_audit', 'statutory_audit', 'roc', 'pt', 'certification', 'advisory', 'notice'] as const;
/** How often a registration files. The first three are GST's; professional tax uses regular, quarterly and yearly. */
export const SCHEMES = ['regular', 'qrmp', 'composition', 'quarterly', 'yearly'] as const;
export const FLAGS = ['business_income', 'tax_audit', 'tds_deductor', 'tds_salary', 'tds_non_resident', 'tcs_collector', 'advance_tax', 'transfer_pricing', 'msme_dues', 'audited_firm_partner'] as const;

const upper = (re: RegExp, message: string) => z.preprocess((v) => (typeof v === 'string' ? v.trim().toUpperCase().replace(/\s/g, '') || null : v), z.string().regex(re, message).nullish().transform((v) => v ?? null));

export const profileInput = z.strictObject({
  ...(Object.fromEntries(FLAGS.map((f) => [f, z.boolean().optional()])) as Record<(typeof FLAGS)[number], z.ZodOptional<z.ZodBoolean>>),
  dir3_due_year: z.number().int().min(2020).max(2100).nullish(),
  /** Codes of the firm's own recurring work this client was picked for. */
  own: z.array(z.string().max(40)).max(50).optional(),
  agm_dates: z.record(z.string().regex(/^\d{4}-\d{2}$/), dayString).optional(),
});

export const registrationInput = z.object({
  type: z.enum(['GSTIN', 'PT', 'IEC', 'S&E', 'OTHER']),
  identifier: text(40).transform((s) => s.toUpperCase().replace(/\s/g, '')),
  state: blank(z.enum(STATE_NAMES as [string, ...string[]])),
  trade_name: blank(text(200)),
  scheme: blank(z.enum(SCHEMES)),
  registered_on: blank(dayString),
  cancelled_on: blank(dayString),
});
export const entityFields = z.object({
  legal_name: text(200),
  entity_type: z.enum(ENTITY_TYPES),
  pan: upper(/^[A-Z]{5}[0-9]{4}[A-Z]$/, 'A PAN looks like ABCPE1234F'),
  tan: upper(/^[A-Z]{4}[0-9]{5}[A-Z]$/, 'A TAN looks like MUMA12345B'),
  cin: upper(/^([LUF][0-9]{5}[A-Z]{2}[0-9]{4}[A-Z]{3}[0-9]{6}|[A-Z]{3}-[0-9]{4})$/, 'Enter a 21-character CIN or an LLPIN like AAB-1234'),
  incorporated_on: blank(dayString),
  address: blank(text(500)),
  state: z.enum(STATE_NAMES as [string, ...string[]]),
  turnover_band: z.enum(['lt_2cr', '2cr_5cr', '5cr_10cr', 'gt_10cr']).default('lt_2cr'),
  profile: profileInput.default({}),
  extra_lead_days: z.number().int().min(0).max(180).default(0),
});
export const entityInput = entityFields.extend({ registrations: z.array(registrationInput).default([]), services: z.array(z.enum(SERVICES)).default([]) });
export type EntityInput = z.output<typeof entityInput>;

export const contactInput = z.object({
  name: text(120), role: blank(text(80)),
  phone: blank(z.string().trim().max(20)), email: blank(z.email('That email address does not look right')), whatsapp: blank(z.string().trim().regex(/^\+?[\d\s-]{10,16}$/, 'Enter the WhatsApp number with its country code')),
  primary_for: z.array(z.enum(['documents', 'approvals', 'payments'])).default([]),
  preferred_channel: z.enum(['whatsapp', 'email', 'phone']).default('whatsapp'),
  consent_email: z.boolean().default(false), consent_whatsapp: z.boolean().default(false),
});

export function checkEntity(e: Pick<EntityInput, 'pan' | 'entity_type' | 'legal_name'>): void {
  if (e.pan && !panFits(e.pan, e.entity_type)) throw new AppError(422, `${e.legal_name}: the fourth letter of PAN ${e.pan} does not belong to a ${e.entity_type.replace('_', ' ')}`);
}

/** Refuses a duplicate PAN. Names the existing client only to someone who may already see it. */
export async function refuseDuplicatePan(t: Tx, pan: string | null, exceptEntity?: string): Promise<void> {
  if (!pan || !isPan(pan)) return;
  const [m] = await t.asPerson(() => t.q('select * from app_identifier_lookup($1)', [pan]));
  if (!m || (m.visible && m.entity_id === exceptEntity)) return;
  fail(409, m.visible
    ? `PAN ${pan} is already on file as ${m.legal_name}. Add to that client instead. A proprietorship and its owner share one PAN and are one entity.`
    : `PAN ${pan} is already on file in this firm under a client you do not have access to. Ask the firm administrator.`,
    m.visible ? { entity_id: m.entity_id, client_group_id: m.client_group_id } : undefined);
}

const FITS: Record<string, string[]> = { GSTIN: ['regular', 'qrmp', 'composition'], PT: ['regular', 'quarterly', 'yearly'] };
export function checkScheme(type: string, scheme: string | null, state: string | null): void {
  if (scheme && !FITS[type]?.includes(scheme)) fail(422, type === 'GSTIN' ? 'A GSTIN files monthly, quarterly (QRMP) or under composition' : type === 'PT' ? 'Professional tax is filed monthly, quarterly or once a year' : 'Only GST and professional tax have a filing frequency');
  // With no rule for it, the choice would quietly mean that nothing is ever due.
  if (type === 'PT' && scheme && scheme !== 'regular' && !RULES.some((r) => r.def.per === 'PT' && r.def.schemes?.includes(scheme) && r.def.states?.includes(state!))) fail(422, `There is no rule here for professional tax filed ${scheme === 'yearly' ? 'once a year' : 'every quarter'} in ${state}. Choose monthly, or add it as the firm's own work.`);
}

export async function addRegistration(t: Tx, groupId: string, entity: { id: string; pan: string | null }, r: z.output<typeof registrationInput>): Promise<string> {
  let state = r.state;
  let identifier = r.identifier;
  if (r.type === 'GSTIN') {
    const g = parseGstin(r.identifier) ?? fail(422, `${r.identifier} is not a valid GSTIN. Check for a typing mistake.`);
    if (entity.pan && g.pan !== entity.pan) fail(422, `GSTIN ${g.gstin} contains PAN ${g.pan}, which is not this entity's PAN`);
    state = g.state;
    identifier = g.gstin;
    if (!r.scheme) fail(422, 'Choose the GST scheme');
  }
  const scheme = r.type === 'PT' ? (r.scheme ?? 'regular') : r.type === 'GSTIN' ? r.scheme : null;
  if (r.type === 'PT' && !state) fail(422, 'Choose the State for professional tax');
  checkScheme(r.type, scheme, state ?? null);
  const id = randomUUID();
  await t.insert('registrations', { id, client_group_id: groupId, entity_id: entity.id, ...r, identifier, state, scheme });
  if (r.type === 'GSTIN' && !entity.pan) await t.q('update entities set pan=$2 where id=$1', [entity.id, identifier.slice(2, 12)]);
  return id;
}

export async function addEntity(t: Tx, groupId: string, input: EntityInput, opts: { trackFrom: string; letterId?: string | null }): Promise<string> {
  checkEntity(input);
  // A GSTIN carries the PAN, so a missing PAN can be filled in and still be checked for duplicates.
  const pan = input.pan ?? input.registrations.map((r) => (r.type === 'GSTIN' ? parseGstin(r.identifier)?.pan : null)).find(Boolean) ?? null;
  await refuseDuplicatePan(t, pan);
  const id = randomUUID();
  const { registrations, services, ...fields } = input;
  await t.insert('entities', { id, client_group_id: groupId, ...fields, pan, track_from: opts.trackFrom });
  for (const r of registrations) await addRegistration(t, groupId, { id, pan }, r);
  for (const type of services) await t.insert('engagements', { id: randomUUID(), client_group_id: groupId, entity_id: id, letter_id: opts.letterId ?? null, type, starts_on: opts.trackFrom });
  return id;
}

export async function addContact(t: Tx, groupId: string, c: z.output<typeof contactInput>, by: string, on: string): Promise<string> {
  const id = randomUUID();
  const { consent_email, consent_whatsapp, ...rest } = c;
  await t.insert('contacts', { id, client_group_id: groupId, ...rest, consent: consentOf(consent_email, consent_whatsapp, by, on) });
  return id;
}
export const consentOf = (email: boolean, whatsapp: boolean, by: string, on: string) => ({ ...(email ? { email: { on, by } } : {}), ...(whatsapp ? { whatsapp: { on, by } } : {}) });

export const intakeDetails = z.object({
  entities: z.array(entityInput).max(20).default([]),
  contacts: z.array(contactInput).max(10).default([]),
  scope_note: z.string().trim().max(4000).default(''),
  documents_promised: z.string().trim().max(2000).default(''),
  authorisations_note: z.string().trim().max(1000).default(''),
});
export const groupInput = z.object({
  name: text(160), primary_partner_id: uuid, primary_manager_id: uuid, default_preparer_id: blank(uuid),
  source: z.enum(['referral', 'walk_in', 'digital', 'existing_client', 'other']).default('other'), referred_by_group_id: blank(uuid), referrer_name: blank(text(160)),
});

export async function addGroup(t: Tx, g: z.output<typeof groupInput>, onboardedOn: string, importId?: string): Promise<string> {
  const id = randomUUID();
  await t.insert('client_groups', { id, ...g, onboarded_on: onboardedOn, import_id: importId });
  return id;
}
