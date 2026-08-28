import { Telegraf, Markup } from 'telegraf';
import { prisma } from '../../../db/prisma';
import { adminMenuKeyboard } from '../../keyboards';
import type { BotContext } from '../../types';

export function registerAdminCoinSettingsHandlers(bot: Telegraf<BotContext>) {
  bot.hears('⚙️ Coin Settings', async (ctx) => {
    if (!ctx.isAdmin) return;

    const settings = await prisma.coinSettings.findUnique({ where: { id: 1 } });
    if (!settings) {
      await ctx.reply('⚠️ Coin settings have not been seeded yet — run the seed script first.');
      return;
    }

    await ctx.reply(
      [
        `*${settings.coinSymbol}* (${settings.coinName})`,
        '',
        `Current rate: 1 USDT = ${settings.defaultRatePerUsdt} ${settings.coinSymbol}`,
        `Min purchase: ${settings.minPurchaseUsdt} USDT`,
        `Max purchase: ${settings.maxPurchaseUsdt} USDT`,
        '',
        '⚠️ Changing the rate only affects *new* orders — existing orders keep their original rate.',
      ].join('\n'),
      { parse_mode: 'Markdown', ...Markup.inlineKeyboard([[Markup.button.callback('✏️ Change Rate', 'change_rate')]]) }
    );
  });

  bot.action('change_rate', async (ctx) => {
    if (!ctx.isAdmin) {
      await ctx.answerCbQuery();
      return;
    }
    await ctx.answerCbQuery();
    ctx.session.admin = { ...ctx.session.admin, awaiting: 'coin_rate' };
    await ctx.reply('New rate — how many COIN per 1 USDT? (e.g. "20")');
  });

  bot.on('text', async (ctx, next) => {
    if (!ctx.isAdmin || ctx.session.admin?.awaiting !== 'coin_rate') return next();

    const rate = Number(ctx.message.text.trim());
    if (!rate || rate <= 0) {
      await ctx.reply('❌ Enter a valid positive number.');
      return;
    }

    ctx.session.admin = undefined;
    const updated = await prisma.coinSettings.update({ where: { id: 1 }, data: { defaultRatePerUsdt: rate } });

    await ctx.reply(
      `✅ Rate updated: 1 USDT = ${updated.defaultRatePerUsdt} ${updated.coinSymbol}\n\nNote: this only changes the *default* rate shown for reference — individual packages keep their own fixed price/coin amounts until you edit them too.`,
      { parse_mode: 'Markdown', ...adminMenuKeyboard }
    );
  });
}
