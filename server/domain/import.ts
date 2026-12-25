import { randomUUID } from 'node:crypto';
import { readSheet } from 'read-excel-file/node';
import type { Tx } from '../db.ts';
import { AppError, fail } from '../errors.ts';
import { syncObligations, type SyncResult } from '../engine/sync.ts';
import { addContact, addEntity, addGroup, ENTITY_TYPES, entityInput, type EntityInput } from './clients.ts';
import { isPan, parseGstin, STATE_NAMES } from './identifiers.ts';

export const FIELDS = ['group', 'name', 'type', 'pan', 'gstin', 'tan', 'cin', 'state', 'scheme', 'partner', 'manager', 'contact', 'phone', 'email'] as const;
export type Field = (typeof FIELDS)[number];
/** One file can hold a whole firm. Anything over SMALL rows is saved in the background, a batch of clients at a time. */
export const MAX_ROWS = 200_000;
export const SMALL = 1500;
export type Mapping = Partial<Record<Field, number>>;

/** Reads the first sheet of an .xlsx, or a .csv, into rows of trimmed strings. */
export async function readRows(bytes: Buffer, filename: string): Promise<string[][]> {
  const cell = (v: unknown) => (v === null || v === undefined ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).trim());
  let rows: string[][];
  if (/\.xlsx$/i.test(filename)) {
    try {
      rows = ((await readSheet(bytes)) as unknown[][]).map((r) => r.map(cell));
    } catch {
      throw new AppError(422, 'This Excel file could not be read. Save it again as .xlsx or CSV and retry.');
    }
  } else if (/\.csv$/i.test(filename)) rows = parseCsv(bytes.toString('utf8').replace(/^\ufeff/, ''));
  else return fail(415, 'Upload an .xlsx or .csv file');
  if (rows.length > MAX_ROWS + 1) fail(422, `Import up to ${MAX_ROWS.toLocaleString('en-IN')} rows at a time`);
  return rows;
}

export function parseCsv(s: string): string[][] {
  const rows: string[][] = [[]];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') quoted = false; else cur += c;
    } else if (c === '"' && !cur) quoted = true;
    else if (c === ',') { rows.at(-1)!.push(cur.trim()); cur = ''; }
    else if (c === '\n') { rows.at(-1)!.push(cur.trim()); rows.push([]); cur = ''; }
    else if (c !== '\r') cur += c;
  }
  if (cur || rows.at(-1)!.length) rows.at(-1)!.push(cur.trim());
  if (!rows.at(-1)!.length) rows.pop();
  return rows;
}

const HINTS: Record<Field, RegExp> = {
  group: /group|family/i, name: /^(client|party|assessee|entity|legal|company|firm)?\s*name|^client$|^party$|assessee/i, type: /type|constitution|status of/i, pan: /^pan\b|pan no/i, gstin: /gst(in)?\b|gst no/i,
  tan: /^tan\b|tan no/i, cin: /cin|llpin/i, state: /state/i, scheme: /scheme|qrmp|frequency|filing type/i, partner: /partner/i, manager: /manager|incharge|in-charge|handled/i, contact: /contact (person|name)|person/i, phone: /phone|mobile|whatsapp|contact no/i, email: /e-?mail/i,
};
/** Trackers rarely start on row 1. The header is the first row where at least two headings are recognised. */
export function guess(rows: string[][]): { header: number; mapping: Mapping } {
  let best = { header: 0, mapping: {} as Mapping };
  rows.slice(0, 15).forEach((r, header) => {
    const mapping: Mapping = {};
    r.forEach((h, i) => {
      const f = FIELDS.find((x) => mapping[x] === undefined && HINTS[x].test(h));
      if (f) mapping[f] = i;
    });
    if (Object.keys(mapping).length > Object.keys(best.mapping).length) best = { header, mapping };
  });
  return best;
}

export function entityTypeOf(raw: string, pan: string | null, name: string): EntityInput['entity_type'] | null {
  const s = `${raw} ${name}`.toLowerCase();
  if (/\bllp\b/.test(s)) return 'llp';
  if (/\bopc\b|one person/.test(s)) return 'opc';
  if (/\b(pvt|private)\b/.test(s)) return 'private_limited';
  if (/\bhuf\b/.test(s)) return 'huf';
  if (/public|\b(ltd|limited)\b/.test(s)) return 'public_limited';
  if (/trust/.test(s)) return 'trust';
  if (/society/.test(s)) return 'society';
  if (/propriet/.test(s)) return 'proprietorship';
  if (/partner|\bfirm\b/.test(raw.toLowerCase())) return 'partnership';
  if (/individual/.test(s)) return 'individual';
  const exact = ENTITY_TYPES.find((x) => x === raw.toLowerCase().replace(/\s+/g, '_'));
  if (exact) return exact;
  return pan ? (({ P: 'individual', H: 'huf', F: 'partnership', C: 'private_limited', T: 'trust', A: 'aop' }) as Record<string, EntityInput['entity_type']>)[pan[3]!] ?? null : null;
}

export interface ImportOptions {
  mapping: Mapping;
  header: number;
  partner_id: string;
  manager_id: string;
  state: string;
  track_from: string;
  letters_on_record: boolean;
  authorisations_on_record: boolean;
}
export interface ImportRow { row: number; name: string; ok: boolean; note: string }
export interface ImportResult { clients: number; entities: number; rows: ImportRow[]; sync?: SyncResult }
export const inOrder = (rows: ImportRow[]): ImportRow[] => rows.sort((a, b) => a.row - b.row);

type Draft = { input: any; rows: number[]; notes: string[] };
interface Group { name: string; first: string[]; entities: Map<string, Draft> }
const cellOf = (o: ImportOptions) => (r: string[], f: Field) => (o.mapping[f] === undefined ? '' : (r[o.mapping[f]!] ?? ''));

/** Reads every row without touching the database: which clients it describes, and which rows cannot be used and why. */
export function draftImport(rows: string[][], o: ImportOptions): { groups: Group[]; report: ImportRow[] } {
  if (o.mapping.name === undefined) fail(422, 'Choose which column holds the client name');
  const at = cellOf(o);
  // Rows for one legal person (same PAN, one row per GSTIN) become one entity; rows sharing a group name become one client.
  const groups = new Map<string, Group>();
  const report: ImportRow[] = [];
  rows.slice(o.header + 1).forEach((r, i) => {
    const row = o.header + i + 2;
    const name = at(r, 'name');
    if (!r.some(Boolean)) return;
    if (!name) { report.push({ row, name: '', ok: false, note: 'No client name' }); return; }
    const notes: string[] = [];
    const rawPan = at(r, 'pan').toUpperCase().replace(/\s/g, '');
    let pan: string | null = isPan(rawPan) ? rawPan : null;
    if (rawPan && !pan) notes.push(`PAN "${rawPan}" is not valid and was left out`);
    const gstins = at(r, 'gstin').split(/[,;/\s]+/).filter((x) => x.length > 5).flatMap((raw) => {
      const g = parseGstin(raw);
      if (!g) notes.push(`GSTIN "${raw}" is not valid and was left out`);
      return g ? [g] : [];
    });
    pan ??= gstins[0]?.pan ?? null;
    const type = entityTypeOf(at(r, 'type'), pan, name);
    if (!type) { report.push({ row, name, ok: false, note: 'Cannot tell what kind of entity this is. Add a PAN or a type column.' }); return; }
    const schemeText = at(r, 'scheme').toLowerCase();
    const scheme = /comp/.test(schemeText) ? 'composition' : /q/.test(schemeText) ? 'qrmp' : 'regular';
    const tan = at(r, 'tan').toUpperCase().replace(/\s/g, '');
    const tanOk = /^[A-Z]{4}\d{5}[A-Z]$/.test(tan);
    if (tan && !tanOk) notes.push(`TAN "${tan}" is not valid and was left out`);
    const cin = at(r, 'cin').toUpperCase().replace(/\s/g, '');
    const cinOk = /^([LUF]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}|[A-Z]{3}-\d{4})$/.test(cin);
    if (cin && !cinOk) notes.push(`CIN "${cin}" is not valid and was left out`);
    const company = ['private_limited', 'public_limited', 'opc'].includes(type);
    const groupName = at(r, 'group') || name;
    const g = groups.get(groupName.toLowerCase()) ?? { name: groupName, first: r, entities: new Map<string, Draft>() };
    groups.set(groupName.toLowerCase(), g);
    const key = pan ?? `row${row}`;
    const seen = g.entities.get(key);
    if (seen) {
      seen.rows.push(row);
      seen.notes.push(...notes);
      seen.input.registrations.push(...gstins.filter((x) => !seen.input.registrations.some((y: any) => y.identifier === x.gstin)).map((x) => ({ type: 'GSTIN', identifier: x.gstin, scheme })));
      return;
    }
    g.entities.set(key, { rows: [row], notes, input: {
      legal_name: name, entity_type: type, pan, tan: tanOk ? tan : null, cin: cinOk ? cin : null,
      state: STATE_NAMES.find((s) => s.toLowerCase() === at(r, 'state').toLowerCase()) ?? gstins[0]?.state ?? o.state,
      profile: { ...(tanOk ? { tds_deductor: true } : {}), ...(type === 'proprietorship' || ['partnership', 'llp'].includes(type) || (gstins.length && !company) ? { business_income: true } : {}) },
      registrations: gstins.map((x) => ({ type: 'GSTIN', identifier: x.gstin, scheme })),
      services: ['itr', ...(gstins.length ? ['gst'] : []), ...(tanOk ? ['tds'] : []), ...(company || type === 'llp' ? ['roc'] : [])],
    } });
  });
  return { groups: [...groups.values()], report };
}

/** Saves what it can and says, row by row, what it could not and why. A bad row never stops the good ones. */
export async function saveImport(t: Tx, groups: Group[], o: ImportOptions, importId: string, by: { id: string; name: string }): Promise<ImportResult> {
  const people = await t.q(`select id, lower(name) name, roles from users where status='active'`);
  const person = (v: string, role: string, fallback: string) => people.find((p) => v && p.roles.includes(role) && (p.name === v.toLowerCase() || p.name.split(' ')[0] === v.toLowerCase()))?.id ?? fallback;
  const at = cellOf(o);
  const report: ImportRow[] = [];
  const today = await t.today();
  const created: string[] = [];
  let clients = 0;
  await t.asSystem(async () => {
    for (const g of groups) {
      const mine: ImportRow[] = [];
      await t.q('savepoint client');
      const groupId = await addGroup(t, { name: g.name.slice(0, 160), primary_partner_id: person(at(g.first, 'partner'), 'partner', o.partner_id), primary_manager_id: person(at(g.first, 'manager'), 'manager', o.manager_id), default_preparer_id: null, source: 'other', referred_by_group_id: null, referrer_name: null }, today, importId);
      const letterId = randomUUID();
      await t.insert('engagement_letters', { id: letterId, client_group_id: groupId, ...(o.letters_on_record ? { status: 'on_record', signed_by_name: 'Held by the firm before import', recorded_by: by.id } : { status: 'draft' }) });
      const ids: string[] = [];
      for (const d of g.entities.values()) {
        await t.q('savepoint entity');
        try {
          const input = entityInput.parse(d.input);
          const id = await addEntity(t, groupId, input, { trackFrom: o.track_from, letterId });
          if (o.authorisations_on_record) {
            const auth = (portal: string, registration_id: string | null = null) => t.insert('portal_connections', { id: randomUUID(), client_group_id: groupId, entity_id: id, portal, registration_id, authorised_by_name: 'Held by the firm before import', authorised_on: today, recorded_by: by.id });
            for (const r of await t.q(`select id from registrations where entity_id=$1 and type='GSTIN'`, [id])) await auth('gst', r.id);
            await auth('incometax');
            if (input.tan) await auth('traces');
            if (input.services.includes('roc')) await auth('mca');
          }
          ids.push(id);
          mine.push({ row: d.rows[0]!, name: input.legal_name, ok: true, note: [...(d.rows.length > 1 ? [`${d.rows.length} rows with the same PAN became one entity`] : []), ...d.notes].join('. ') });
        } catch (e: any) {
          await t.q('rollback to savepoint entity');
          const message = e instanceof AppError ? e.message : e.issues ? e.issues[0].message : e.code === '23505' ? 'This GSTIN is already on file' : e.code === 'CA409' ? e.message : null;
          if (message === null) throw e;
          mine.push({ row: d.rows[0]!, name: d.input.legal_name, ok: false, note: message });
        }
      }
      if (!ids.length) await t.q('rollback to savepoint client');
      else {
        const phone = at(g.first, 'phone').replace(/[^\d+]/g, '');
        const email = at(g.first, 'email');
        // Consent is not assumed from a spreadsheet; the contact is stored but cannot be messaged until it is recorded.
        if (phone || email) await addContact(t, groupId, { name: at(g.first, 'contact') || g.name.slice(0, 120), role: null, phone: phone.slice(0, 20) || null, whatsapp: /^\+?\d{10,14}$/.test(phone) ? phone : null, email: /^\S+@\S+\.\S+$/.test(email) ? email : null, primary_for: ['documents', 'approvals', 'payments'], preferred_channel: 'whatsapp', consent_email: false, consent_whatsapp: false }, by.name, today);
        created.push(...ids);
        clients++;
      }
      report.push(...mine);
    }
  });
  const sync = created.length ? await syncObligations(t, { entityIds: created, cause: 'client', note: 'Imported' }) : undefined;
  return { clients, entities: created.length, rows: report, sync };
}
