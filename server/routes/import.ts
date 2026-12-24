import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { addDocument, readDocument } from '../domain/documents.ts';
import { FIELDS, guess, readRows, runImport } from '../domain/import.ts';
import { STATE_NAMES } from '../domain/identifiers.ts';
import { fail, found } from '../errors.ts';
import { dayString, MONEY, route, text, uuid } from '../http.ts';

export function importRoutes(app: FastifyInstance): void {
  app.addContentTypeParser('application/x-tracker', { parseAs: 'buffer', bodyLimit: 15 * 1024 * 1024 }, (_r, b, done) => done(null, b));

  // Step 1: keep the original, show what was understood.
  route(app, 'POST', '/api/import', { roles: MONEY, query: z.object({ filename: text(200) }) }, async ({ t, query, req, user }) => {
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
    roles: MONEY,
    body: z.object({
      dry_run: z.boolean(), header: z.number().int().min(0).max(50), mapping: z.partialRecord(z.enum(FIELDS), z.number().int().min(0).max(500)), partner_id: uuid, manager_id: uuid,
      state: z.enum(STATE_NAMES as [string, ...string[]]), track_from: dayString, letters_on_record: z.boolean(), authorisations_on_record: z.boolean(),
    }),
  }, async ({ t, params, body, user }) => {
    const imp = found(await t.one('select * from imports where id=$1 for update', [params.id]), 'Import not found');
    if (imp.result) fail(409, 'This file has already been imported');
    const { bytes } = await readDocument(t, imp.document_id);
    const rows = await readRows(bytes, imp.filename);
    await t.q('savepoint before_import');
    const result = await runImport(t, rows, body, imp.id, user);
    if (body.dry_run) await t.q('rollback to savepoint before_import');
    else {
      await t.update('imports', imp.id, { mapping: body.mapping, result: result as any });
      await t.event('import', 'imports', imp.id, null, { clients: result.clients, entities: result.entities, letters_on_record: body.letters_on_record, authorisations_on_record: body.authorisations_on_record });
    }
    return result;
  });
}
