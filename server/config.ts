import { resolve } from 'node:path';

const env = process.env;
const production = env.NODE_ENV === 'production';

function need(name: string, dev: string): string {
  const v = env[name];
  if (v) return v;
  if (production) throw new Error(`${name} must be set in production`);
  return dev;
}

export const config = {
  production,
  port: Number(env.PORT ?? 8080),
  host: env.HOST ?? '127.0.0.1',
  /** Public address of the app; upload links and setup links are built from it. */
  baseUrl: need('BASE_URL', 'http://localhost:8080').replace(/\/$/, ''),
  /** Connects as ca_app: no ownership, no BYPASSRLS. */
  databaseUrl: need('DATABASE_URL', 'postgres://ca_app:ca_app@localhost/ca'),
  /** Used only by migrate.ts and create-firm.ts. */
  ownerDatabaseUrl: need('OWNER_DATABASE_URL', 'postgres://ca_owner:ca_owner@localhost/ca'),
  /** 32 bytes, hex. Wraps each firm's data key. Losing it loses every stored file. */
  masterKey: Buffer.from(need('MASTER_KEY', '00'.repeat(32)), 'hex'),
  dataDir: resolve(env.DATA_DIR ?? 'data'),
  smtpUrl: env.SMTP_URL ?? '',
  mailFrom: env.MAIL_FROM ?? '',
  /** Domain whose mail is piped to POST /api/inbound/email. */
  inboundDomain: env.INBOUND_DOMAIN ?? '',
  inboundSecret: env.INBOUND_SECRET ?? '',
  trustProxy: env.TRUST_PROXY === 'true',
  hostingRegion: env.HOSTING_REGION ?? 'not stated',
  maxFileBytes: 60 * 1024 * 1024,
};
if (config.masterKey.length !== 32) throw new Error('MASTER_KEY must be 64 hex characters');
