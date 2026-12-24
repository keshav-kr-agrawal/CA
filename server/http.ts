import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { tx, type Tx } from './db.ts';
import { AppError } from './errors.ts';

export type Role = 'principal' | 'partner' | 'manager' | 'article' | 'admin';
export interface User {
  id: string;
  name: string;
  roles: Role[];
}
export interface Session {
  id: string;
  firm_id: string;
  user_id: string;
  mfa_ok: boolean;
  shared_device: boolean;
}
declare module 'fastify' {
  interface FastifyRequest {
    session?: Session;
  }
}

export interface Call<B, Q> {
  t: Tx;
  user: User;
  body: B;
  query: Q;
  params: Record<string, string>;
  req: FastifyRequest;
  reply: FastifyReply;
}
interface Options<B extends z.ZodType, Q extends z.ZodType> {
  /** Any one of these roles. Omit for any signed-in member of staff. Row-level security applies either way. */
  roles?: Role[];
  body?: B;
  query?: Q;
  /**
   * Keep only the keys the caller sent. Zod fills defaults even on partial objects, and a default written
   * over a stored value would silently erase it. Always on for PATCH.
   */
  partial?: boolean;
}

export const uuid = z.uuid();
export const dayString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d), 'Not a real date');
export const text = (max = 500) => z.string().trim().min(1).max(max);
/** Empty form fields arrive as ''. Treat them as absent. */
export const blank = <T extends z.ZodType>(s: T) => z.preprocess((v) => (v === '' ? null : v), s.nullish().transform((v) => v ?? null));

export const FIRM_VIEW: Role[] = ['principal', 'partner', 'manager'];
export const OFFICE: Role[] = ['principal', 'partner', 'manager', 'admin'];
export const MONEY: Role[] = ['principal', 'partner', 'admin'];
export const has = (u: User, ...roles: Role[]): boolean => u.roles.some((r) => roles.includes(r));

export function route<B extends z.ZodType = z.ZodUndefined, Q extends z.ZodType = z.ZodUndefined>(
  app: FastifyInstance,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  url: string,
  opts: Options<B, Q>,
  handler: (c: Call<z.output<B>, z.output<Q>>) => Promise<unknown>,
): void {
  app.route({
    method,
    url,
    handler: async (req, reply) => {
      const s = req.session;
      if (!s) throw new AppError(401, 'Sign in to continue');
      if (!s.mfa_ok) throw new AppError(401, 'Finish signing in with your authenticator code');
      for (const [k, v] of Object.entries(req.params as Record<string, string>))
        if (/id$/i.test(k) && !uuid.safeParse(v).success) throw new AppError(404, 'Not found');
      let body: any = opts.body ? opts.body.parse(req.body ?? {}) : undefined;
      if (body && (opts.partial ?? method === 'PATCH')) body = Object.fromEntries(Object.entries(body).filter(([k]) => k in (req.body as object)));
      const query = opts.query ? opts.query.parse(req.query ?? {}) : undefined;
      const result = await tx({ firmId: s.firm_id, userId: s.user_id, ip: req.ip, ua: req.headers['user-agent'] }, async (t) => {
        const user = (await t.one<User>(`select id, name, roles from users where id=$1 and status='active'`, [s.user_id]))!;
        if (opts.roles && !has(user, ...opts.roles)) throw new AppError(403, 'Your role does not allow this');
        return handler({ t, user, body: body as z.output<B>, query: query as z.output<Q>, params: req.params as Record<string, string>, req, reply });
      });
      // A handler that streams a file or page returns a function, so nothing leaves before the transaction has committed.
      if (typeof result === 'function') return result();
      return reply.send(result ?? { ok: true });
    },
  });
}

/** Small fixed-window limiter. Per process, which is enough to slow guessing down. */
export function limiter(max: number, windowMs: number) {
  const hits = new Map<string, { n: number; until: number }>();
  return (key: string) => {
    const now = Date.now();
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.until < now) hits.delete(k);
    const h = hits.get(key);
    if (!h || h.until < now) hits.set(key, { n: 1, until: now + windowMs });
    else if (++h.n > max) throw new AppError(429, 'Too many attempts. Wait a minute and try again.');
  };
}
