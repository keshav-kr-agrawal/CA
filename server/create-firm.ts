import { randomUUID } from 'node:crypto';
import { newWrappedFirmKey } from './crypto.ts';
import { pool, tx, type Tx } from './db.ts';
import { issueSetupLink } from './auth.ts';
import { RULES, TEMPLATES } from './engine/catalogue.ts';
import { STATE_NAMES } from './domain/identifiers.ts';
import pg from 'pg';
import { config } from './config.ts';

export interface NewFirm {
  name: string;
  state: string;
  adminName: string;
  adminEmail: string;
  adminRoles?: string[];
}

/** Gives a new, empty firm its own copy of the rules and templates, and one administrator. */
export async function fillFirm(t: Tx, f: NewFirm): Promise<{ adminId: string; setupLink: string }> {
  await t.insertMany('due_rules', RULES.map((r) => ({ id: randomUUID(), code: r.code, version: 1, name: r.name, obligation_type: r.type, service: r.service, portal: r.portal, definition: r.def, effective_from: r.from, source_note: r.note, active: true, created_at: new Date() })));
  await t.insertMany('task_templates', TEMPLATES.map((x) => ({
    id: randomUUID(), task_type: x.type, title: x.title, adhoc: !!x.adhoc, checklist: x.docs.map((d) => (typeof d === 'string' ? { label: d, required: true } : { label: d[0], required: false })),
    figures: (x.figures ?? []).map(([key, label]) => ({ key, label })), estimate_minutes: x.minutes, requires_signer: !!x.signer, requires_udin: !!x.udin, requires_dsc: !!x.dsc, needs_verification: !!x.verify, ack_type: x.ack ?? null,
  })));
  const adminId = randomUUID();
  await t.insert('users', { id: adminId, name: f.adminName, email: f.adminEmail, roles: f.adminRoles ?? ['principal', 'partner'] });
  return { adminId, setupLink: await issueSetupLink(t, adminId) };
}

/** Creates a firm with its own encryption key. Run by hand on the server, as the database owner: the app itself has no right to add a firm. */
export async function createFirm(f: NewFirm, then?: (t: Tx, adminId: string) => Promise<void>): Promise<{ firmId: string; adminId: string; setupLink: string }> {
  if (!STATE_NAMES.includes(f.state)) throw new Error(`Unknown State "${f.state}"`);
  const firmId = randomUUID();
  const ctx = { firmId, system: true, actor: 'operator' };
  const owner = new pg.Pool({ connectionString: config.ownerDatabaseUrl, max: 1 });
  try {
    // All or nothing: a mistyped or already used email must not leave an empty firm behind.
    const made = await tx(ctx, async (t) => {
      await t.q('insert into firms (id, legal_name, state, states_of_practice, data_key_wrapped) values ($1,$2,$3,$4,$5)', [firmId, f.name, f.state, [f.state], newWrappedFirmKey(firmId)]);
      return fillFirm(t, f);
    }, owner);
    if (then) await tx(ctx, (t) => then(t, made.adminId));
    return { firmId, ...made };
  } finally {
    await owner.end();
  }
}

if (import.meta.main) {
  const [name, state, adminName, adminEmail] = process.argv.slice(2);
  if (!adminEmail) {
    console.error('Usage: npm run create-firm -- "<firm name>" "<State>" "<administrator name>" <administrator email>');
    process.exit(1);
  }
  const r = await createFirm({ name: name!, state: state!, adminName: adminName!, adminEmail });
  console.log(`Created. The administrator sets a password here within 72 hours:\n${r.setupLink}`);
  await pool.end();
}
