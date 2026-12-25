import express from 'express';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { z } from 'zod';
import { cities, profileFor, profileSchema, migrateCatalogueState } from './catalogue.js';
import { createCommerce } from './commerce.js';
import { createMcpHandler } from './mcp.js';
import { runGenie } from './agent.js';
import { DomainError, openStore } from './store.js';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const email = z.string().trim().toLowerCase().email().max(254);
const password = z.string().min(10).max(128);
const credentials = z.object({ email, password });
const chatInput = z.object({
  message: z.string().trim().min(1).max(1200).optional(),
  action: z.discriminatedUnion('type', [
    z.object({ type: z.literal('preview') }),
    z.object({ type: z.literal('select'), dishId: z.string().max(100) }),
    z.object({ type: z.literal('remove'), dishId: z.string().max(100) }),
    z.object({ type: z.literal('quantity'), dishId: z.string().max(100), quantity: z.number().int().min(0).max(30) }),
  ]).optional(),
}).refine(body => Boolean(body.message) !== Boolean(body.action), 'Provide a message or a cart action.');

function rateLimit(maxRequests, intervalMs) {
  const counts = new Map();
  let sweepAt = 0;
  return (req, res, next) => {
    const now = Date.now();
    if (sweepAt <= now) {
      for (const [key, entry] of counts) if (entry.until <= now) counts.delete(key);
      sweepAt = now + intervalMs;
    }
    const key = req.userId ?? req.ip;
    const entry = counts.get(key);
    if (!entry || entry.until <= now) counts.set(key, { count: 1, until: now + intervalMs });
    else if (++entry.count > maxRequests) {
      res.set('Retry-After', String(Math.ceil((entry.until - now) / 1000)));
      return next(new DomainError('rate_limited', 'Too many requests. Please try again shortly.', 429));
    }
    next();
  };
}

const cookieName = 'twiggy_session';
function credential(req, bearerOnly) {
  const authorization = req.get('Authorization');
  if (authorization || bearerOnly) return authorization?.match(/^Bearer ([\w-]+)$/i)?.[1];
  return (req.get('Cookie') ?? '').split(';').map(entry => entry.trim())
    .find(entry => entry.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
}
function setSession(req, res, token) {
  res.cookie(cookieName, token, {
    httpOnly: true, secure: req.secure || process.env.NODE_ENV === 'production',
    sameSite: 'strict', path: '/', maxAge: 30 * 86400000,
  });
}
function beginEvents(res) {
  res.status(200).set({
    'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform',
    'X-Accel-Buffering': 'no',
  }).flushHeaders();
  return (name, data) => { if (!res.destroyed) res.write('event: ' + name + '\ndata: ' + JSON.stringify(data) + '\n\n'); };
}
function ownOrigin(req, origin) {
  return origin === req.protocol + '://' + req.get('host') || origin === process.env.PUBLIC_ORIGIN;
}

export async function createApp(options = {}) {
  const store = await openStore({ databaseUrl: process.env.DATABASE_URL, sqlitePath: process.env.SQLITE_PATH, ...options, migrateState: migrateCatalogueState });
  const commerce = createCommerce(store, options);
  const app = express();
  app.disable('x-powered-by');
  if (process.env.VERCEL || process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);

  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'Permissions-Policy': 'camera=(), microphone=(self), geolocation=()',
    });
    if (req.path.startsWith('/api/') || req.path === '/mcp') res.set('Cache-Control', 'no-store');
    const origin = req.get('Origin');
    if (req.path === '/mcp' && origin && !ownOrigin(req, origin) &&
        !process.env.MCP_ALLOWED_ORIGINS?.split(',').map(value => value.trim()).includes(origin)) {
      return next(new DomainError('forbidden_origin', 'MCP client origin is not allowed.', 403));
    }
    if (req.path.startsWith('/api/') && !['GET', 'HEAD'].includes(req.method) &&
        (req.get('Sec-Fetch-Site') === 'cross-site' || (origin && !ownOrigin(req, origin)))) {
      return next(new DomainError('forbidden_origin', 'This request must come from Twiggy.', 403));
    }
    next();
  });
  app.use(express.json({ limit: '48kb' }));
  const authenticate = bearerOnly => async (req, res, next) => {
    const token = credential(req, bearerOnly);
    const id = await store.authenticate(token);
    if (!id) {
      if (bearerOnly) res.set('WWW-Authenticate', 'Bearer realm="twiggy"');
      throw new DomainError('unauthorized', 'A valid Twiggy session is required.', 401);
    }
    req.userId = id;
    req.token = token;
    next();
  };
  const auth = authenticate(false);
  const authLimit = rateLimit(20, 60000);
  const demoLimit = rateLimit(180, 60000);
  app.get('/healthz', (_req, res) => res.json({ status: 'ok' }));
  app.get('/api/cities', (_req, res) => res.json({ cities: cities.map(({ name, area }) => ({ name, area })) }));
  app.post('/api/eval/token', demoLimit, async (req, res) => {
    if (process.env.ENABLE_EVAL_TOKENS === '0') throw new DomainError('disabled', 'Eval users are disabled.', 404);
    const profile = profileFor(profileSchema.parse(req.body), true);
    const { token } = await store.create(profile);
    res.status(201).json({ token });
  });
  app.post('/api/auth/demo', authLimit, async (req, res) => {
    const profile = profileFor(profileSchema.parse({
      city: 'Bengaluru', diet: 'veg', allergens: ['peanut'], budget: 500, ...req.body,
    }), true);
    const { token } = await store.create(profile);
    setSession(req, res, token);
    res.status(201).json({ profile });
  });
  app.post('/api/auth/signup', authLimit, async (req, res) => {
    const account = credentials.parse(req.body);
    const profile = profileFor(profileSchema.parse(req.body.profile));
    const { token } = await store.create(profile, account);
    setSession(req, res, token);
    res.status(201).json({ profile });
  });
  app.post('/api/auth/login', authLimit, async (req, res) => {
    const account = credentials.parse(req.body);
    const { id, token } = await store.login(account.email, account.password);
    setSession(req, res, token);
    res.json({ profile: (await store.read(id)).profile });
  });
  app.post('/api/auth/logout', auth, async (req, res) => {
    await store.revoke(req.token);
    res.clearCookie(cookieName, { path: '/' }).status(204).end();
  });
  app.get('/api/profile', auth, async (req, res) => res.json({ profile: (await store.read(req.userId)).profile }));
  app.put('/api/profile', auth, async (req, res) => {
    res.json({ profile: await commerce.updateProfile(req.userId, profileFor(profileSchema.parse(req.body))) });
  });

  app.post('/mcp', authenticate(true), rateLimit(600, 60000), createMcpHandler(commerce));
  app.all('/mcp', authenticate(true), (_req, res) => res.set('Allow', 'POST').status(405).end());

  // The invite token is carried in a request body (the share link uses a fragment).
  // Guests can view the explicitly shared cart and contribute, never place/cancel for its owner.
  const inviteInput=z.object({invite:z.string().regex(/^[\w-]{32}$/)});
  const contributionInput=inviteInput.extend({dishId:z.string().min(1).max(100),quantity:z.number().int().min(1).max(30)});
  app.get('/api/group',auth,async(req,res)=>res.json(await commerce.groupStatus(req.userId)));
  app.post('/api/group/create',auth,rateLimit(12,60000),async(req,res)=>res.status(201).json(await commerce.createGroup(req.userId)));
  app.post('/api/group/close',auth,async(req,res)=>res.json(await commerce.closeGroup(req.userId)));
  app.post('/api/group/join',auth,rateLimit(90,60000),async(req,res)=>res.json(await commerce.groupView(req.userId,inviteInput.parse(req.body).invite)));
  app.post('/api/group/add',auth,rateLimit(60,60000),async(req,res)=>{const {invite,...data}=contributionInput.parse(req.body);res.json(await commerce.groupAdd(req.userId,invite,data));});
  app.get('/api/cart', auth, async (req, res) => res.json(await commerce.invoke(req.userId, 'view_cart', {})));
  app.get('/api/orders', auth, async (req, res) => {
    res.json({ orders: await commerce.listOrders(req.userId) });
  });
  // Every REST operation and MCP call passes through the same domain guardrails.
  app.post('/api/commerce/:tool', auth, rateLimit(300, 60000), async (req, res) => {
    res.json(await commerce.invoke(req.userId, req.params.tool, req.body ?? {}));
  });
  app.post('/api/chat', auth, rateLimit(90, 60000), async (req, res) => {
    const input = chatInput.parse(req.body);
    const emit = beginEvents(res);
    try {
      await runGenie({ store, commerce, userId: req.userId, ...input, emit, contextOptions: options.contextOptions });
    } catch (error) {
      console.error('Chat failure', error.name);
      emit('result', { text: 'Genie had trouble completing that request. Please try again.', code: 'internal' });
    } finally {
      res.end();
    }
  });
  app.get('/api/orders/:orderId/events', auth, rateLimit(90, 60000), async (req, res) => {
    const args = { orderId: req.params.orderId };
    const first = await commerce.invoke(req.userId, 'track_order', args);
    const emit = beginEvents(res);
    res.write('retry: 1000\n\n');
    emit('order', first);
    if (['DELIVERED', 'CANCELLED'].includes(first.status)) return res.end();
    let previous = first.status;
    let active = false;
    const timer = setInterval(async () => {
      if (active || res.destroyed) return;
      active = true;
      try {
        const order = await commerce.invoke(req.userId, 'track_order', args);
        if (order.status !== previous) emit('order', order);
        previous = order.status;
        if (['DELIVERED', 'CANCELLED'].includes(previous)) res.end();
      } catch {
        res.end();
      } finally {
        active = false;
      }
    }, 1000);
    const reconnect = setTimeout(() => res.end(), 15000);
    res.once('close', () => { clearInterval(timer); clearTimeout(reconnect); });
  });

  app.use(express.static(publicDir, { index: 'index.html', maxAge: 300000 }));
  app.use((_req, res) => res.status(404).json({ code: 'not_found', message: 'This route does not exist.' }));
  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof DomainError) return res.status(error.status).json({ code: error.code, message: error.message });
    if (error instanceof z.ZodError) return res.status(400).json({
      code: 'invalid_input', message: error.issues.map(issue => (issue.path.join('.') || 'input') + ' ' + issue.message).join('. '),
    });
    if (error.type === 'entity.parse.failed' || error.type === 'entity.too.large') {
      return res.status(error.status).json({ code: 'invalid_body', message: 'Send a valid JSON request within the size limit.' });
    }
    console.error('Request failure', error.name);
    res.status(500).json({ code: 'internal', message: 'Unexpected server error.' });
  });
  return { app, store, commerce };
}

let hostedApp;
export default async function handleRequest(req, res) {
  try {
    if (process.env.VERCEL && !process.env.DATABASE_URL) {
      throw new DomainError('missing_database', 'The deployment needs a PostgreSQL connection.');
    }
    hostedApp ??= createApp();
    const { app } = await hostedApp;
    return app(req, res);
  } catch (error) {
    hostedApp = undefined;
    console.error('Service initialization failed', error.code ?? error.name);
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ code: 'service_unavailable', message: 'Twiggy is temporarily unavailable.' }));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { app } = await createApp();
  const port = Number(process.env.PORT || 3000);
  app.listen(port, process.env.BIND_ADDRESS || '127.0.0.1', () => console.log('Twiggy Genie listening on port ' + port));
}
