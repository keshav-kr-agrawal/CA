import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { isIP } from 'node:net';
import { z } from 'zod';
import { tx, type Tx } from './db.ts';
import { AppError, fail } from './errors.ts';

export type Role = 'principal' | 'partner' | 'manager' | 'article' | 'admin';
/** What an administrator can switch on or off for one person. Role defaults live in role_allows() in the database. */
export const PERMISSIONS = {
  see_all_clients: 'See every client in the firm',
  add_clients: 'Add clients: enquiries, proposals and import',
  edit_clients: 'Change client details, letters and portal authorisations',
  share_clients: 'Decide who handles and who sees a client, close a client, or put it on legal hold',
  assign_work: 'Create, assign and cancel work',
  approve_work: 'Review, approve and reopen work',
  message_clients: 'Write to clients and send upload links',
  fees: 'See and record fees, invoices and receipts',
  export: "Download everything held about a client",
  due_dates: 'Change due dates and types of work for the whole firm',
} as const;
export type Perm = keyof typeof PERMISSIONS;
export const PERMS = Object.keys(PERMISSIONS) as Perm[];
export interface User {
  id: string;
  name: string;
  roles: Role[];
  perms: Perm[];
}
export interface Session {
  id: string;
  firm_id: string;
  user_id: string;
  mfa_ok: boolean;
  shared_device: boolean;
  /** When this session last gave an authenticator code. */
  confirmed_at: Date | null;
  may_enrol: boolean;
  /** The person has an authenticator, so they can be asked for a code. */
  enrolled: boolean;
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
  /** The permission this needs. Administrators always have it. */
  can?: Perm;
  /** Anyone who runs work or clients, as opposed to only doing the tasks given to them. */
  office?: boolean;
  /** Something a thief with a stolen session would want: asks for an authenticator code unless one was given in the last ten minutes. */
  fresh?: boolean;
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

export const has = (u: User, ...roles: Role[]): boolean => u.roles.some((r) => roles.includes(r));
export const can = (u: User, p: Perm): boolean => u.perms.includes(p);
export const office = (u: User): boolean => has(u, 'principal', 'partner', 'manager', 'admin') || can(u, 'assign_work') || can(u, 'see_all_clients');
/**
 * Row-level security already hides other people's clients. Naming the caller's clients as well lets Postgres go straight
 * to their rows by index instead of testing every row in the firm. Never the only protection.
 */
export const onlyMine = (u: User, column: string): string => (can(u, 'see_all_clients') ? 'true' : `${column} = any(array(select app_visible_groups()))`);
/** Every person named has to be an active member of this firm. */
export async function activeStaff(t: Tx, ids: (string | null | undefined)[], need?: Perm): Promise<void> {
  const want = [...new Set(ids.filter((x): x is string => !!x))];
  if (!want.length) return;
  const have = await t.q(`select id, name, $2::text is null or user_can(id, $2) ok from users where id = any($1) and status='active'`, [want, need ?? null]);
  if (have.length !== want.length) throw new AppError(422, 'Choose an active member of staff');
  const no = have.find((p) => !p.ok);
  if (no) throw new AppError(422, `${no.name} does not have permission to review and approve work. An administrator can give it in Settings.`);
}

/** A stolen cookie or an unattended screen gets no further than this. */
export function needFresh(req: FastifyRequest): void {
  const s = req.session;
  if (s?.enrolled && !(s.confirmed_at && Date.now() - s.confirmed_at.getTime() < 10 * 60_000)) throw new AppError(403, 'Enter a code from your authenticator to continue', { confirm: true });
}
/** The address a request came from, without the prefix an IPv4 address gets on an IPv6 socket. */
export const address = (req: FastifyRequest): string | null => { const a = req.ip.replace(/^::ffff:(?=\d+\.)/i, ''); return isIP(a) ? a : null; };

const everyone = limiter(1500, 60_000, 'Too many requests. Wait a minute.');
export const loadUser = (t: Tx, id: string) => t.one<User>(`select id, name, roles, array(select p from unnest($2::text[]) p where user_can(users.id, p)) perms from users where id=$1 and status='active'`, [id, PERMS]);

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
      everyone(s.user_id);
      if (opts.fresh) needFresh(req);
      for (const [k, v] of Object.entries(req.params as Record<string, string>))
        if (/id$/i.test(k) && !uuid.safeParse(v).success) throw new AppError(404, 'Not found');
      let body: any = opts.body ? opts.body.parse(req.body ?? {}) : undefined;
      if (body && (opts.partial ?? method === 'PATCH')) body = Object.fromEntries(Object.entries(body).filter(([k]) => k in (req.body as object)));
      const query = opts.query ? opts.query.parse(req.query ?? {}) : undefined;
      const result = await tx({ firmId: s.firm_id, userId: s.user_id, ip: req.ip, ua: req.headers['user-agent'], seconds: 60 }, async (t) => {
        const user = (await loadUser(t, s.user_id)) ?? fail(401, 'Sign in to continue');
        if (opts.roles && !has(user, ...opts.roles)) throw new AppError(403, 'Your role does not allow this');
        if (opts.office && !office(user)) throw new AppError(403, 'Your role does not allow this');
        if (opts.can && !can(user, opts.can)) throw new AppError(403, `An administrator has not given you permission to do this (${PERMISSIONS[opts.can].toLowerCase()})`);
        return handler({ t, user, body: body as z.output<B>, query: query as z.output<Q>, params: req.params as Record<string, string>, req, reply });
      });
      // A handler that streams a file or page returns a function, so nothing leaves before the transaction has committed.
      if (typeof result === 'function') return result();
      return reply.send(result ?? { ok: true });
    },
  });
}

/**
 * Slows password guessing. Every try counts before the password is looked at, whether or not the account exists, so the answer gives
 * nothing away and tries sent together gain nothing. Eight in 15 minutes from one place and fifty from everywhere. A stranger with many
 * addresses can use up the fifty, so a browser the person has signed in with before does not count towards them and is not stopped by
 * them. Returns what to call when the password was right.
 */
export function guessing() {
  const here = limiter(8, 15 * 60_000, 'Too many attempts. Try again in 15 minutes.');
  const anywhere = limiter(50, 15 * 60_000, 'Too many attempts. Try again in 15 minutes.');
  return (email: string, ip: string, known = false) => {
    const who = email.trim().toLowerCase();
    here(`${ip} ${who}`);
    if (!known) anywhere(who);
    return () => { here.clear(`${ip} ${who}`); if (!known) anywhere.clear(who); };
  };
}

/** Small fixed-window limiter. Per process, which is enough to slow guessing down. */
export function limiter(max: number, windowMs: number, say = 'Too many attempts. Wait a minute and try again.') {
  const hits = new Map<string, { n: number; until: number }>();
  const hit = (key: string) => {
    const now = Date.now();
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.until < now) hits.delete(k);
    const h = hits.get(key);
    if (!h || h.until < now) hits.set(key, { n: 1, until: now + windowMs });
    else if (++h.n > max) throw new AppError(429, say);
  };
  return Object.assign(hit, { clear: (key: string) => void hits.delete(key) });
}
