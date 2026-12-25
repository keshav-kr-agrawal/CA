import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { json, type Tx } from '../db.ts';
import { billKey, COLUMNS, compareAll, guessColumns, lacking, monthsOf, readRegister, tax, type Bill, type Columns, type Seen, type Statement } from '../domain/credit.ts';
import { readDocument } from '../domain/documents.ts';
import { readRows } from '../domain/import.ts';
import { periodName } from '../engine/dates.ts';
import { AppError, fail, found } from '../errors.ts';
import { can, onlyMine, route, text, uuid, type User } from '../http.ts';
import { readFileApart } from '../reading.ts';
import { csv } from './billing.ts';

const RESULTS = ['agree', 'likely', 'differs', 'again', 'portal_only', 'books_only', 'apart', 'barred'] as const;
const NAME: Record<string, string> = {
  agree: 'Agrees', likely: 'Probably the same', differs: 'Differs', again: 'Claimed before', portal_only: 'Not in the books', books_only: 'Not reported by the supplier', apart: 'Needs separate handling', barred: 'No credit',
};
const OPEN = ['not_started', 'in_progress', 'blocked', 'in_review'];
const MOST = 50_000;
/**
 * What counts towards the claim: everything that agrees unless someone said no, and whatever else someone said yes to.
 * A supplier's credit note counts until someone says no, because leaving it unanswered must not make the claim too high.
 * A line that a later month has settled is counted there and never here as well.
 */
const TAKEN = `(l.settled_by is null and (l.decision = 'take' or (l.decision is null and (l.result = 'agree' or (l.result in ('likely','differs','portal_only') and l.igst + l.cgst + l.sgst + l.cess < 0)))))`;
/** Bills on which credit is waiting for the supplier. A return of goods they have not reported is not one. */
const MISSING = `l.result = 'books_only' and l.settled_by is null and l.amount > 0 and l.decision is distinct from 'leave'`;

async function theTask(t: Tx, id: string) {
  const k = found(await t.one(`select k.*, o.period_key, o.registration_id, r.identifier gstin, e.legal_name entity_name from tasks k join obligations o on o.id = k.obligation_id join registrations r on r.id = o.registration_id join entities e on e.id = r.entity_id where k.id=$1`, [id]), 'Task not found');
  if (k.task_type !== 'GSTR-3B') fail(422, 'The check against GSTR-2B belongs to GSTR-3B');
  return k;
}
const mayChange = (k: any, u: User) => {
  if (k.assigned_to !== u.id && !can(u, 'approve_work')) fail(403, 'Only the owner or a manager can do this');
  if (!OPEN.includes(k.status)) fail(409, 'These figures are already approved. Send the work back first.');
};
/** The numbers people ask for first. Used here, on the work itself and in the firm's list. */
export const creditSummary = (t: Tx, taskId: string) => t.one(
  `select c.id, c.run_at, u.name run_by, c.warnings, s.* from credit_checks c join users u on u.id = c.run_by cross join lateral (
     select coalesce(sum(l.igst) filter (where ${TAKEN}),0)::bigint igst, coalesce(sum(l.cgst) filter (where ${TAKEN}),0)::bigint cgst, coalesce(sum(l.sgst) filter (where ${TAKEN}),0)::bigint sgst, coalesce(sum(l.cess) filter (where ${TAKEN}),0)::bigint cess,
       coalesce(sum(l.amount) filter (where ${MISSING}),0)::bigint missing, count(*) filter (where ${MISSING})::int missing_n,
       count(distinct l.gstin) filter (where ${MISSING})::int missing_suppliers,
       count(*) filter (where l.result in ('likely','differs','portal_only','apart') and l.decision is null and l.settled_by is null)::int undecided
     from credit_lines l where l.check_id = c.id) s where c.task_id=$1`, [taskId]);

export function creditRoutes(app: FastifyInstance): void {
  route(app, 'GET', '/api/tasks/:id/credit', { query: z.object({ result: z.enum(RESULTS).optional(), q: z.string().trim().max(100).default(''), offset: z.coerce.number().int().min(0).default(0) }) }, async ({ t, params, query, user }) => {
    const k = await theTask(t, params.id!);
    const check = await t.one(`select c.*, u.name run_by_name, s.filename statement, b.filename register from credit_checks c join users u on u.id = c.run_by join documents s on s.id = c.statement_id join documents b on b.id = c.register_id where c.task_id=$1`, [k.id]);
    const files = await t.q(`select d.id, d.filename, d.mime, d.received_at, c.label from documents d left join checklist_items c on c.received_document_id = d.id and c.task_id = $1 where (d.task_id=$1 or c.id is not null) and d.purged_at is null
        and (d.mime like '%spreadsheetml%' or d.mime in ('text/csv','application/json','application/zip')) order by d.received_at desc`, [k.id]);
    const item = await t.one(`select id from checklist_items where task_id=$1 and label ~* 'purchase' order by sort limit 1`, [k.id]);
    const head = { item_id: item?.id ?? null, task: { id: k.id, client_group_id: k.client_group_id, entity: k.entity_name, title: k.title, period_key: k.period_key, gstin: k.gstin, status: k.status }, files, may_change: OPEN.includes(k.status) && (k.assigned_to === user.id || can(user, 'approve_work')) };
    if (!check) return { ...head, check: null };
    const totals = await t.q(`select result, count(*)::int n, coalesce(sum(amount),0)::bigint amount, count(*) filter (where decision is null)::int undecided from credit_lines where check_id=$1 group by 1`, [check.id]);
    const later = await t.one('select period_key from credit_checks where registration_id=$1 and period_key > $2 and run_at < $3 order by period_key limit 1', [k.registration_id, k.period_key, check.run_at]);
    const old = await t.asSystem(() => t.one(`select count(*)::int n, coalesce(sum(amount),0)::bigint amount from credit_lines l where registration_id=$1 and period_key < $2 and ${MISSING}`, [k.registration_id, k.period_key]));
    const lines = await t.q(`select l.id, l.result, l.gstin, l.supplier, l.portal, l.books, l.reason, l.amount, l.igst, l.cgst, l.sgst, l.cess, l.decision, l.note, u.name decided_by, s.period_key settled_in, count(*) over ()::int total
        from credit_lines l left join users u on u.id = l.decided_by left join credit_checks s on s.id = l.settled_by
       where l.check_id=$1 and ($2::text is null or l.result=$2) and ($3 = '' or l.supplier ilike '%' || $3 || '%' or l.gstin ilike '%' || $3 || '%' or l.portal->>'no' ilike '%' || $3 || '%' or l.books->>'no' ilike '%' || $3 || '%')
       order by l.n limit 100 offset $4`, [check.id, query.result ?? null, query.q.replace(/[\\%_]/g, '\\$&'), query.offset]);
    return { ...head, check, summary: await creditSummary(t, k.id), totals, later: later?.period_key ?? null, old, lines: lines.map(({ total: _t, ...l }) => l), found: lines[0]?.total ?? 0 };
  });

  route(app, 'POST', '/api/tasks/:id/credit', {
    body: z.object({ statement_id: uuid, register_id: uuid, header: z.number().int().min(0).max(200).optional(), columns: z.array(z.enum(COLUMNS).nullable()).max(200).optional(), ask: z.boolean().default(false) }),
  }, async ({ t, params, body, user }) => {
    const k = await theTask(t, params.id!);
    mayChange(k, user);
    if (body.statement_id === body.register_id) fail(422, 'Choose two different files: GSTR-2B from the portal and the purchase register from the client');
    const file = async (id: string) => { const d = await readDocument(t, id); if (d.row.client_group_id !== k.client_group_id) throw new AppError(404, 'Document not found'); return d; };
    const [a, b] = [await file(body.statement_id), await file(body.register_id)];
    const st = (await readFileApart<Statement>('statement', a.bytes, a.row.filename, false)) ?? fail(422, 'This GSTR-2B is too large or too complicated to read.');
    const warnings: string[] = [];
    // The wrong client's statement, or the wrong month's, would match almost nothing or, worse, almost everything.
    if (st.gstin && st.gstin !== k.gstin) fail(422, `This GSTR-2B belongs to ${st.gstin}. This return is for ${k.gstin}.`);
    if (st.period && !monthsOf(k.period_key).includes(st.period)) fail(422, `This GSTR-2B is for ${periodName(st.period)}. This return is for ${periodName(k.period_key)}.`);
    if (!st.gstin || !st.period) warnings.push(`The GSTR-2B file does not say ${!st.gstin && !st.period ? 'whose it is or for which month' : !st.gstin ? 'whose it is' : 'which month it is for'}. Check that you chose the right one.`);

    const rows = await readRows(b.bytes, b.row.filename);
    const guess = guessColumns(rows);
    const header = body.header ?? guess.header;
    const headings = (rows[header] ?? []).slice(0, 200);
    // The same client's register looks the same every month, so what somebody chose once is used again.
    const known = body.columns ? undefined : await t.asSystem(() => t.one('select columns from credit_checks where registration_id in (select id from registrations where entity_id=$1) and headings=$2::jsonb order by run_at desc limit 1', [k.entity_id, JSON.stringify(headings)]));
    const columns: Columns = body.columns ?? known?.columns ?? (header === guess.header ? guess.columns : headings.map(() => null));
    const need = lacking(columns);
    if (need || body.ask) return { need: need ? `Which column holds ${need}?` : null, header, headings, columns: headings.map((_, i) => columns[i] ?? null), sample: rows.slice(header + 1, header + 6) };
    const reg = readRegister(rows, header, columns);
    if (!reg.bills.length) return { need: 'No bills were found with these columns. Check each one.', header, headings, columns: headings.map((_, i) => columns[i] ?? null), sample: rows.slice(header + 1, header + 6) };
    if (st.bills.length + reg.bills.length > MOST) fail(422, `This is more than ${MOST.toLocaleString('en-IN')} bills. Split the register by month and retry.`);

    // Running it again replaces the last run, but keeps what people decided about each bill.
    const was = await t.one('select id from credit_checks where task_id=$1 for update', [k.id]);
    const id = was?.id ?? randomUUID();
    const decided = new Map<string, any>();
    if (was) {
      for (const l of await t.q('select key, result, amount, igst + cgst + sgst + cess take, portal, decision, note, decided_by, decided_at from credit_lines where check_id=$1 and (decision is not null or note is not null)', [id])) {
        decided.set(`${l.result}|${l.key}|${l.amount}|${l.take}`, l);
        // Someone who left a reported bill out meant the bill, not the way it happened to be listed that day.
        if (l.decision === 'leave' && l.portal) decided.set(`left|${billKey(l.portal)}|${l.amount}`, l);
      }
      await t.q('delete from credit_lines where check_id=$1', [id]);
      await t.asSystem(() => t.q('update credit_lines set settled_by=null where settled_by=$1', [id]));
    }
    // Whoever does this month may never have seen last month's work, so the client's earlier bills are read on the firm's behalf.
    const [open, done] = await t.asSystem(async () => [
      await t.q(`select id, result, period_key, portal, books from credit_lines where registration_id=$1 and period_key < $2 and result in ('portal_only','books_only') and settled_by is null and decision is null and period_key >= $3 order by period_key`, [k.registration_id, k.period_key, yearsBack(k.period_key)]),
      await t.q(`select result, decision, period_key, portal, books, check_id from credit_lines where registration_id=$1 and task_id <> $2 and portal is not null and result <> 'again' and settled_by is null and (books is not null or result <> 'portal_only' or decision is not null)`, [k.registration_id, k.id]),
    ]);
    const here = periodName(k.period_key);
    const before = { books: new Map<string, Seen[]>(), portal: new Map<string, Seen[]>() };
    const later = new Map<string, string>();
    for (const x of done) for (const side of ['portal', 'books'] as const) {
      const b: Bill | null = x[side];
      if (!b) continue;
      // A later month took this one from here. It is still listed here, as settled there.
      if (b.earlier?.period === here) { later.set(`${side}|${billKey(b)}|${tax(b)}`, x.check_id); continue; }
      const how = x.decision === 'leave' ? 'left' : x.result === 'barred' ? 'barred' : x.books ? 'matched' : 'claimed';
      const seen = { date: b.date, tax: tax(b), month: periodName(x.period_key), how } as Seen;
      for (const [map, key] of side === 'books' ? [[before.books, billKey(b)]] as const : x.books ? [[before.portal, billKey(b)]] as const : [[before.portal, billKey(b)], [before.books, billKey(b)]] as const) { const l = map.get(key); if (l) l.push(seen); else map.set(key, [seen]); }
    }
    const old = (side: 'portal' | 'books'): Bill[] => open.filter((x) => x.result === `${side}_only`).map((x) => ({ ...x[side], earlier: { id: x.id, period: periodName(x.period_key) } }));
    const { lines, repeated } = compareAll([...st.bills, ...old('portal')], [...reg.bills, ...old('books')], before);
    const order = (l: (typeof lines)[number]) => RESULTS.indexOf(l.result);
    const size = (l: (typeof lines)[number]) => Math.abs(tax(l.portal ?? l.books!));
    lines.sort((x, y) => order(x) - order(y) || size(y) - size(x));

    const row = { client_group_id: k.client_group_id, task_id: k.id, registration_id: k.registration_id, period_key: k.period_key };
    const about = { statement_id: a.row.id, register_id: b.row.id, header, columns: json(headings.map((_, i) => columns[i] ?? null)), headings: json(headings), made_on: st.made_on, warnings: json(warnings), skipped: json(reg.skipped.slice(0, 200)), unregistered: reg.unregistered, run_by: user.id };
    if (was) { await t.update('credit_checks', id, about); await t.q('update credit_checks set run_at=now() where id=$1', [id]); } else await t.insert('credit_checks', { id, ...row, ...about });
    const settled = [...repeated];
    await t.insertMany('credit_lines', lines.map((l, n) => {
      for (const s of [l.portal, l.books]) if (s?.earlier) settled.push(s.earlier.id);
      const any = l.portal ?? l.books!;
      // A bill that was matched is remembered as the client booked it, so that a second booking is recognised.
      const key = billKey(l.books ?? any);
      const amount = tax(any);
      const d = decided.get(`${l.result}|${key}|${amount}|${tax(l.take)}`) ?? (l.portal ? decided.get(`left|${billKey(l.portal)}|${amount}`) : undefined);
      const side = l.result === 'portal_only' ? 'portal' : 'books';
      return { id: randomUUID(), ...row, check_id: id, n, result: l.result, gstin: any.gstin, supplier: l.books?.name || l.portal?.name || any.gstin, portal: l.portal, books: l.books, reason: l.reason, key, amount,
        igst: l.take.igst, cgst: l.take.cgst, sgst: l.take.sgst, cess: l.take.cess, decision: d?.decision ?? null, note: d?.note ?? null, decided_by: d?.decided_by ?? null, decided_at: d?.decided_at ?? null, settled_by: l.result === 'portal_only' || l.result === 'books_only' ? later.get(`${side}|${billKey(any)}|${amount}`) ?? null : null };
    }));
    if (settled.length) await t.asSystem(() => t.q('update credit_lines set settled_by=$1 where id = any($2)', [id, settled]));
    await t.event('credit check', 'tasks', k.id, k.client_group_id, { statement: a.row.filename, register: b.row.filename, lines: lines.length });
    return { id, lines: lines.length };
  });

  // Yes or no to one line or many. Nothing here changes what the client or the supplier recorded.
  route(app, 'POST', '/api/tasks/:id/credit/decide', { body: z.object({ ids: z.array(uuid).min(1).max(500), decision: z.enum(['take', 'leave']).nullable(), note: text(500).nullish() }) }, async ({ t, params, body, user }) => {
    const k = await theTask(t, params.id!);
    mayChange(k, user);
    const n = await t.run(`update credit_lines set decision=$3, note=$4, decided_by=$5, decided_at=now() where task_id=$1 and id = any($2) and settled_by is null and result not in ('again','barred') and ($3::text is distinct from 'take' or (result in ('likely','differs','portal_only','apart','agree') and igst + cgst + sgst + cess <> 0))`, [k.id, body.ids, body.decision, body.note ?? null, user.id]);
    if (!n) fail(422, 'This line has no credit to claim, or it was settled in another month');
    await t.event('credit decision', 'tasks', k.id, k.client_group_id, { lines: n, decision: body.decision, note: body.note ?? null });
    return { n };
  });

  route(app, 'GET', '/api/tasks/:id/credit.csv', {}, async ({ t, params, reply }) => {
    const k = await theTask(t, params.id!);
    const c = found(await t.one('select id from credit_checks where task_id=$1', [k.id]), 'Nothing has been checked yet');
    const lines = await t.q(`select l.*, ${TAKEN} taken from credit_lines l where check_id=$1 order by n`, [c.id]);
    const r = (p: number) => (p / 100).toFixed(2);
    const side = (b: any) => (b ? [b.no, b.date, r(b.taxable), r(b.igst), r(b.cgst), r(b.sgst), r(b.cess)] : ['', '', '', '', '', '', '']);
    await t.event('download', 'tasks', k.id, k.client_group_id, { what: 'credit check' });
    const heads = (x: string) => ['number', 'date', 'taxable value', 'IGST', 'CGST', 'SGST', 'cess'].map((h) => `${x} ${h}`);
    return () => reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="GSTR-2B check ${k.gstin} ${k.period_key}.csv"`).send(
      csv([['Result', 'Supplier', 'GSTIN', ...heads('GSTR-2B'), ...heads('Books'), 'What we found', 'Claimed', 'Claim IGST', 'Claim CGST', 'Claim SGST', 'Claim cess', 'Note'],
        ...lines.map((l) => [NAME[l.result], l.supplier, l.gstin, ...side(l.portal), ...side(l.books), l.reason, l.taken ? 'Yes' : 'No', ...(l.taken ? [r(l.igst), r(l.cgst), r(l.sgst), r(l.cess)] : ['0.00', '0.00', '0.00', '0.00']), l.note])]));
  });

  // Bills the client paid tax on and the supplier has not reported, supplier by supplier, ready to send on.
  route(app, 'GET', '/api/tasks/:id/credit/suppliers', {}, async ({ t, params }) => {
    const k = await theTask(t, params.id!);
    return t.q(`select l.gstin, max(l.supplier) supplier, sum(l.amount)::bigint amount, json_agg(json_build_object('no', l.books->>'no', 'date', l.books->>'date', 'taxable', (l.books->>'taxable')::bigint, 'tax', l.amount) order by l.books->>'date') bills
      from credit_lines l join credit_checks c on c.id = l.check_id where c.task_id=$1 and ${MISSING} group by 1 order by 3 desc limit 300`, [k.id]);
  });

  // Every GSTIN's credit for one month, for whoever runs the work.
  route(app, 'GET', '/api/credit', { office: true, query: z.object({ period: z.string().regex(/^\d{4}-\d{2}(-Q[1-4])?$/).optional(), show: z.enum(['all', 'todo', 'risk']).default('all'), offset: z.coerce.number().int().min(0).default(0) }) }, async ({ t, query, user }) => {
    const mine = onlyMine(user, 'w.client_group_id');
    const periods = (await t.q(`select period_key, min(statutory_due)::text due from work w where ${mine} and task_type='GSTR-3B' and task_id is not null and statutory_due between app_today() - 100 and app_today() + 45 group by 1 order by 2 desc, 1 desc`)).map((x) => x.period_key as string);
    const period = query.period ?? (await t.one(`select period_key from work w where ${mine} and task_type='GSTR-3B' and task_id is not null and statutory_due >= app_today() - 5 order by statutory_due, period_key limit 1`))?.period_key ?? periods[0] ?? null;
    if (!period) return { periods, period: null, rows: [], total: 0, totals: null };
    const base = `from work w left join credit_checks c on c.task_id = w.task_id left join lateral (
        select coalesce(sum(l.igst + l.cgst + l.sgst + l.cess) filter (where ${TAKEN}),0)::bigint claim, coalesce(sum(l.amount) filter (where ${MISSING}),0)::bigint missing,
          count(*) filter (where l.result in ('likely','differs','portal_only','apart') and l.decision is null and l.settled_by is null)::int undecided from credit_lines l where l.check_id = c.id) s on true
      where ${mine} and w.task_type='GSTR-3B' and w.task_id is not null and w.period_key=$1`;
    const totals = await t.one(`select count(*)::int n, count(c.id)::int checked, coalesce(sum(s.claim),0)::bigint claim, coalesce(sum(s.missing),0)::bigint missing, count(*) filter (where s.missing > 0)::int risky ${base}`, [period]);
    const rows = await t.q(`select w.task_id, w.status, w.review_stage, w.title, w.statutory_due::text, w.is_open, e.legal_name entity, r.identifier gstin, u.name assignee, c.run_at, s.claim, s.missing, s.undecided
        ${base.replace('from work w', 'from work w join entities e on e.id = w.entity_id join registrations r on r.id = w.registration_id left join users u on u.id = w.assigned_to')}
        ${query.show === 'todo' ? 'and c.id is null' : query.show === 'risk' ? 'and s.missing > 0' : ''} order by ${query.show === 'todo' ? '' : 's.missing desc nulls last,'} e.legal_name, r.identifier limit 50 offset $2`, [period, query.offset]);
    return { periods, period, rows, total: query.show === 'todo' ? totals.n - totals.checked : query.show === 'risk' ? totals.risky : totals.n, totals };
  });
}
/** Credit for a year lapses after the next one, so older leftovers are not worth looking through. */
const yearsBack = (period: string): string => `${Number(period.slice(0, 4)) - 2}${period.slice(4)}`;
