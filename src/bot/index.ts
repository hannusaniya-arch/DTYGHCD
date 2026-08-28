import { Telegraf, session } from 'telegraf';
import { env, adminTelegramIds } from '../config/env';
import { logger } from '../utils/logger';
import type { BotContext } from './types';
import { registerStartHandler, findOrCreateUser } from './handlers/start';
import { registerWalletHandlers } from './handlers/wallet';
import { registerPurchaseHandlers } from './handlers/purchase';
import { registerAccountHandlers } from './handlers/account';
import { registerAdminDashboardHandlers } from './handlers/admin/dashboard';
import { registerAdminOrderHandlers } from './handlers/admin/orders';
import { registerAdminPackageHandlers } from './handlers/admin/packages';
import { registerAdminCouponHandlers } from './handlers/admin/coupons';
import { registerAdminCoinSettingsHandlers } from './handlers/admin/coinSettings';
import { adminMenuKeyboard, mainMenuKeyboard } from './keyboards';

const bot = new Telegraf<BotContext>(env.TELEGRAM_BOT_TOKEN);

bot.use(session({ defaultSession: () => ({}) }));

// Ensure every incoming update has a resolved DB user before handlers run,
// except for the very first /start which creates it.
bot.use(async (ctx, next) => {
  if (!ctx.from) return next();
  const user = await findOrCreateUser(ctx);
  ctx.dbUserId = user.id;
  if (user.isBanned) {
    await ctx.reply('Your account has been suspended. Contact support if you believe this is an error.');
    return;
  }
  return next();
});

// Marks whether this Telegram user is an allow-listed admin. The customer
// bot and admin functions share this one bot/token; admin menu items and
// actions all individually check ctx.isAdmin (see handlers/admin/*) so a
// non-admin typing the same button text as an admin menu item is a no-op,
// not an authorization bypass.
bot.use(async (ctx, next) => {
  ctx.isAdmin = Boolean(ctx.from && adminTelegramIds.has(ctx.from.id.toString()));
  return next();
});

registerStartHandler(bot);
registerWalletHandlers(bot);
registerPurchaseHandlers(bot);
registerAccountHandlers(bot);

// Admin-only entry point and menu toggle. Reveals the admin keyboard only
// to allow-listed Telegram IDs; anyone else gets silence (no confirmation
// that admin functions even exist).
bot.command('admin', async (ctx) => {
  if (!ctx.isAdmin) return;
  await ctx.reply('🛠 *Admin Menu*', { parse_mode: 'Markdown', ...adminMenuKeyboard });
});

bot.hears('🔙 Back to Customer Menu', async (ctx) => {
  if (!ctx.isAdmin) return;
  await ctx.reply('Back to the customer menu.', mainMenuKeyboard);
});

registerAdminDashboardHandlers(bot);
registerAdminOrderHandlers(bot);
registerAdminPackageHandlers(bot);
registerAdminCouponHandlers(bot);
registerAdminCoinSettingsHandlers(bot);

bot.catch((err, ctx) => {
  logger.error({ err, updateType: ctx.updateType }, 'unhandled bot error');
});

/** Starts the bot (long polling, or webhook if TELEGRAM_WEBHOOK_URL is
 * set). Exported so the combined single-process entrypoint (src/server.ts)
 * can start it alongside the API/admin-panel in one Node process — running
 * this file directly (`node dist/bot/index.js`) still works standalone. */
export async function startBot() {
  if (env.TELEGRAM_WEBHOOK_URL) {
    await bot.telegram.setWebhook(env.TELEGRAM_WEBHOOK_URL);
    logger.info({ url: env.TELEGRAM_WEBHOOK_URL }, 'bot running via webhook');
  } else {
    await bot.launch();
    logger.info('bot running via long polling');
  }

  process.once('SIGINT', () => bot.stop('SIGINT'));
  process.once('SIGTERM', () => bot.stop('SIGTERM'));
}

// Only auto-start when this file is run directly (standalone `bot` service),
// not when imported by src/server.ts.
if (require.main === module) {
  startBot().catch((err) => {
    logger.error({ err }, 'failed to start bot');
    process.exit(1);
  });
}
