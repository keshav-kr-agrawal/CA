import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { ZodError } from 'zod';
import { authRoutes, loadSession } from './auth.ts';
import { config } from './config.ts';
import { AppError } from './errors.ts';
import { platformRoutes } from './platform.ts';
import { limiter } from './http.ts';
import { adminRoutes } from './routes/admin.ts';
import { approvalRoutes } from './routes/approvals.ts';
import { billingRoutes } from './routes/billing.ts';
import { calendarRoutes } from './routes/calendar.ts';
import { clientRoutes } from './routes/clients.ts';
import { documentRoutes } from './routes/documents.ts';
import { importRoutes } from './routes/import.ts';
import { creditRoutes } from './routes/credit.ts';
import { intakeRoutes } from './routes/intake.ts';
import { messageRoutes } from './routes/messages.ts';
import { printRoutes } from './routes/print.ts';
import { registerRoutes } from './routes/registers.ts';
import { teamRoutes } from './routes/team.ts';
import { workRoutes } from './routes/work.ts';

/** Database refusals that mean "you asked for something not allowed" rather than "we have a bug". */
const PG_MESSAGES: Record<string, [number, string]> = {
  '23505': [409, 'This is already on file'],
  '23503': [422, 'This refers to something that does not exist or belongs to another client'],
  '23514': [422, 'Some of these values are not allowed together'],
  '42501': [404, 'Not found'], // row-level security: the row is not yours, so it is not there
};

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    trustProxy: (_address, hop) => hop < config.proxies,
    bodyLimit: 1024 * 1024,
    // URLs can carry link tokens and search terms, so request logging is off; errors are logged below without request data.
    logger: false,
    // A whole request has to arrive within five minutes, so nobody can hold connections open by sending a byte at a time.
    requestTimeout: 300_000,
    http: { headersTimeout: 20_000 },
  });
  const flood = limiter(6000, 60_000, 'Too many requests. Wait a minute.');
  await app.register(cookie);
  app.addHook('onRequest', async (req, reply) => {
    reply.header('x-content-type-options', 'nosniff').header('referrer-policy', 'no-referrer').header('x-frame-options', 'DENY').header('permissions-policy', 'geolocation=(), microphone=(), payment=()')
      .header('cross-origin-opener-policy', 'same-origin').header('cross-origin-resource-policy', 'same-origin');
    flood(req.ip);
    if (config.baseUrl.startsWith('https:')) reply.header('strict-transport-security', 'max-age=31536000');
    // A browser cannot send this header across sites without permission, which rules out cross-site requests.
    if (!['GET', 'HEAD'].includes(req.method) && req.headers['x-ca'] !== '1' && !req.url.startsWith('/api/inbound/')) throw new AppError(403, 'Missing request header');
    if (req.url.startsWith('/api/') || req.url.startsWith('/print/')) {
      reply.header('cache-control', 'no-store');
      if (req.url.startsWith('/api/')) reply.header('content-security-policy', "default-src 'none'; frame-ancestors 'none'");
      if (!req.url.startsWith('/api/platform/')) await loadSession(req);
    } else reply.header('content-security-policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-src 'self' blob:; object-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
  });

  // The access log: who, from where, which route and the result. The route pattern is logged, never the address itself,
  // because addresses carry search terms (client names, PANs) and upload links.
  if (config.production)
    app.addHook('onResponse', async (req, reply) => {
      if (req.routeOptions.url === '/api/health') return;
      console.log(JSON.stringify({ at: new Date().toISOString(), ip: req.ip, user: req.session?.user_id, firm: req.session?.firm_id, method: req.method, route: req.routeOptions.url ?? 'none', status: reply.statusCode, ms: Math.round(reply.elapsedTime) }));
    });
  app.setErrorHandler((e: any, _req, reply) => {
    if (e instanceof AppError) return reply.code(e.status).send({ error: e.message, detail: e.detail });
    if (e instanceof ZodError) {
      const i = e.issues[0]!;
      const custom = !/^(Invalid|Too |Expected|Unrecognized)/.test(i.message);
      return reply.code(422).send({ error: custom ? i.message : `Check "${i.path.join(' ').replaceAll('_', ' ') || 'the form'}": ${i.message.toLowerCase()}`, detail: e.issues.map((x) => ({ path: x.path, message: x.message })) });
    }
    if (typeof e.code === 'string') {
      if (e.code === 'CA409') return reply.code(409).send({ error: e.message });
      if (e.code === 'CA403') return reply.code(403).send({ error: 'Your role does not allow this' });
      const m = PG_MESSAGES[e.code];
      if (m) return reply.code(m[0]).send({ error: m[1] });
    }
    if (e.statusCode && e.statusCode < 500) return reply.code(e.statusCode).send({ error: e.statusCode === 413 ? 'That is too large' : 'Bad request' });
    console.error(JSON.stringify({ level: 'error', code: e.code, message: e.code ? undefined : e.message, stack: String(e.stack).split('\n').slice(1, 6).map((s) => s.trim()) })); // Postgres messages can quote row values
    return reply.code(500).send({ error: 'Something went wrong on our side. Nothing was saved.' });
  });

  authRoutes(app);
  platformRoutes(app);
  workRoutes(app);
  clientRoutes(app);
  intakeRoutes(app);
  calendarRoutes(app);
  documentRoutes(app);
  messageRoutes(app);
  billingRoutes(app);
  registerRoutes(app);
  teamRoutes(app);
  approvalRoutes(app);
  creditRoutes(app);
  app.register(importRoutes);
  adminRoutes(app);
  printRoutes(app);

  app.get('/.well-known/security.txt', async (_r, reply) => {
    if (!config.securityContact) throw new AppError(404, 'Not found');
    const c = config.securityContact;
    return reply.type('text/plain; charset=utf-8').send(`Contact: ${c.includes('@') && !c.includes(':') ? `mailto:${c}` : c}\nExpires: ${new Date(Date.now() + 180 * 86400_000).toISOString()}\nPreferred-Languages: en, hi\n`);
  });

  const dist = fileURLToPath(new URL('../web/dist', import.meta.url));
  if (existsSync(dist)) {
    // A link sent on WhatsApp shows its picture only if the picture's address is complete.
    const page = async (reply: FastifyReply) => reply.code(200).type('text/html; charset=utf-8').header('cache-control', 'no-cache').send((await readFile(`${dist}/index.html`, 'utf8')).replace('content="/share.png"', `content="${config.baseUrl}/share.png"`));
    await app.register(fastifyStatic, { root: dist, index: false, setHeaders: (r, p) => void r.header('cache-control', p.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache') });
    app.get('/', (_req, reply) => page(reply));
    app.setNotFoundHandler((req, reply) => (req.method === 'GET' && !req.url.startsWith('/api/') && !req.url.startsWith('/print/') ? page(reply) : reply.code(404).send({ error: 'Not found' })));
  } else app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: 'Not found' }));
  return app;
}
