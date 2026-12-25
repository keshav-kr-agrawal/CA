/**
 * Times the busiest screens for a very large firm: 100,000 clients and 61 people by default (CLIENTS=2000 for a small one).
 * Needs an empty, migrated database of its own. The first run fills it, later runs reuse it. See docs/operations.md.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { buildApp } from '../server/app.ts';
import { dailyCalendar } from '../server/bulk.ts';
import { config } from '../server/config.ts';
import { createFirm } from '../server/create-firm.ts';
import { hashPassword } from '../server/crypto.ts';
import { pool, tx } from '../server/db.ts';
import { gstinCheckChar } from '../server/domain/identifiers.ts';

const N = Number(process.env.CLIENTS ?? 100_000);
const PW = 'load check password';
const secs = (t: number) => ((performance.now() - t) / 1000).toFixed(1);
const owner = new pg.Client({ connectionString: config.ownerDatabaseUrl });
await owner.connect();

let firmId: string | undefined = (await owner.query('select id from firms limit 1')).rows[0]?.id;
if (!firmId) {
  const hash = await hashPassword(PW);
  const staff: Record<string, string[]> = { partner: [], manager: [], article: [] };
  ({ firmId } = await createFirm({ name: 'Load', state: 'Maharashtra', adminName: 'Admin', adminEmail: 'admin@load.test' }, async (t) => {
    for (let i = 0; i < 60; i++) {
      const role = i < 6 ? 'partner' : i < 18 ? 'manager' : 'article';
      const id = randomUUID();
      staff[role]!.push(id);
      await t.insert('users', { id, name: `${role} ${i}`, email: `${role}${i}@load.test`, roles: [role] });
    }
    await t.q('update users set password_hash=$1', [hash]);
    await t.q('update firms set mfa_required=false');
  }));
  // Rows go in directly to save time; the calendar and the work are made by the same code the product uses.
  let t0 = performance.now();
  const today = await tx({ firmId, system: true }, (t) => t.today());
  const letters = (i: number) => String.fromCharCode(65 + (Math.floor(i / 676) % 26), 65 + (Math.floor(i / 26) % 26), 65 + (i % 26));
  const first = ['Sharma', 'Patel', 'Iyer', 'Khan', 'Reddy', 'Gupta', 'Desai', 'Nair', 'Shah', 'Joshi', 'Mehta', 'Rao', 'Singh', 'Das', 'Kulkarni', 'Bose', 'Pillai'];
  const second = ['Traders', 'Stores', 'Enterprises', 'Textiles', 'Foods', 'Electricals', 'Medicals', 'Hardware', 'Jewellers', 'Constructions', 'Logistics'];
  for (let at = 0; at < N; at += 2500) await tx({ firmId, system: true, actor: 'load check' }, async (t) => {
    await t.set('app.bulk', 'on');
    const rows: Record<string, Record<string, unknown>[]> = { client_groups: [], engagement_letters: [], entities: [], registrations: [], engagements: [], portal_connections: [], contacts: [] };
    const now = new Date();
    for (let i = at; i < Math.min(N, at + 2500); i++) {
      const g = randomUUID(), e = randomUUID(), l = randomUUID(), r = randomUUID();
      const name = `${first[i % 17]} ${second[i % 11]} ${i}`, pan = `${letters(i % 17576)}PK${String(1000 + Math.floor(i / 17576) * 100 + (i % 97)).slice(-4)}L`;
      const manager = i % 12;
      rows.client_groups!.push({ id: g, name, primary_partner_id: staff.partner![manager % 6], primary_manager_id: staff.manager![manager], default_preparer_id: staff.article![i % 42], source: 'other', onboarded_on: today, status: 'active', created_at: now });
      rows.engagement_letters!.push({ id: l, client_group_id: g, status: 'on_record', signed_by_name: 'On file', recorded_by: staff.partner![0], created_at: now });
      rows.entities!.push({ id: e, client_group_id: g, legal_name: name, entity_type: 'proprietorship', pan, state: 'Maharashtra', profile: { business_income: true }, turnover_band: 'lt_2cr', extra_lead_days: 0, status: 'active', track_from: today, created_at: now });
      rows.contacts!.push({ id: randomUUID(), client_group_id: g, name: 'Owner', whatsapp: '+919820000000', primary_for: ['documents'], preferred_channel: 'whatsapp', consent: { whatsapp: { on: today, by: 'x' } }, created_at: now });
      const portals: [string, string | null][] = [['incometax', null]];
      const services = ['itr'];
      if (i % 5 < 2) { // two in five file GST
        const f = `27${pan}1Z`;
        rows.registrations!.push({ id: r, client_group_id: g, entity_id: e, type: 'GSTIN', identifier: f + gstinCheckChar(f), state: 'Maharashtra', scheme: 'regular' });
        portals.push(['gst', r]);
        services.push('gst');
      }
      for (const type of services) rows.engagements!.push({ id: randomUUID(), client_group_id: g, entity_id: e, letter_id: l, type, status: 'active', starts_on: today });
      for (const [portal, registration_id] of portals) rows.portal_connections!.push({ id: randomUUID(), client_group_id: g, entity_id: e, portal, registration_id, authorised_by_name: 'x', authorised_on: today, recorded_by: staff.manager![manager], created_at: now });
    }
    for (const [table, list] of Object.entries(rows)) await t.insertMany(table, list);
  });
  console.log(`${N} clients saved in ${secs(t0)} s`);
  t0 = performance.now();
  const r = await dailyCalendar(firmId);
  console.log(`calendar for the whole firm in ${secs(t0)} s: ${JSON.stringify(r)}`);
  await owner.query('vacuum analyze'); // autovacuum does this by itself in real use
}
let t0 = performance.now();
if (!process.env.QUICK) await dailyCalendar(firmId);
if (!process.env.QUICK) console.log(`daily calendar run with nothing to change: ${secs(t0)} s`);
const size = (await owner.query(`select (select count(*) from client_groups) clients, (select count(*) from work) work, (select count(*) from work where is_open) open, pg_size_pretty(pg_database_size(current_database())) size`)).rows[0];
console.log(`${size.clients} clients, ${size.work} pieces of work, ${size.open} open, database ${size.size}`);

const app = await buildApp();
const login = async (email: string) => (await app.inject({ method: 'POST', url: '/api/login', headers: { 'x-ca': '1' }, payload: { email, password: PW } })).cookies.find((c) => c.name === 'ca_session')!.value;
const call = async (s: string, method: string, url: string, body?: unknown) => {
  const r = await app.inject({ method: method as any, url, payload: body as any, headers: { 'x-ca': '1', cookie: `ca_session=${s}` } });
  if (r.statusCode !== 200) throw new Error(`${url}: ${r.statusCode} ${r.body.slice(0, 200)}`);
  return r.json();
};
const people = (await owner.query('select email, roles from users order by name')).rows as { email: string; roles: string[] }[];
const sessions: { s: string; role: string }[] = [];
for (const p of people) sessions.push({ s: await login(p.email), role: p.roles[0]! });
const who = Object.fromEntries(['principal', 'partner', 'manager', 'article'].map((r) => [r, sessions.find((x) => x.role === r)!.s])) as Record<string, string>;
const month = (await call(who.principal!, 'GET', '/api/me')).today.slice(0, 7);
const mine = (await call(who.article!, 'GET', '/api/work?mine=1')).rows;
const time = async (name: string, role: string, url: string) => {
  const ms: number[] = [];
  for (let i = 0; i < 4; i++) { const a = performance.now(); await call(who[role]!, 'GET', url); ms.push(performance.now() - a); }
  ms.sort((a, b) => a - b);
  console.log(`${`${name}, ${role}`.padEnd(42)} median ${ms[2]!.toFixed(0).padStart(5)} ms   worst ${ms[3]!.toFixed(0).padStart(5)} ms`);
};
for (const role of ['principal', 'partner', 'manager']) {
  await time('morning', role, '/api/morning');
  await time('status board by type', role, `/api/board?by=type&from=${month}-01&to=2099-01-01`);
  await time('status board by person', role, `/api/board?by=assignee&from=${month}-01&to=2099-01-01`);
  await time('work, first page', role, '/api/work');
  await time('work at risk', role, '/api/work?slice=due10_risk');
  await time('work search', role, '/api/work?q=Sharma%20Textiles');
  await time('clients, first page', role, '/api/clients');
  await time('client search', role, '/api/clients?q=Traders%2099');
  await time('client type-ahead', role, '/api/pick?q=desai%20f');
  await time('documents needed', role, '/api/outstanding');
  await time('team load', role, '/api/load');
}
await time('clients, page 1,000', 'principal', '/api/clients?offset=49950');
await time('search by PAN', 'principal', '/api/clients?q=AAAPK1000L');
await time('invoices', 'principal', '/api/invoices');
await time('work against fees', 'principal', '/api/wip');
await time('DSC and UDIN', 'principal', '/api/udins');
await time('due-date rules', 'principal', '/api/rules');
await time('my work', 'article', '/api/work?mine=1');
await time('task page', 'article', `/api/tasks/${mine[0].task_id}`);

// The evening before a due date: everyone at once, each opening another screen every two seconds, which is faster than people read.
t0 = performance.now();
const lat: number[] = [];
await Promise.all(sessions.map(async ({ s, role }, i) => {
  const list = role === 'article' ? ['/api/work?mine=1', '/api/work?mine=1&slice=unverified', `/api/clients`] : ['/api/morning', '/api/work?slice=due10', '/api/clients', `/api/board?by=type&from=${month}-01&to=2099-01-01`];
  await new Promise((r) => setTimeout(r, (i * 2000) / sessions.length));
  for (let k = i; performance.now() - t0 < 14_000; k++) { const a = performance.now(); await call(s, 'GET', list[k % list.length]!); const ms = performance.now() - a; lat.push(ms); await new Promise((r) => setTimeout(r, Math.max(0, 2000 - ms))); }
}));
lat.sort((a, b) => a - b);
console.log(`61 people, a new screen every 2 seconds: ${lat.length} requests, median ${lat[lat.length >> 1]!.toFixed(0)} ms, 95th percentile ${lat[Math.floor(lat.length * 0.95)]!.toFixed(0)} ms, worst ${lat.at(-1)!.toFixed(0)} ms`);
await app.close();
await pool.end();
await owner.end();
