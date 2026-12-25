import pg from 'pg';
import { config } from './config.ts';

pg.types.setTypeParser(1082, (v) => v); // date stays 'YYYY-MM-DD'; a JS Date would shift it by the timezone
pg.types.setTypeParser(20, Number); // bigint: counts and paise are far below 2^53

// JIT compiles each query anew, which costs far more than these short queries take to run.
export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 20, options: '-c jit=off' });

export interface Ctx {
  firmId: string;
  userId?: string;
  /** Bypasses per-client visibility inside one firm. For jobs, client links and intake conversion only. */
  system?: boolean;
  actor?: string;
  ip?: string;
  ua?: string;
  /** Test hook: pretend today is this date. */
  today?: string;
}

export class Tx {
  readonly ctx: Ctx;
  private client: pg.PoolClient;
  constructor(ctx: Ctx, client: pg.PoolClient) {
    this.ctx = ctx;
    this.client = client;
  }
  async q<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await this.client.query(sql, params)).rows as T[];
  }
  async one<T = any>(sql: string, params: unknown[] = []): Promise<T | undefined> {
    return (await this.q<T>(sql, params))[0];
  }
  async run(sql: string, params: unknown[] = []): Promise<number> {
    return (await this.client.query(sql, params)).rowCount ?? 0;
  }
  /** Insert a plain object. firm_id is filled in; callers generate ids so no RETURNING (and no re-read) is needed. */
  async insert(table: string, row: Record<string, unknown>): Promise<void> {
    const full: Record<string, unknown> = { firm_id: this.ctx.firmId, ...row };
    const cols = Object.keys(full).filter((k) => full[k] !== undefined);
    await this.q(
      `insert into ${table} (${cols.map((c) => `"${c}"`).join(',')}) values (${cols.map((_, i) => `$${i + 1}`).join(',')})`,
      cols.map((c) => jsonable(full[c])),
    );
  }
  async insertMany(table: string, rows: Record<string, unknown>[]): Promise<void> {
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500).map((r) => ({ firm_id: this.ctx.firmId, ...r }));
      const cols = Object.keys(chunk[0]!).map((c) => `"${c}"`).join(',');
      await this.q(`insert into ${table} (${cols}) select ${cols} from jsonb_populate_recordset(null::${table}, $1::jsonb)`, [JSON.stringify(chunk)]);
    }
  }
  async update(table: string, id: string, patch: Record<string, unknown>): Promise<number> {
    const cols = Object.keys(patch).filter((k) => patch[k] !== undefined);
    if (!cols.length) return 0;
    return this.run(`update ${table} set ${cols.map((c, i) => `"${c}"=$${i + 2}`).join(',')} where id=$1`, [id, ...cols.map((c) => jsonable(patch[c]))]);
  }
  async event(action: string, type: string, id: string | null, groupId: string | null, detail?: unknown): Promise<void> {
    await this.q('select audit_event($1,$2,$3,$4,$5)', [action, type, id, groupId, detail === undefined ? null : JSON.stringify(detail)]);
  }
  async set(key: string, value: string): Promise<void> {
    await this.q('select set_config($1,$2,true)', [key, value]);
  }
  /** Run part of this transaction with firm-wide visibility, then drop back. */
  async asSystem<T>(fn: () => Promise<T>): Promise<T> {
    if (this.ctx.system) return fn();
    await this.set('app.system', 'on');
    const r = await fn(); // on error the transaction is rolled back, which also resets the setting
    await this.set('app.system', '');
    return r;
  }
  /** Inside firm-wide work, look at something with only what the person behind it may see. */
  async asPerson<T>(fn: () => Promise<T>): Promise<T> {
    if (!this.ctx.userId) return fn();
    const was = (await this.one<{ v: string | null }>(`select current_setting('app.system', true) v`))!.v ?? '';
    await this.set('app.system', '');
    const r = await fn();
    await this.set('app.system', was);
    return r;
  }
  async today(): Promise<string> {
    return (await this.one<{ d: string }>('select app_today() d'))!.d;
  }
}

// pg turns JS arrays into Postgres arrays, which is right for text[]/uuid[]; mark jsonb arrays with json().
class Json {
  readonly value: unknown;
  constructor(value: unknown) {
    this.value = value;
  }
}
export const json = (v: unknown): unknown => new Json(v);
function jsonable(v: unknown): unknown {
  if (v instanceof Json) return JSON.stringify(v.value);
  if (v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) && !Buffer.isBuffer(v)) return JSON.stringify(v);
  return v;
}

export async function tx<T>(ctx: Ctx, fn: (t: Tx) => Promise<T>, from: pg.Pool = pool): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const client = await from.connect();
    let broken: Error | undefined;
    try {
      await client.query('begin');
      await client.query(
        `select set_config('app.firm_id',$1,true), set_config('app.user_id',$2,true), set_config('app.system',$3,true),
                set_config('app.actor',$4,true), set_config('app.ip',$5,true), set_config('app.ua',$6,true), set_config('app.today',$7,true),
                set_config('app.bulk','',true)`,
        [ctx.firmId, ctx.userId ?? '', ctx.system ? 'on' : '', ctx.actor ?? '', ctx.ip ?? '', (ctx.ua ?? '').slice(0, 300), ctx.today ?? process.env.APP_TODAY ?? ''],
      );
      const result = await fn(new Tx(ctx, client));
      await client.query('commit');
      return result;
    } catch (e: any) {
      await client.query('rollback').catch((r) => (broken = r));
      if ((e.code === '40P01' || e.code === '40001') && attempt < 4) continue; // deadlock or serialization: safe to replay
      throw e;
    } finally {
      client.release(broken);
    }
  }
}

/** For the few SECURITY DEFINER lookups that run before a firm is known. */
export async function preAuth<T = any>(sql: string, params: unknown[]): Promise<T[]> {
  return (await pool.query(sql, params)).rows as T[];
}
