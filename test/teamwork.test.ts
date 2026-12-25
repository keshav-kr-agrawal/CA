import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { app, Client, close, newClient, newFirm, owner, toApproved, tx, uid, type Firm } from './helpers.ts';
import { morningEmails } from '../server/digest.ts';
import { linkToken } from '../server/crypto.ts';

let F: Firm, G: Firm, c: Awaited<ReturnType<typeof newClient>>, other: typeof c;
const FIGURES = { taxable: 100000, output_tax: 18000, invoices: 12 };
before(async () => {
  F = await newFirm('team'); G = await newFirm('rival');
  c = await newClient(F, {}, { trackFrom: '2026-10-01' });
  other = await newClient(F, { name: 'Of partner2', partner_id: F.ids.partner2, manager_id: F.ids.manager2, preparer_id: F.ids.article2 }, { trackFrom: '2026-10-01' });
});
after(close);
const bell = async (who: string) => (await F.as[who]!.get('/api/notifications')).rows as any[];
const clear = () => owner.query('delete from notifications');
const gst = (w: typeof c, n = 0) => w.work.filter((x) => x.task_type === 'GSTR-1' && x.task_id)[n]!;

test('comments sit with the work, reach the people on it, and cannot be used to let someone in', async () => {
  await clear();
  const k = gst(c);
  await F.as.article!.post(`/api/tasks/${k.task_id}/comments`, { body: 'The December sales look low.', mentions: [F.ids.partner] });
  assert.equal((await bell('manager'))[0].comment, 'The December sales look low.');
  assert.equal((await bell('partner'))[0].mentioned, true);
  assert.equal((await bell('article')).length, 0); // not told about their own
  const refused = await F.as.article!.call('POST', `/api/tasks/${k.task_id}/comments`, { body: 'look', mentions: [F.ids.article2] });
  assert.match(refused.body.error, /article2 cannot see this work/);
  assert.equal((await F.as.article2!.call('POST', `/api/tasks/${k.task_id}/comments`, { body: 'hello' })).status, 404);
  assert.equal((await G.as.principal!.call('POST', `/api/tasks/${k.task_id}/comments`, { body: 'hello' })).status, 404);
  assert.equal((await F.as.article!.call('POST', `/api/tasks/${k.task_id}/comments`, { body: 'hello', mentions: [G.ids.partner] })).status, 422);
  assert.equal((await F.as.manager!.get(`/api/tasks/${k.task_id}`)).comments[0].mentions[0], 'partner');
  await assert.rejects(tx({ firmId: F.firmId, system: true }, (t) => t.q('delete from task_comments')), /permission denied|append-only/);

  // Access that ended hides the words too.
  await F.as.principal!.post('/api/tasks/assign', { ids: c.work.filter((x) => x.task_id && x.is_open).map((x) => x.task_id), assigned_to: F.ids.manager2 });
  await F.as.manager!.post(`/api/tasks/${k.task_id}/comments`, { body: 'Second one' });
  assert.equal((await owner.query(`select count(*)::int n from notifications where user_id=$1`, [F.ids.article])).rows[0].n, 0);
  await F.as.principal!.post('/api/tasks/assign', { ids: c.work.filter((x) => x.task_id && x.is_open).map((x) => x.task_id), assigned_to: F.ids.article });
  assert.equal((await bell('article'))[0].kind, 'assigned_many');
});

test('each hand-over is announced to the next person, once, and never to a stranger', async () => {
  await clear();
  const k = gst(c);
  await toApproved(F, k.task_id, FIGURES).catch(async () => { throw new Error(JSON.stringify((await F.as.article!.get(`/api/tasks/${k.task_id}`)).template)); });
  assert.deepEqual((await bell('manager')).map((n) => [n.kind, n.title]), [['to_review', k.title]]);
  assert.deepEqual((await bell('article')).map((n) => n.kind), ['approved']);
  assert.equal((await F.as.article!.get('/api/notifications/count')).n, 1);
  await F.as.partner!.post('/api/notifications/read', {}); // someone else's stay as they are
  assert.equal((await F.as.article!.get('/api/notifications/count')).n, 1);
  await F.as.article!.post('/api/notifications/read', { task: k.task_id });
  assert.equal((await F.as.article!.get('/api/notifications/count')).n, 0);
  assert.equal((await owner.query('select count(*)::int n from notifications where user_id = any($1)', [[F.ids.article2, F.ids.manager2, G.ids.principal]])).rows[0].n, 0);
  await assert.rejects(tx({ firmId: F.firmId, userId: F.ids.article }, (t) => t.q('update notifications set user_id=$1', [F.ids.article])), /permission denied/);
});

const page = (token: string, path: string, body: object, ip = '10.1.1.1') => app.inject({ method: 'POST', url: `/api/approve/${token}${path}`, headers: { 'x-ca': '1' }, payload: body, remoteAddress: ip });
async function ask() {
  const k = gst(c);
  const r = await F.as.manager!.post(`/api/tasks/${k.task_id}/ask-client`, { note: 'Tax is higher because of the new shop.' });
  return { k, r, token: r.url.split('/a/')[1] as string, check: c.client.entities[0].pan.slice(5) as string };
}

test('the client approves the figures through a link that shows nothing without part of the PAN', async () => {
  await clear();
  assert.equal((await F.as.article!.call('POST', `/api/tasks/${gst(c).task_id}/ask-client`, {})).status, 403);
  assert.equal((await F.as.manager!.call('POST', `/api/tasks/${gst(c, 1)?.task_id ?? c.work.find((x) => x.task_id && x.status === 'not_started').task_id}/ask-client`, {})).status, 409);
  const { k, r, token, check } = await ask();
  assert.equal(r.pan_ends, check);
  const sent = (await owner.query(`select body from messages where task_id=$1 and kind='approval'`, [k.task_id])).rows[0].body;
  assert.ok(sent.includes(r.url) && !sent.includes(check) && !/18,?000/.test(sent)); // the message carries neither the answer nor the figures
  const wrong = await page(token, '', { check: 'XXXXX' });
  assert.equal(wrong.statusCode, 403);
  assert.match(wrong.json().error, /4 tries left/);
  assert.ok(!wrong.body.includes('18000'));
  const seen = (await page(token, '', { check: check.toLowerCase() })).json();
  assert.ok(seen.figures.some((f: any) => f.value === 18000));
  assert.deepEqual(Object.keys(seen).sort(), ['asked_by', 'contact', 'document', 'entity', 'figures', 'firm', 'logo', 'note', 'period', 'phone', 'work']);
  assert.equal((await page(token, '/answer', { check, answer: 'changes', name: 'Asha' })).statusCode, 422);
  assert.equal((await page(token, '/answer', { check: '00000', answer: 'approved', name: 'Asha' })).statusCode, 403);
  assert.equal((await page(token, '/answer', { check, answer: 'approved', name: 'Asha Rao' }, '10.7.7.7')).statusCode, 200);
  const a = (await F.as.article!.get(`/api/tasks/${k.task_id}`)).approvals[0];
  assert.deepEqual([a.status, a.answered_name, a.answered_ip, a.version], ['approved', 'Asha Rao', '10.7.7.7', 1]);
  assert.deepEqual((await bell('article')).map((n) => [n.kind, n.detail.answer]), [['client_answer', 'approved']]);
  // Answered means closed: nothing more to see, nothing to change, by anyone.
  assert.equal((await page(token, '', { check })).statusCode, 410);
  await assert.rejects(tx({ firmId: F.firmId, system: true }, (t) => t.q(`update client_approvals set status='changes'`)), /already been answered/);
});

test('an approval cannot be guessed, forged by staff, used for another purpose, or outlive the figures it was for', async () => {
  const { k, token, check } = await ask();
  // A flood of guesses sent together gets five tries, and the right answer is refused after that.
  const all = await Promise.all(Array.from({ length: 30 }, (_, i) => page(token, '', { check: `0000${i % 10}` })));
  assert.equal(all.filter((r) => r.statusCode === 403).length, 5);
  assert.equal((await page(token, '', { check })).statusCode, 410);
  assert.ok((await bell('manager')).some((n) => n.detail.what === 'approval_locked'));

  const next = await ask();
  const id = (await F.as.manager!.get(`/api/tasks/${k.task_id}`)).approvals[0].id;
  await assert.rejects(tx({ firmId: F.firmId, userId: F.ids.manager }, (t) => t.q(`update client_approvals set status='approved', answered_at=now() where id=$1`, [id])), /Only the client/);
  await assert.rejects(tx({ firmId: F.firmId, userId: F.ids.manager }, (t) => t.q(`update client_approvals set shown='[]' where id=$1`, [id])), /cannot be changed/);
  assert.equal((await app.inject({ url: `/api/public/${next.token}` })).statusCode, 410);
  assert.equal((await page(linkToken(id), '', { check })).statusCode, 410); // signed for uploads, not for this
  assert.equal((await page(linkToken(uid(), 'approval'), '', { check })).statusCode, 410);
  // Work taken back for changes: the link stops with it.
  await F.as.manager!.post(`/api/tasks/${k.task_id}/progress`, { to: 'in_progress' });
  assert.equal((await page(next.token, '', { check })).statusCode, 410);
  assert.equal((await F.as.manager!.get(`/api/tasks/${k.task_id}`)).approvals[0].status, 'withdrawn');
});

test('leave: asked for, agreed by someone else, and counted against the week', async () => {
  await clear();
  const cap = async () => (await F.as.manager!.get('/api/load')).people.find((p: any) => p.user_id === F.ids.article);
  const full = (await cap()).capacity;
  await F.as.article!.post('/api/leave', { from_day: '2026-12-28', to_day: '2026-12-29', reason: 'Exams' });
  assert.equal((await F.as.article!.call('POST', '/api/leave', { from_day: '2026-12-29', to_day: '2026-12-30' })).status, 409);
  assert.equal((await F.as.article!.call('POST', '/api/leave', { user_id: F.ids.article2, from_day: '2026-12-29', to_day: '2026-12-30' })).status, 403);
  assert.equal((await cap()).capacity, full); // asking changes nothing yet
  assert.equal((await bell('principal'))[0].kind, 'leave_asked');
  const row = (await F.as.manager!.get('/api/leave')).rows.find((l: any) => l.user_id === F.ids.article);
  assert.equal(row.reason, 'Exams');
  assert.equal((await F.as.article2!.get('/api/leave')).rows.find((l: any) => l.user_id === F.ids.article).reason, null);
  assert.equal((await F.as.article!.call('POST', `/api/leave/${row.id}`, { status: 'approved' })).status, 403);
  await assert.rejects(tx({ firmId: F.firmId, userId: F.ids.article }, (t) => t.q(`update staff_leave set status='approved' where id=$1`, [row.id])), /Someone else/);
  await F.as.manager!.post(`/api/leave/${row.id}`, { status: 'approved' });
  assert.equal((await bell('article'))[0].detail.status, 'approved');
  const after = await cap();
  assert.equal(after.capacity, Math.round(full * 4 / 6)); // two of the six working days from today
  assert.equal(after.away.from_day, '2026-12-28');
  const k = gst(other);
  assert.match((await F.as.principal!.post('/api/tasks/assign', { ids: [k.task_id], assigned_to: F.ids.article })).warning, /article is away from 28 Dec to 29 Dec/);
  await F.as.article!.post(`/api/leave/${row.id}`, { status: 'cancelled' });
  assert.equal((await cap()).capacity, full);
  // A manager can turn a request down, and nobody outside the firm sees any of it.
  await F.as.article2!.post('/api/leave', { from_day: '2027-01-04', to_day: '2027-01-04' });
  const two = (await F.as.manager!.get('/api/leave')).rows.find((l: any) => l.user_id === F.ids.article2);
  await F.as.manager!.post(`/api/leave/${two.id}`, { status: 'refused' });
  assert.equal((await G.as.principal!.get('/api/leave')).rows.length, 0);
});

test('the morning email goes to people with something to do, says nothing about a client, and respects leave and the switch', async () => {
  const run = async () => { const out: { to: string; body: string }[] = []; await morningEmails(F.firmId, () => false, async (to, subject, body) => { out.push({ to, body: `${subject}\n${body}` }); }, true); return out; };
  const all = await run();
  const mine = all.find((m) => m.to === 'article@team.test')!;
  assert.ok(mine);
  for (const m of all) assert.ok(!/Asha|Traders|GSTR|27[A-Z]{5}/.test(m.body), m.body);
  await F.as.article!.patch('/api/me', { digest: false });
  assert.ok(!(await run()).some((m) => m.to === 'article@team.test'));
  await F.as.article!.patch('/api/me', { digest: true });
  await F.as.principal!.post('/api/leave', { user_id: F.ids.article, from_day: '2026-12-24', to_day: '2026-12-24' });
  assert.ok(!(await run()).some((m) => m.to === 'article@team.test'));
});
void Client;
