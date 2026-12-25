import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';
import QRCode from 'qrcode';
import { z } from 'zod';
import { config } from './config.ts';
import { checkPassword, checkTotp, hashPassword, newToken, newTotpSecret, open, seal, sha256 } from './crypto.ts';
import { preAuth, tx, type Tx } from './db.ts';
import { AppError, fail } from './errors.ts';
import { limiter, route, uuid, type Session } from './http.ts';
import { firmKey } from './storage.ts';

const COOKIE = 'ca_session';
const HOUR = 3600_000;
// Someone's own phone stays signed in between uses; a shared office machine does not.
const IDLE = { own: 72 * HOUR, shared: 0.5 * HOUR };
const LIFETIME = { own: 14 * 24 * HOUR, shared: 10 * HOUR };
export const password = z.string().min(12, 'Use at least 12 characters').max(200);

export async function loadSession(req: FastifyRequest): Promise<void> {
  const token = req.cookies[COOKIE];
  if (!token) return;
  const [s] = await preAuth<Session & { last_seen_at: Date }>('select * from auth_session($1)', [sha256(token)]);
  if (!s) return;
  const idle = Date.now() - s.last_seen_at.getTime();
  if (idle > (s.shared_device ? IDLE.shared : IDLE.own)) return;
  if (idle > 60_000) await tx({ firmId: s.firm_id }, (t) => t.q('update sessions set last_seen_at=now() where id=$1', [s.id]));
  req.session = s;
}

function setCookie(reply: FastifyReply, token: string, shared: boolean): void {
  reply.setCookie(COOKIE, token, {
    path: '/', httpOnly: true, sameSite: 'lax', secure: config.baseUrl.startsWith('https:'),
    ...(shared ? {} : { maxAge: LIFETIME.own / 1000 }),
  });
}

export async function issueSetupLink(t: Tx, userId: string): Promise<string> {
  const token = newToken();
  await t.q('delete from user_tokens where user_id=$1', [userId]);
  await t.insert('user_tokens', { token_hash: sha256(token), user_id: userId, expires_at: new Date(Date.now() + 72 * HOUR) });
  return `${config.baseUrl}/setup#${token}`;
}

export function authRoutes(app: FastifyInstance): void {
  // A whole office signs in from one address at 9am, so this only stops floods; guessing one account is stopped by the lock below.
  const limit = limiter(300, 60_000);
  const ctx = (req: FastifyRequest, firmId: string, userId: string) => ({ firmId, userId, ip: req.ip, ua: req.headers['user-agent'] });
  const failAttempt = (req: FastifyRequest, firmId: string, userId: string, what: string) =>
    tx(ctx(req, firmId, userId), async (t) => {
      await t.q(`update users set failed_attempts = failed_attempts + 1,
                   locked_until = case when failed_attempts + 1 >= 8 then now() + interval '15 minutes' else locked_until end where id=$1`, [userId]);
      await t.event('login_failed', 'users', userId, null, { what });
    });

  app.post('/api/login', async (req, reply) => {
    limit(req.ip);
    const b = z.object({ email: z.string().max(200), password: z.string().max(200), shared: z.boolean().default(false) }).parse(req.body);
    const [u] = await preAuth('select * from auth_user_by_email($1)', [b.email.trim()]);
    const locked = u?.locked_until && u.locked_until > new Date();
    const good = await checkPassword(b.password, u?.password_hash);
    if (!u || locked || !good) {
      if (u && !locked) await failAttempt(req, u.firm_id, u.id, 'password');
      return fail(401, locked ? 'Too many wrong attempts. Try again in 15 minutes.' : 'Email or password is wrong');
    }
    const token = newToken();
    const mfaOk = !u.mfa_required && !u.mfa_enrolled;
    await tx(ctx(req, u.firm_id, u.id), async (t) => {
      if (u.locked_until) await t.q('update users set failed_attempts=0, locked_until=null where id=$1', [u.id]);
      await t.insert('sessions', {
        id: randomUUID(), user_id: u.id, token_hash: sha256(token), mfa_ok: mfaOk, shared_device: b.shared, ip: req.ip,
        user_agent: (req.headers['user-agent'] ?? '').slice(0, 300), expires_at: new Date(Date.now() + (b.shared ? LIFETIME.shared : LIFETIME.own)),
      });
      if (mfaOk) await signedIn(t, u.id);
    });
    setCookie(reply, token, b.shared);
    return { next: mfaOk ? 'done' : u.mfa_enrolled ? 'code' : 'enrol' };
  });

  const signedIn = async (t: Tx, userId: string) => {
    await t.q('update users set last_login_at=now(), failed_attempts=0, locked_until=null where id=$1', [userId]);
    await t.event('login', 'users', userId, null);
  };

  app.post('/api/mfa/enrol', async (req) => {
    const s = req.session ?? fail(401, 'Sign in first');
    return tx(ctx(req, s.firm_id, s.user_id), async (t) => {
      const u = (await t.one('select email, mfa_enrolled, (select legal_name from firms) firm from users where id=$1', [s.user_id]))!;
      if (u.mfa_enrolled) fail(409, 'An authenticator is already set up. Ask your administrator to reset it.');
      const secret = newTotpSecret();
      await t.q('update users set totp_secret_enc=$2, totp_last_step=0 where id=$1', [s.user_id, seal(await firmKey(t), Buffer.from(secret), `totp:${s.user_id}`)]);
      const uri = `otpauth://totp/${encodeURIComponent(`${u.firm}:${u.email}`)}?secret=${secret}&issuer=${encodeURIComponent(u.firm)}`;
      return { secret, qr: await QRCode.toDataURL(uri, { margin: 1, width: 220 }) };
    });
  });

  app.post('/api/mfa/verify', async (req) => {
    limit(req.ip);
    const s = req.session ?? fail(401, 'Sign in first');
    const { code } = z.object({ code: z.string().regex(/^\d{6}$/, 'Enter the 6 digits') }).parse(req.body);
    const ok = await tx(ctx(req, s.firm_id, s.user_id), async (t) => {
      const u = (await t.one('select totp_secret_enc, totp_last_step, locked_until from users where id=$1 for update', [s.user_id]))!;
      if (u.locked_until && u.locked_until > new Date()) fail(401, 'Too many wrong attempts. Try again in 15 minutes.');
      if (!u.totp_secret_enc) fail(409, 'Set up an authenticator first');
      const step = checkTotp(open(await firmKey(t), u.totp_secret_enc, `totp:${s.user_id}`).toString(), code, u.totp_last_step);
      if (!step) return false;
      await t.q('update users set totp_last_step=$2, mfa_enrolled=true where id=$1', [s.user_id, step]);
      await t.q('update sessions set mfa_ok=true where id=$1', [s.id]);
      await signedIn(t, s.user_id);
      return true;
    });
    if (!ok) {
      await failAttempt(req, s.firm_id, s.user_id, 'code');
      fail(401, 'That code is not right. Codes change every 30 seconds.');
    }
    return { ok: true };
  });

  app.post('/api/logout', async (req, reply) => {
    const s = req.session;
    if (s) await tx(ctx(req, s.firm_id, s.user_id), (t) => t.q('update sessions set revoked_at=now() where id=$1', [s.id]));
    reply.clearCookie(COOKIE, { path: '/' });
    return { ok: true };
  });

  // A new or reset account sets its own password through a single-use link.
  app.post('/api/setup', async (req) => {
    limit(req.ip);
    const b = z.object({ token: z.string().max(100), password }).parse(req.body);
    const [r] = await preAuth('select * from auth_token($1)', [sha256(b.token)]);
    if (!r) throw new AppError(410, 'This link has expired or was already used. Ask your administrator for a new one.');
    const hash = await hashPassword(b.password);
    await tx(ctx(req, r.firm_id, r.user_id), async (t) => {
      if (!(await t.run('update user_tokens set used_at=now() where token_hash=$1 and used_at is null', [sha256(b.token)]))) fail(410, 'This link was already used');
      await t.q('update users set password_hash=$2, failed_attempts=0, locked_until=null where id=$1', [r.user_id, hash]);
      await t.q('update sessions set revoked_at=now() where user_id=$1 and revoked_at is null', [r.user_id]);
      await t.event('password_set', 'users', r.user_id, null);
    });
    return { ok: true };
  });

  route(app, 'GET', '/api/me', {}, async ({ t, user, req }) => {
    const firm = await t.one('select legal_name, state, lead_days, settings, restrict_partners, front_desk_sees_all from firms');
    const people = await t.q(`select id, name, roles, designation, status, user_can(id, 'approve_work') approver from users order by status, name`);
    return { user, firm, people, today: await t.today(), session: req.session!.id, mail: { email: !!config.smtpUrl, inbound: config.inboundDomain } };
  });

  route(app, 'GET', '/api/sessions', {}, ({ t, user }) =>
    t.q(`select id, ip, user_agent, shared_device, created_at, last_seen_at from sessions
          where user_id=$1 and revoked_at is null and expires_at > now() order by last_seen_at desc`, [user.id]));
  route(app, 'POST', '/api/sessions/:id/revoke', {}, async ({ t, user, params }) => {
    await t.q('update sessions set revoked_at=now() where id=$1 and user_id=$2', [uuid.parse(params.id), user.id]);
  });
}
