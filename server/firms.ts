import pg from 'pg';
import { config } from './config.ts';

/** For whoever runs the server: see every firm, and stop or restart one. Shows sizes only, never client data. */
const [command = 'list', which, ...rest] = process.argv.slice(2);
const db = new pg.Client({ connectionString: config.ownerDatabaseUrl });
await db.connect();
try {
  if (command === 'list') {
    const { rows } = await db.query(`select f.id, f.legal_name as firm, f.status, f.created_at::date::text as since,
        (select count(*)::int from users u where u.firm_id = f.id and u.status='active') people,
        (select count(*)::int from users u where u.firm_id = f.id and u.status='active' and 'principal' = any(u.roles)) admins,
        (select count(*)::int from client_groups g where g.firm_id = f.id and g.status='active') clients
      from firms f order by f.legal_name`);
    console.table(rows);
  } else if ((command === 'suspend' || command === 'resume') && which) {
    const status = command === 'suspend' ? 'suspended' : 'active';
    const { rows } = await db.query('update firms set status=$2 where id::text=$1 and status<>$2 returning id, legal_name', [which, status]);
    if (!rows.length) throw new Error(`No firm with id ${which} to ${command}. Run "npm run firms" to see them.`);
    if (command === 'suspend') await db.query('update sessions set revoked_at=now() where firm_id=$1 and revoked_at is null', [rows[0].id]);
    await db.query('begin');
    await db.query(`select set_config('app.firm_id',$1,true), set_config('app.system','on',true), set_config('app.actor','operator',true)`, [rows[0].id]);
    await db.query('select audit_event($1,$2,$3,null,$4)', [`firm_${status}`, 'firms', rows[0].id, JSON.stringify({ reason: rest.join(' ') || null })]);
    await db.query('commit');
    console.log(command === 'suspend' ? `${rows[0].legal_name} is suspended: everyone is signed out, client links are dead and nothing is sent. Nothing was deleted.` : `${rows[0].legal_name} can sign in again.`);
  } else throw new Error('Usage: npm run firms  |  npm run firms -- suspend <firm id> [reason]  |  npm run firms -- resume <firm id>');
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  await db.end();
}
