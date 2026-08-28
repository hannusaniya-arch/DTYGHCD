import express from 'express';
import fs from 'fs';
import path from 'path';
import { env } from './config/env';
import { logger } from './utils/logger';
import { createApiApp, attachErrorHandler } from './api/index';
import { startBot } from './bot/index';
import { startWorkers } from './workers/index';

/**
 * All-in-one entrypoint: runs the admin API, the admin panel (served as
 * static files on the SAME port/origin as the API — no CORS needed), the
 * Telegram bot, and the background workers, all in a single Node process.
 *
 * This is the easiest way to run this project: one Railway service, one
 * Postgres plugin, one Start Command (`npm start`), one set of environment
 * variables. It trades away the isolation of running each piece as its own
 * service (a crash in one no longer only affects that one piece — see
 * RAILWAY_DEPLOY.md for the multi-service alternative if/when you outgrow
 * this), but for getting a single small-to-medium bot running reliably
 * without juggling four separate service configs, this is the version to
 * use.
 */
async function main() {
  const app = createApiApp();

  // Serve the admin panel at the same origin as the API. Because it's the
  // same origin, the admin panel's fetch calls go to relative paths like
  // /auth/login rather than a full URL — no ADMIN_API_BASE_URL, no CORS
  // configuration needed. See the %%API_BASE%% templating in
  // admin-panel/public/index.html.
  const adminPanelDir = path.join(__dirname, 'admin-panel', 'public');
  const indexTemplate = fs.readFileSync(path.join(adminPanelDir, 'index.html'), 'utf-8');

  app.get('/', (_req, res) => {
    res.type('html').send(indexTemplate.replace('%%API_BASE%%', ''));
  });
  app.use(express.static(adminPanelDir));

  // Registered last — after every route above, including the ones just
  // added — so it correctly catches errors from all of them (see the
  // comment on attachErrorHandler in api/index.ts for why order matters).
  attachErrorHandler(app);

  const port = Number(process.env.PORT) || env.API_PORT;
  app.listen(port, () => {
    logger.info({ port }, 'combined server listening (API + admin panel)');
  });

  await startBot();
  startWorkers();

  logger.info('all-in-one server fully started: api + admin-panel + bot + workers');
}

main().catch((err) => {
  logger.error({ err }, 'failed to start combined server');
  process.exit(1);
});
