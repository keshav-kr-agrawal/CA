/**
 * Times the busiest screens for a firm of the largest size the product is meant for: 2,000 entities, 60 people.
 * Needs an empty, migrated database of its own. See docs/operations.md.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { buildApp } from '../server/app.ts';
import { config } from '../server/config.ts';
import { createFirm } from '../server/create-firm.ts';
import { hashPassword } from '../server/crypto.ts';
import { pool } from '../server/db.ts';
import { gstinCheckChar } from '../server/domain/identifiers.ts';

const N = Number(process.env.ENTITIES ?? 2000);
const tag = () => Math.random().toString(36).slice(2, 10);
const PW = 'load check password';
const hash = await hashPassword(PW);
const people: { id: string; email: string; role: string }[] = [];
await createFirm({ name: `Load ${Date.now()}`, state: 'Maharashtra', adminName: 'Admin', adminEmail: `admin@${Date.now()}.load` }, async (t, adminId) => {
  people.push({ id: adminId, email: (await t.one('select email from users'))!.email, role: 'principal' });
  for (let i = 0; i < 60; i++) {
    const role = i < 6 ? 'partner' : i < 18 ? 'manager' : 'article';
    const p = { id: randomUUID(), email: `p${i}@${tag()}.load`, role };
    people.push(p);
    await t.insert('users', { id: p.id, name: `${role} ${i}`, email: p.email, roles: [role] });
  }
  await t.q('update users set password_hash=$1', [hash]);
  await t.q('update firms set mfa_required=false');
});
const app = await buildApp();
const login = async (email: string) => (await app.inject({ method: 'POST', url: '/api/login', headers: { 'x-ca': '1' }, payload: { email, password: PW } })).cookies[0]!.value;
const call = async (s: string, method: string, url: string, body?: unknown, type?: string) => {
  const r = await app.inject({ method: method as any, url, payload: body as any, headers: { 'x-ca': '1', cookie: `ca_session=${s}`, ...(type ? { 'content-type': type } : {}) } });
  if (r.statusCode !== 200) throw new Error(`${url}: ${r.statusCode} ${r.body.slice(0, 200)}`);
  return r.json();
};
const by = (role: string) => people.filter((p) => p.role === role);
const admin = await login(people[0]!.email);
const today = (await call(admin, 'GET', '/api/me')).today;

const letters = (i: number) => String.fromCharCode(65 + (Math.floor(i / 676) % 26), 65 + (Math.floor(i / 26) % 26), 65 + (i % 26));
const chunk = Math.ceil(N / 12);
let t0 = performance.now();
for (let m = 0; m < 12; m++) {
  const rows = ['Group,Name,PAN,GSTIN'];
  for (let i = m * chunk; i < Math.min(N, (m + 1) * chunk); i++) {
    const pan = `${letters(i)}PK${String(1000 + (i % 9000))}L`;
    const f = `27${pan}1Z`;
    rows.push(`Group ${Math.floor(i / 3)},Trader ${i},${pan},${f}${gstinCheckChar(f)}`);
  }
  const f = await call(admin, 'POST', '/api/import?filename=c.csv', Buffer.from(rows.join('\n')), 'application/x-tracker');
  const r = await call(admin, 'POST', `/api/import/${f.id}/run`, { dry_run: false, header: f.header, mapping: f.mapping, partner_id: by('partner')[m % 6]!.id, manager_id: by('manager')[m]!.id, state: 'Maharashtra', track_from: today, letters_on_record: true, authorisations_on_record: true });
  if (m === 0) console.log(`first import: ${r.entities} entities, ${r.sync.created} filings, ${r.sync.tasksOpened} tasks`);
}
console.log(`imported ${N} entities in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
// Spread the work over the assistants, as a manager would.
// The planner has no statistics for a database filled a moment ago; autovacuum does this by itself in real use.
const owner = new pg.Client({ connectionString: config.ownerDatabaseUrl });
await owner.connect();
await owner.query('analyze');
await owner.end();
const all = (await call(admin, 'GET', '/api/work?slice=open&limit=1000')).rows.filter((w: any) => w.task_id);
await Promise.all(by('article').map((a, i) => { const ids = all.filter((_: any, k: number) => k % 42 === i).map((w: any) => w.task_id); return ids.length ? call(admin, 'POST', '/api/tasks/assign', { ids, assigned_to: a.id }) : null; }));

const partner = await login(by('partner')[0]!.email), manager = await login(by('manager')[0]!.email), article = await login(by('article')[0]!.email);
const mine = (await call(article, 'GET', '/api/work?mine=1&slice=open')).rows;
const time = async (name: string, s: string, url: string) => {
  const ms: number[] = [];
  for (let i = 0; i < 8; i++) { const a = performance.now(); await call(s, 'GET', url); ms.push(performance.now() - a); }
  ms.sort((a, b) => a - b);
  console.log(`${name.padEnd(34)} median ${ms[4]!.toFixed(0).padStart(5)} ms   worst ${ms[7]!.toFixed(0).padStart(5)} ms`);
};
await time('morning, administrator', admin, '/api/morning');
await time('morning, partner', partner, '/api/morning');
await time('work list, administrator', admin, '/api/work?slice=open&limit=500');
await time('work list, manager', manager, '/api/work?slice=open&limit=500');
await time('my work, assistant', article, '/api/work?mine=1&slice=open&limit=300');
await time('task page, assistant', article, `/api/tasks/${mine[0].task_id}`);
await time('team load', admin, '/api/load');
await time('clients', admin, '/api/clients');
await time('documents needed', admin, '/api/outstanding');

// The evening before a due date: everyone at once.
const sessions = await Promise.all(people.map((p) => login(p.email)));
t0 = performance.now();
let n = 0;
const lat: number[] = [];
await Promise.all(sessions.map(async (s, i) => {
  const list = i <= 18 ? ['/api/morning', '/api/work?slice=due10&limit=300'] : ['/api/work?mine=1&slice=open&limit=300', '/api/work?mine=1&slice=unverified'];
  while (performance.now() - t0 < 10_000) { const a = performance.now(); await call(s, 'GET', list[n % 2]!); lat.push(performance.now() - a); n++; }
}));
lat.sort((a, b) => a - b);
console.log(`61 people with no pause: ${(n / 10).toFixed(0)} requests a second, median ${lat[lat.length >> 1]!.toFixed(0)} ms, 95th percentile ${lat[Math.floor(lat.length * 0.95)]!.toFixed(0)} ms`);
await app.close();
await pool.end();
