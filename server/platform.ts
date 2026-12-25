import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import QRCode from 'qrcode';
import { z } from 'zod';
import { issueSetupLink } from './auth.ts';
import { checkStrength, password } from './passwords.ts';
import { PRODUCT } from './brand.ts';
import { config } from './config.ts';
import { fillFirm } from './create-firm.ts';
import { checkPassword, checkTotp, hashPassword, newToken, newTotpSecret, newWrappedFirmKey, open, operatorKey, seal, sha256 } from './crypto.ts';
import { preAuth, tx } from './db.ts';
import { randomUUID } from 'node:crypto';
import { STATE_NAMES } from './domain/identifiers.ts';
import { canEmail, sendAccountEmail } from './domain/messages.ts';
import { fail } from './errors.ts';
import { blank, guessing, limiter, text, uuid } from './http.ts';

/**
 * For whoever runs the platform: firms that ask to join, and which firms may use it. A separate sign-in with a cookie of
 * its own, so a firm's account can never reach this and an operator's account can never reach a firm. The database
 * functions check the operator's session themselves and return names and sizes of firms, never anything about a client.
 */
const COOKIE = 'ca_operator';
const PATH = '/api/platform';
const DEVICE = 'ca_operator_device';
const state = z.enum(STATE_NAMES as [string, ...string[]]);

export function platformRoutes(app: FastifyInstance): void {
  const limit = limiter(30, 60_000);
  const guesses = guessing();
  const asking = limiter(5, 3600_000);
  const askingAll = limiter(200, 3600_000);

  app.get('/api/public', async () => ({ signup: config.signup, reset: canEmail(), company: config.company, support: config.support, region: config.hostingRegion }));

  // ---- a firm asks to join. Nothing is created until an operator has looked at it.
  app.post('/api/register', async (req) => {
    if (!config.signup) fail(404, 'Not found');
    const b = z.object({ firm_name: text(200), state, frn: blank(z.string().trim().regex(/^\d{6}[A-Z]?$/i, 'A firm registration number looks like 123456W')), admin_name: text(120), admin_email: z.email('That email address does not look right').max(200), phone: blank(text(20)), note: blank(text(1000)) }).parse(req.body);
    asking(req.ip);
    askingAll('all');
    await preAuth('select request_firm($1,$2,$3,$4,$5,$6,$7,$8)', [b.firm_name, b.state, b.frn, b.admin_name, b.admin_email, b.phone, b.note, req.ip]);
    return { ok: true };
  });

  // ---- signing in as an operator
  const SESSION = config.baseUrl.startsWith('https:') ? `__Secure-${COOKIE}` : COOKIE;
  const key = (req: FastifyRequest) => sha256(req.cookies[SESSION] ?? '');
  const session = async (req: FastifyRequest) => (req.cookies[SESSION] ? (await preAuth('select * from op_session($1)', [key(req)]))[0] : undefined) ?? fail(401, 'Sign in first');
  const operator = async (req: FastifyRequest) => {
    const s = await session(req);
    return s.mfa_ok ? s : fail(401, 'Finish signing in with your authenticator code');
  };
  const cookie = (reply: FastifyReply, token: string) => reply.setCookie(SESSION, token, { path: PATH, httpOnly: true, sameSite: 'strict', secure: config.baseUrl.startsWith('https:') });

  app.post(`${PATH}/login`, async (req, reply) => {
    limit(req.ip);
    const b = z.object({ email: z.string().max(200), password: z.string().max(200) }).parse(req.body);
    const mark = req.cookies[DEVICE];
    const right = guesses(b.email, req.ip, !!mark && (await preAuth('select op_known($1,$2) ok', [b.email.trim(), sha256(mark)]))[0].ok);
    const [o] = await preAuth('select * from op_by_email($1)', [b.email.trim()]);
    const good = await checkPassword(b.password, o?.password_hash);
    if (!o || !good) {
      if (o) await preAuth('select op_failed($1,$2,$3)', [o.id, 'password', req.ip]);
      return fail(401, 'Email or password is wrong');
    }
    right();
    const token = newToken();
    await preAuth('select op_start($1,$2,$3)', [o.id, sha256(token), req.ip]);
    cookie(reply, token);
    return { next: o.mfa_enrolled ? 'code' : 'enrol' };
  });
  app.post(`${PATH}/mfa/enrol`, async (req) => {
    const s = await session(req);
    if (s.mfa_enrolled) fail(409, 'An authenticator is already set up');
    const secret = newTotpSecret();
    await preAuth('select op_enrol($1,$2)', [key(req), seal(operatorKey, Buffer.from(secret), s.operator_id)]);
    const uri = `otpauth://totp/${encodeURIComponent(`Platform:${s.email}`)}?secret=${secret}&issuer=Platform`;
    return { secret, qr: await QRCode.toDataURL(uri, { margin: 1, width: 220 }) };
  });
  app.post(`${PATH}/mfa/verify`, async (req, reply) => {
    limit(req.ip);
    const s = await session(req);
    const { code } = z.object({ code: z.string().regex(/^\d{6}$/, 'Enter the 6 digits') }).parse(req.body);
    if (!s.totp_secret_enc) fail(409, 'Set up an authenticator first');
    if (!(await preAuth('select op_try($1) ok', [s.operator_id]))[0].ok) fail(401, 'Too many wrong attempts. Try again in 15 minutes.');
    const step = checkTotp(open(operatorKey, s.totp_secret_enc, s.operator_id).toString(), code, s.totp_last_step);
    if (!step || !(await preAuth('select op_passed($1,$2,$3) ok', [key(req), step, req.ip]))[0].ok) {
      await preAuth('select op_failed($1,$2,$3)', [s.operator_id, 'code', req.ip]);
      fail(401, 'That code is not right. Codes change every 30 seconds.');
    }
    // This browser is known from now on, so a stranger guessing the password from elsewhere cannot shut it out.
    const mark = newToken();
    await preAuth('select op_remember($1,$2)', [key(req), sha256(mark)]);
    reply.setCookie(DEVICE, mark, { path: PATH, httpOnly: true, sameSite: 'strict', secure: config.baseUrl.startsWith('https:'), maxAge: 390 * 24 * 3600 });
    return { ok: true };
  });
  app.post(`${PATH}/logout`, async (req, reply) => {
    await preAuth('select op_logout($1)', [key(req)]);
    reply.clearCookie(SESSION, { path: PATH, secure: SESSION !== COOKIE });
    return { ok: true };
  });
  app.post(`${PATH}/setup`, async (req) => {
    limit(req.ip);
    const b = z.object({ token: z.string().max(100), password }).parse(req.body);
    checkStrength(b.password);
    if (!(await preAuth('select op_setup($1,$2) ok', [sha256(b.token), await hashPassword(b.password)]))[0].ok) fail(410, 'This link has expired or was already used');
    return { ok: true };
  });

  // ---- the console
  app.get(`${PATH}/me`, async (req) => {
    const s = await operator(req);
    return { name: s.name, email: s.email, mail: canEmail(), signup: config.signup };
  });
  app.get(`${PATH}/requests`, async (req) => {
    const { status } = z.object({ status: z.enum(['waiting', 'approved', 'refused']).default('waiting') }).parse(req.query);
    await operator(req);
    return (await preAuth('select op_requests($1,$2) r', [key(req), status])).map((x) => x.r);
  });
  app.get(`${PATH}/firms`, async (req) => {
    const q = z.object({ q: z.string().trim().max(100).optional(), offset: z.coerce.number().int().min(0).default(0) }).parse(req.query);
    await operator(req);
    return (await preAuth('select op_firms($1,$2,$3) r', [key(req), q.q?.replace(/[%_\\]/g, '\\$&') || null, q.offset])).map((x) => x.r);
  });
  app.get(`${PATH}/log`, async (req) => {
    await operator(req);
    return (await preAuth('select op_log_list($1) r', [key(req)])).map((x) => x.r);
  });

  /** The link lets its holder choose the administrator's password, so it goes to that person's mailbox when the server can send mail. */
  const deliver = async (to: string, name: string, firm: string, link: string): Promise<{ sent: boolean; setup_link?: string }> => {
    if (!canEmail()) return { sent: false, setup_link: link };
    try {
      await sendAccountEmail(to, `Your account for ${firm} is ready`, `Dear ${name},\n\n${firm} is now set up on ${PRODUCT}. Choose your password here within 72 hours:\n${link}\n\nYou will also need an authenticator app on your phone, such as Google Authenticator or Microsoft Authenticator.`);
      return { sent: true };
    } catch {
      return { sent: false, setup_link: link };
    }
  };
  app.post(`${PATH}/firms`, async (req) => {
    const b = z.object({ request_id: uuid.nullish(), name: text(200), state, admin_name: text(120), admin_email: z.email().max(200) }).parse(req.body);
    await operator(req);
    const firmId = randomUUID();
    const setupLink = await tx({ firmId, system: true, actor: 'operator', ip: req.ip }, async (t) => {
      await t.q('select op_create_firm($1,$2,$3,$4,$5,$6,$7)', [key(req), firmId, b.name, b.state, newWrappedFirmKey(firmId), b.request_id ?? null, req.ip]);
      return (await fillFirm(t, { name: b.name, state: b.state, adminName: b.admin_name, adminEmail: b.admin_email })).setupLink;
    }).catch((e) => (e.constraint === 'users_email_uq' ? fail(409, 'Someone on the platform already uses this email address. Ask the firm for another one.') : Promise.reject(e)));
    return { id: firmId, ...(await deliver(b.admin_email, b.admin_name, b.name, setupLink)) };
  });
  app.post(`${PATH}/requests/:id/refuse`, async (req) => {
    const id = uuid.parse((req.params as any).id);
    const { reason } = z.object({ reason: text(500) }).parse(req.body);
    await operator(req);
    if (!(await preAuth('select op_refuse($1,$2,$3,$4) ok', [key(req), id, reason, req.ip]))[0].ok) fail(409, 'This request has already been dealt with');
    return { ok: true };
  });
  app.post(`${PATH}/firms/:id/status`, async (req) => {
    const id = uuid.parse((req.params as any).id);
    const b = z.object({ status: z.enum(['active', 'suspended']), reason: text(500) }).parse(req.body);
    await operator(req);
    if (!(await preAuth('select op_set_status($1,$2,$3,$4,$5) ok', [key(req), id, b.status, b.reason, req.ip]))[0].ok) fail(409, `This firm is already ${b.status}`);
    return { ok: true };
  });
  app.post(`${PATH}/firms/:id/link`, async (req) => {
    const id = uuid.parse((req.params as any).id);
    await operator(req);
    const admin = (await preAuth('select op_first_admin($1,$2,$3) id', [key(req), id, req.ip]))[0].id ?? fail(409, 'Someone at this firm already has a password. They can reset it themselves, or another admin of the firm can.');
    const r = await tx({ firmId: id, system: true, actor: 'operator', ip: req.ip }, async (t) => ({ ...(await t.one('select u.name, u.email, f.legal_name firm from users u, firms f where u.id=$1', [admin]))!, link: await issueSetupLink(t, admin) }));
    return deliver(r.email, r.name, r.firm, r.link);
  });
}
