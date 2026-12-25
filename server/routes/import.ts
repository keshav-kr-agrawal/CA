import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { addDocument, readDocument } from '../domain/documents.ts';
import { draftImport, FIELDS, guess, inOrder, readRows, saveImport, SMALL, type ImportOptions } from '../domain/import.ts';
import { person, startJob, STEPS } from '../bulk.ts';
import type { Tx } from '../db.ts';
import { STATE_NAMES } from '../domain/identifiers.ts';
import { fail, found } from '../errors.ts';
import { activeStaff, can, dayString, route, text, uuid } from '../http.ts';

type Drafts = ReturnType<typeof draftImport>;
const rowsIn = (groups: Drafts['groups']) => groups.reduce((n, g) => n + [...g.entities.values()].reduce((m, e) => m + e.rows.length, 0), 0);
async function drafts(t: Tx, imp: { document_id: string; filename: string }, o: ImportOptions, wait = false): Promise<Drafts> {
  const { bytes } = await readDocument(t, imp.document_id);
  return draftImport(await readRows(bytes, imp.filename, wait), o);
}

/** The file being imported in the background, kept between batches so it is read once. */
let reading: { job: string; drafts: Drafts } | undefined;
const BATCH = 100;
const KEEP = 2000;
STEPS.import = async (t, job) => {
  const { import_id, options } = job.params;
  if (reading?.job !== job.id) reading = { job: job.id, drafts: await drafts(t, found(await t.one('select document_id, filename from imports where id=$1', [import_id])), options, true) };
  const { groups, report } = reading.drafts;
  const from = Number(job.cursor ?? 0);
  // Someone may have left, or lost the permission, since the last batch.
  const by = await person(t, job.created_by, 'add_clients');
  await activeStaff(t, [options.partner_id, options.manager_id]);
  const r = await saveImport(t, groups.slice(from, from + BATCH), options, import_id, by);
  const was = job.cursor === null ? { clients: 0, entities: 0, left_out: report.length, rows: report.slice(0, KEEP) } : job.result;
  const bad = r.rows.filter((x) => !x.ok);
  const result = { clients: was.clients + r.clients, entities: was.entities + r.entities, left_out: was.left_out + bad.length, rows: [...was.rows, ...bad].slice(0, KEEP) };
  const done = Math.min(BATCH, groups.length - from);
  const finished = from + BATCH >= groups.length;
  if (finished) {
    reading = undefined;
    await t.update('imports', import_id, { result: result as any });
  }
  return { cursor: String(from + done), done, result, finished };
};

/** Registered in a scope of its own, so that no other address takes files of this size, and only after sign-in. */
export async function importRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('onRequest', async (req) => { if (!req.session?.mfa_ok) fail(401, 'Sign in to continue'); });
  app.addContentTypeParser('application/x-tracker', { parseAs: 'buffer', bodyLimit: 40 * 1024 * 1024 }, (_r, b, done) => done(null, b));

  // Step 1: keep the original, show what was understood.
  route(app, 'POST', '/api/import', { can: 'add_clients', query: z.object({ filename: text(200) }) }, async ({ t, query, req, user }) => {
    if (!Buffer.isBuffer(req.body)) fail(415, 'Upload an .xlsx or .csv file');
    const bytes = req.body as Buffer;
    const rows = await readRows(bytes, query.filename);
    if (rows.length < 2) fail(422, 'This file has no rows');
    const doc = await addDocument(t, { groupId: null, source: 'import', filename: query.filename, bytes, userId: user.id });
    const id = randomUUID();
    await t.insert('imports', { id, filename: query.filename, document_id: doc.id, created_by: user.id });
    const g = guess(rows);
    return { id, ...g, columns: Array.from({ length: Math.max(...rows.slice(0, 50).map((r) => r.length)) }, (_, i) => rows[g.header]?.[i] || `Column ${i + 1}`), sample: rows.slice(g.header + 1, g.header + 6), rows: rows.length - g.header - 1 };
  });

  // Step 2: dry_run goes through exactly the same code and then undoes it, so the preview is the truth.
  route(app, 'POST', '/api/import/:id/run', {
    can: 'add_clients',
    body: z.object({
      dry_run: z.boolean(), header: z.number().int().min(0).max(50), mapping: z.partialRecord(z.enum(FIELDS), z.number().int().min(0).max(500)), partner_id: uuid, manager_id: uuid,
      state: z.enum(STATE_NAMES as [string, ...string[]]), track_from: dayString, letters_on_record: z.boolean(), authorisations_on_record: z.boolean(),
    }),
  }, async ({ t, params, body: input, user }) => {
    const body = { ...input, fees: can(user, 'fees') };
    if (input.mapping.fee !== undefined && !body.fees) fail(403, 'You do not have permission to record fees. Leave the fee column out.');
    const imp = found(await t.one('select * from imports where id=$1 for update', [params.id]), 'Import not found');
    if (imp.result) fail(409, 'This file has already been imported');
    await activeStaff(t, [body.partner_id, body.manager_id]);
    const { groups, report } = await drafts(t, imp, body);
    const large = rowsIn(groups) > SMALL;
    if (large && !body.dry_run) {
      await t.update('imports', imp.id, { mapping: body.mapping, result: { background: true } as any });
      await t.event('import', 'imports', imp.id, null, { clients: groups.length, letters_on_record: body.letters_on_record, authorisations_on_record: body.authorisations_on_record });
      const { dry_run: _d, ...options } = body;
      return startJob(t, 'import', `Importing ${groups.length.toLocaleString('en-IN')} clients from ${imp.filename}`, { import_id: imp.id, options }, groups.length);
    }
    // A large file is read in full, and the first clients in it are saved and undone, to show what will happen.
    const trial = large ? groups.slice(0, 200) : groups;
    await t.q('savepoint before_import');
    const result = await saveImport(t, trial, body, imp.id, user);
    result.rows = inOrder([...report, ...result.rows]);
    if (body.dry_run) await t.q('rollback to savepoint before_import');
    else {
      await t.update('imports', imp.id, { mapping: body.mapping, result: result as any });
      await t.event('import', 'imports', imp.id, null, { clients: result.clients, entities: result.entities, letters_on_record: body.letters_on_record, authorisations_on_record: body.authorisations_on_record });
    }
    return large ? { ...result, large: { clients: groups.length, entities: groups.reduce((n, g) => n + g.entities.size, 0), tried: trial.length } } : result;
  });
}
