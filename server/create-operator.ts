import pg from 'pg';
import { config } from './config.ts';
import { newToken, sha256 } from './crypto.ts';

/** Gives someone the platform console, or a new link to someone who has lost their password or phone. Only from the server itself. */
const [name, email, reset] = process.argv.slice(2);
if (!name || !email || !/^\S+@\S+$/.test(email)) {
  console.error('Usage: npm run create-operator -- "<name>" <email> [new-phone]');
  process.exit(1);
}
const token = newToken();
const db = new pg.Client({ connectionString: config.ownerDatabaseUrl });
await db.connect();
try {
  await db.query(`insert into operators (name, email, setup_hash, setup_expires_at) values ($1,$2,$3, now() + interval '72 hours')
    on conflict (lower(email)) do update set name=excluded.name, setup_hash=excluded.setup_hash, setup_expires_at=excluded.setup_expires_at`, [name, email, sha256(token)]);
  if (reset === 'new-phone') await db.query('update operators set mfa_enrolled=false, totp_secret_enc=null where lower(email)=lower($1)', [email]);
  console.log(`Choose a password here within 72 hours:\n${config.baseUrl}/platform/setup#${token}`);
} finally {
  await db.end();
}
