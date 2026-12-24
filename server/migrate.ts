import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';
import { config } from './config.ts';

export async function migrate(url = config.ownerDatabaseUrl): Promise<string[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  const done: string[] = [];
  try {
    await c.query('select pg_advisory_lock(7201)');
    await c.query('create table if not exists schema_migrations (name text primary key, at timestamptz not null default now())');
    const dir = new URL('../db/', import.meta.url);
    for (const f of (await readdir(dir)).filter((n) => n.endsWith('.sql')).sort()) {
      if ((await c.query('select 1 from schema_migrations where name=$1', [f])).rowCount) continue;
      await c.query('begin');
      try {
        await c.query(await readFile(new URL(f, dir), 'utf8'));
        await c.query('insert into schema_migrations(name) values ($1)', [f]);
        await c.query('commit');
      } catch (e) {
        await c.query('rollback');
        throw e;
      }
      done.push(f);
    }
  } finally {
    await c.end();
  }
  return done;
}

if (import.meta.main) console.log((await migrate()).map((f) => `applied ${f}`).join('\n') || 'up to date');
