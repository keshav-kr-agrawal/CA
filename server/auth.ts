import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';
import QRCode from 'qrcode';
import { z } from 'zod';
import { config } from './config.ts';
import { checkPassword, checkTotp, hashPassword, newToken, newTotpSecret, open, seal, sha256 } from './crypto.ts';
import { preAuth, tx, type Tx } from './db.ts';
import { canEmail, sendAccountEmail } from './domain/messages.ts';
import { AppError, fail } from './errors.ts';
import { guessing, limiter, route, uuid, type Session } from './http.ts';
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

export async function issueSetupLink(t: Tx, userId: string, hours = 72): Promise<string> {
  const token = newToken();
  await t.q('delete from user_tokens where user_id=$1', [userId]);
  await t.insert('user_tokens', { token_hash: sha256(token), user_id: userId, expires_at: new Date(Date.now() + hours * HOUR) });
  return `${config.baseUrl}/setup#${token}`;
}

export function authRoutes(app: FastifyInstance): void {
  // A whole office signs in from one address at 9am, so this only stops floods; guessing one account is stopped by the lock below.
  const limit = limiter(300, 60_000);
  const ctx = (req: FastifyRequest, firmId: string, userId: string) => ({ firmId, userId, ip: req.ip, ua: req.headers['user-agent'] });
  const failed = (req: FastifyRequest, firmId: string, userId: string, what: string) => tx(ctx(req, firmId, userId), (t) => t.event('login_failed', 'users', userId, null, { what }));
  const guesses = guessing();

  app.post('/api/login', async (req, reply) => {
    limit(req.ip);
    const b = z.object({ email: z.string().max(200), password: z.string().max(200), shared: z.boolean().default(false) }).parse(req.body);
    const right = guesses(b.email, req.ip);
    const [u] = await preAuth('select * from auth_user_by_email($1)', [b.email.trim()]);
    const good = await checkPassword(b.password, u?.password_hash);
    if (!u || !good) {
      if (u) await failed(req, u.firm_id, u.id, 'password');
      return fail(401, 'Email or password is wrong');
    }
    right();
    const token = newToken();
    const mfaOk = !u.mfa_required && !u.mfa_enrolled;
    await tx(ctx(req, u.firm_id, u.id), async (t) => {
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
    // The try is counted and saved before the code is looked at, so sending many at once gets no more than sending them one by one:
    // eight tries, then four in each quarter of an hour until one is right.
    const counted = await tx(ctx(req, s.firm_id, s.user_id), (t) => t.run(`update users set failed_attempts = failed_attempts + 1,
        locked_until = case when failed_attempts >= 7 and failed_attempts % 4 = 3 then now() + interval '15 minutes' end where id=$1 and (locked_until is null or locked_until < now())`, [s.user_id]));
    if (!counted) fail(401, 'Too many wrong attempts. Try again in 15 minutes.');
    const ok = await tx(ctx(req, s.firm_id, s.user_id), async (t) => {
      const u = (await t.one('select totp_secret_enc, totp_last_step from users where id=$1 for update', [s.user_id]))!;
      if (!u.totp_secret_enc) fail(409, 'Set up an authenticator first');
      const step = checkTotp(open(await firmKey(t), u.totp_secret_enc, `totp:${s.user_id}`).toString(), code, u.totp_last_step);
      if (!step) return false;
      await t.q('update users set totp_last_step=$2, mfa_enrolled=true where id=$1', [s.user_id, step]);
      await t.q('update sessions set mfa_ok=true where id=$1', [s.id]);
      await signedIn(t, s.user_id);
      return true;
    });
    if (!ok) {
      await failed(req, s.firm_id, s.user_id, 'code');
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

  // Someone who forgot their password. The answer is the same whether or not the address is known, and comes back before
  // the mail goes out, so neither the words nor the time taken say who has an account. The authenticator is still needed.
  const forgot = limiter(10, 15 * 60_000);
  app.post('/api/forgot', async (req) => {
    if (!canEmail()) fail(404, 'Not found');
    forgot(req.ip);
    const { email } = z.object({ email: z.string().trim().max(200) }).parse(req.body);
    void (async () => {
      const [u] = await preAuth('select * from auth_user_by_email($1)', [email]);
      if (!u) return;
      const to = await tx({ ...ctx(req, u.firm_id, u.id), system: true, actor: 'password reset' }, async (t) => {
        // One mail in ten minutes, so nobody can fill a mailbox or keep cancelling a link that is on its way.
        if (await t.one(`select 1 from user_tokens where user_id=$1 and used_at is null and expires_at between now() + interval '50 minutes' and now() + interval '60 minutes'`, [u.id])) return null;
        await t.event('password_reset_asked', 'users', u.id, null);
        return { ...(await t.one('select name, email from users where id=$1', [u.id]))!, link: await issueSetupLink(t, u.id, 1) };
      });
      if (to) await sendAccountEmail(to.email, 'Choose a new password', `Dear ${to.name},\n\nSomeone asked to reset your password. If it was you, choose a new one here within an hour:\n${to.link}\n\nIf it was not you, do nothing. Your password has not changed.`);
    })().catch((e) => console.error(JSON.stringify({ level: 'error', job: 'password reset', code: e.code })));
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
    // Repeating work the firm made for itself and gives to clients by name.
    const own = await t.q(`select code, name from due_rules r where (definition->>'chosen')::boolean and active and version = (select max(version) from due_rules x where x.code = r.code) order by name`);
    return { user, firm, people, own, today: await t.today(), session: req.session!.id, mail: { email: !!config.smtpUrl, inbound: config.inboundDomain } };
  });

  route(app, 'GET', '/api/sessions', {}, ({ t, user }) =>
    t.q(`select id, ip, user_agent, shared_device, created_at, last_seen_at from sessions
          where user_id=$1 and revoked_at is null and expires_at > now() order by last_seen_at desc`, [user.id]));
  route(app, 'POST', '/api/sessions/:id/revoke', {}, async ({ t, user, params }) => {
    await t.q('update sessions set revoked_at=now() where id=$1 and user_id=$2', [uuid.parse(params.id), user.id]);
  });
}
