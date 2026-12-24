/** Opens every stored file with its firm's key, compares its checksum, and re-verifies each firm's audit chain. */
import { sha256 } from '../server/crypto.ts';
import { pool, preAuth, tx } from '../server/db.ts';
import * as storage from '../server/storage.ts';

let bad = 0;
for (const { id: firmId } of await preAuth<{ id: string }>('select all_firm_ids() id', []))
  await tx({ firmId, system: true, actor: 'restore check' }, async (t) => {
    const key = await storage.firmKey(t);
    const docs = await t.q('select id, storage_key, sha256 from documents where purged_at is null');
    for (const d of docs) {
      const ok = await storage.get(key, d.storage_key).then((b) => sha256(b).toString('hex') === d.sha256, () => false);
      if (!ok) { bad++; console.error(`document ${d.id} cannot be read or has changed`); }
    }
    const a = (await t.one('select * from audit_verify()'))!;
    if (a.broken_at) { bad++; console.error(`audit log broken at entry ${a.broken_at}`); }
    const n = (await t.one('select (select count(*) from client_groups)::int clients, (select count(*) from tasks)::int tasks'))!;
    console.log(`firm ${firmId}: ${n.clients} clients, ${n.tasks} tasks, ${docs.length} documents read, ${a.entries} audit entries verified`);
  });
await pool.end();
console.log(bad ? `${bad} problems found` : 'Restore is good');
process.exit(bad ? 1 : 0);
