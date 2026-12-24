import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import pg from 'pg';

/** Each test file gets its own database, so files can run side by side. */
const OWNER = process.env.TEST_OWNER_URL ?? 'postgres://ca_owner:ca_owner@localhost/postgres';
const APP = process.env.TEST_APP_URL ?? 'postgres://ca_app:ca_app@localhost/postgres';
const name = `ca_test_${basename(process.argv[1] ?? 'x').replace(/\W/g, '_')}`;
const onDb = (url: string) => { const u = new URL(url); u.pathname = `/${name}`; return u.href; };

export const TODAY = '2026-12-24';
process.env.DATABASE_URL = onDb(APP);
process.env.OWNER_DATABASE_URL = onDb(OWNER);
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'ca-test-'));
process.env.APP_TODAY = TODAY;
process.env.INBOUND_SECRET = 'test-secret';
process.env.INBOUND_DOMAIN = 'in.example.test';
process.env.MASTER_KEY = '11'.repeat(32);

const admin = new pg.Client({ connectionString: OWNER });
await admin.connect();
await admin.query(`drop database if exists ${name} with (force)`);
await admin.query(`create database ${name}`);
await admin.end();

const { migrate } = await import('../server/migrate.ts');
await migrate();
export const { tx, pool } = await import('../server/db.ts');
const { buildApp } = await import('../server/app.ts');
const { createFirm } = await import('../server/create-firm.ts');
const { hashPassword } = await import('../server/crypto.ts');
export const app = await buildApp();
export const owner = new pg.Pool({ connectionString: process.env.OWNER_DATABASE_URL, max: 2 });
export async function close(): Promise<void> {
  await app.close();
  await pool.end();
  await owner.end();
}

const PASSWORD = 'correct horse battery';
const HASH = await hashPassword(PASSWORD);
export const uid = randomUUID;

export interface Res { status: number; body: any; headers: Record<string, any>; raw: Buffer }
export class Client {
  cookie = '';
  id = '';
  async call(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<Res> {
    const r = await app.inject({ method: method as any, url, payload: body as any, headers: { 'x-ca': '1', ...(this.cookie ? { cookie: this.cookie } : {}), ...headers } });
    const set = r.cookies.find((c) => c.name === 'ca_session');
    if (set) this.cookie = `ca_session=${set.value}`;
    let parsed: any = r.body;
    try { parsed = JSON.parse(r.body); } catch { /* not JSON */ }
    return { status: r.statusCode, body: parsed, headers: r.headers as any, raw: r.rawPayload };
  }
  /** Expects success and returns the body. */
  async ok(method: string, url: string, body?: unknown, headers?: Record<string, string>): Promise<any> {
    const r = await this.call(method, url, body, headers);
    if (r.status !== 200) throw new Error(`${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  }
  get = (url: string) => this.ok('GET', url);
  post = (url: string, body: unknown = {}) => this.ok('POST', url, body);
  patch = (url: string, body: unknown) => this.ok('PATCH', url, body);
}

export interface Firm { firmId: string; as: Record<string, Client>; ids: Record<string, string> }
/** A firm with one person per role, plus a second partner. Two-step sign-in is off except where it is the thing under test. */
export async function newFirm(label: string): Promise<Firm> {
  const ids: Record<string, string> = {};
  const people: [string, string[]][] = [['partner', ['partner']], ['partner2', ['partner']], ['manager', ['manager']], ['manager2', ['manager']], ['article', ['article']], ['article2', ['article']], ['desk', ['admin']]];
  const { firmId, adminId } = await createFirm({ name: `${label} & Co`, state: 'Maharashtra', adminName: 'Principal', adminEmail: `principal@${label}.test`, adminRoles: ['principal'] }, async (t) => {
    await t.q(`update firms set mfa_required=false, gstin='27AAAFF1234A1Z5'`);
    for (const [n, roles] of people) await t.insert('users', { id: (ids[n] = randomUUID()), name: n, email: `${n}@${label}.test`, roles });
    await t.q('update users set password_hash=$1', [HASH]);
  });
  ids.principal = adminId;
  const as: Record<string, Client> = {};
  for (const n of ['principal', ...people.map((p) => p[0])]) {
    const c = new Client();
    const r = await c.post('/api/login', { email: `${n}@${label}.test`, password: PASSWORD });
    if (r.next !== 'done') throw new Error('login');
    c.id = ids[n]!;
    as[n] = c;
  }
  return { firmId, as, ids };
}

let serial = 0;
export function pan(kind = 'P'): string {
  serial++;
  const l = (n: number) => String.fromCharCode(65 + (n % 26));
  return `${l(serial)}${l(serial / 26 | 0)}Z${kind}Q${String(1000 + serial).slice(-4)}K`;
}
export async function gstin(p: string, state = '27'): Promise<string> {
  const { gstinCheckChar } = await import('../server/domain/identifiers.ts');
  const f = `${state}${p}1Z`;
  return f + gstinCheckChar(f);
}
export async function entity(over: Record<string, unknown> = {}): Promise<any> {
  const p = pan();
  return { legal_name: 'Asha Traders', entity_type: 'proprietorship', pan: p, state: 'Maharashtra', profile: { business_income: true }, registrations: [{ type: 'GSTIN', identifier: await gstin(p), scheme: 'regular' }], services: ['gst', 'itr'], ...over };
}
/** Takes a client through the intake form. `ready` also signs the letter and records the authorisations, which opens the work. */
export async function newClient(f: Firm, over: Record<string, unknown> = {}, opts: { ready?: boolean; entities?: any[]; trackFrom?: string } = {}) {
  const c = f.as.principal!;
  const { id } = await c.post('/api/intakes', {
    name: 'Asha group', source: 'referral', partner_id: f.ids.partner, manager_id: f.ids.manager, preparer_id: f.ids.article, quoted_fee_paise: 2500000, fee_basis: 'annual', ...over,
    details: { entities: opts.entities ?? [await entity()], contacts: [{ name: 'Asha', whatsapp: '+91 98200 00000', email: 'asha@example.test', consent_whatsapp: true, consent_email: true, primary_for: ['documents'] }] },
  });
  const r = await c.post(`/api/intakes/${id}/convert`, { track_from: opts.trackFrom ?? '2027-01-01' });
  const client = await c.get(`/api/clients/${r.id}`);
  if (opts.ready !== false) {
    await c.post(`/api/letters/${client.letters[0].id}`, { status: 'signed', on: TODAY, signed_by_name: 'Asha' });
    for (const e of client.entities) {
      await c.post(`/api/entities/${e.id}/authorisations`, { portal: 'incometax', authorised_by_name: 'Asha', authorised_on: TODAY });
      for (const g of client.registrations.filter((x: any) => x.entity_id === e.id && x.type === 'GSTIN')) await c.post(`/api/entities/${e.id}/authorisations`, { portal: 'gst', registration_id: g.id, authorised_by_name: 'Asha', authorised_on: TODAY });
    }
  }
  return { id: r.id as string, sync: r.sync, client, work: (await c.get(`/api/work?group=${r.id}&slice=all`)).rows as any[] };
}
/** Moves a task from open to approved. */
export async function toApproved(f: Firm, taskId: string, figures: Record<string, number>): Promise<void> {
  const d = await f.as.article!.get(`/api/tasks/${taskId}`);
  for (const i of d.checklist.filter((x: any) => x.required)) await f.as.article!.post(`/api/checklist/${i.id}`, { to: 'received' });
  await f.as.article!.post(`/api/tasks/${taskId}/submit`, { figures });
  await f.as.manager!.post(`/api/tasks/${taskId}/review`, { version: 1, action: 'approved' });
}
