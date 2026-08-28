import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import { authRouter } from './routes/auth';
import { settingsRouter } from './routes/settings';
import { packagesRouter } from './routes/packages';
import { promotionsRouter } from './routes/promotions';
import { ordersRouter } from './routes/orders';
import { analyticsRouter } from './routes/analytics';
import { zenoWebhookRouter } from './routes/zenoWebhook';

/** Builds the Express API app (routes, middleware) without binding to a
 * port. Exported so the combined single-process entrypoint (src/server.ts)
 * can mount the admin panel's static files on the SAME app/port — running
 * this file directly (`node dist/api/index.js`) still works standalone,
 * see the bottom of this file. */
export function createApiApp() {
  const app = express();

  app.use(helmet());
  app.use(cors({ origin: env.ADMIN_PANEL_ORIGIN, credentials: true }));

  // Webhooks MUST be mounted before express.json() — they need the raw,
  // unparsed body to verify Zeno's HMAC signature. The router itself applies
  // express.raw() only to its own path, so every other route below still
  // gets normal JSON parsing.
  app.use('/webhooks', zenoWebhookRouter);

  app.use(express.json({ limit: '1mb' }));

  // Global rate limit; auth endpoints get a much stricter limit below to
  // slow down credential-stuffing / brute-force attempts.
  app.use(rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true }));

  const authLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 10, standardHeaders: true });
  app.use('/auth/login', authLimiter);

  app.get('/health', (_req, res) => res.json({ status: 'ok' }));

  app.use('/auth', authRouter);
  app.use('/settings', settingsRouter);
  app.use('/packages', packagesRouter);
  app.use('/promotions', promotionsRouter);
  app.use('/orders', ordersRouter);
  app.use('/analytics', analyticsRouter);

  // JSON serialization helper: Prisma returns BigInt/Decimal which JSON.stringify
  // can't handle natively.
  app.set('json replacer', (_key: string, value: unknown) =>
    typeof value === 'bigint' ? value.toString() : value
  );

  return app;
}

/** Express requires error-handling middleware (4-arg signature) to be
 * registered AFTER every route it should catch errors from — Express
 * matches error handlers by scanning forward from where an error occurred,
 * not by "this middleware happens to be defined earlier in the file". Call
 * this once, after all routes (including any the caller adds on top of
 * createApiApp(), like server.ts's admin panel routes) are registered. */
export function attachErrorHandler(app: express.Express) {
  app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    logger.error({ err }, 'unhandled API error');
    res.status(500).json({ error: 'Internal server error' });
  });
}

// Only auto-start (bind to a port) when this file is run directly
// (standalone `api` service), not when imported by src/server.ts, which
// mounts this same app on its own combined-server port instead.
if (require.main === module) {
  const app = createApiApp();
  attachErrorHandler(app);
  // Railway (and most PaaS providers) inject PORT for any service with
  // public networking enabled — prefer that over API_PORT when present.
  const port = Number(process.env.PORT) || env.API_PORT;
  app.listen(port, () => {
    logger.info({ port }, 'admin API listening');
  });
}
