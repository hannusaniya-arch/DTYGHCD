import { Telegraf, Markup } from 'telegraf';
import { prisma } from '../../../db/prisma';
import { adminMenuKeyboard } from '../../keyboards';
import type { BotContext } from '../../types';

export function registerAdminPackageHandlers(bot: Telegraf<BotContext>) {
  bot.hears('🥉 Packages', async (ctx) => {
    if (!ctx.isAdmin) return;

    const packages = await prisma.package.findMany({ orderBy: { sortOrder: 'asc' } });

    if (packages.length === 0) {
      await ctx.reply('No packages yet.');
    } else {
      for (const p of packages) {
        await ctx.reply(
          `${p.emoji ?? '🪙'} *${p.name}* ${p.isActive ? '' : '(inactive)'}\n${p.priceUsdt} USDT → ${p.coinAmount} COIN${p.bonusCoinAmount.gt(0) ? ` + ${p.bonusCoinAmount} bonus` : ''}`,
          { parse_mode: 'Markdown' }
        );
      }
    }

    await ctx.reply('Add a new package?', Markup.inlineKeyboard([[Markup.button.callback('➕ New Package', 'new_package')]]));
  });

  bot.action('new_package', async (ctx) => {
    if (!ctx.isAdmin) {
      await ctx.answerCbQuery();
      return;
    }
    await ctx.answerCbQuery();
    ctx.session.admin = { draft: {}, awaiting: 'package_name' };
    await ctx.reply('Package name? (e.g. "Basic")');
  });

  bot.on('text', async (ctx, next) => {
    if (!ctx.isAdmin) return next();
    const text = ctx.message.text.trim();

    switch (ctx.session.admin?.awaiting) {
      case 'package_name':
        ctx.session.admin = { ...ctx.session.admin, draft: { ...ctx.session.admin?.draft, name: text }, awaiting: 'package_price' };
        await ctx.reply('Price in USDT? (e.g. "5")');
        return;

      case 'package_price': {
        const price = Number(text);
        if (!price || price <= 0) {
          await ctx.reply('❌ Enter a valid positive number.');
          return;
        }
        ctx.session.admin = {
          ...ctx.session.admin,
          draft: { ...ctx.session.admin?.draft, priceUsdt: price },
          awaiting: 'package_coin',
        };
        await ctx.reply('How many COIN for that price? (e.g. "50")');
        return;
      }

      case 'package_coin': {
        const coin = Number(text);
        if (!coin || coin <= 0) {
          await ctx.reply('❌ Enter a valid positive number.');
          return;
        }
        ctx.session.admin = {
          ...ctx.session.admin,
          draft: { ...ctx.session.admin?.draft, coinAmount: coin },
          awaiting: 'package_bonus',
        };
        await ctx.reply('Bonus COIN? (send "0" for none)');
        return;
      }

      case 'package_bonus': {
        const bonus = Number(text);
        if (Number.isNaN(bonus) || bonus < 0) {
          await ctx.reply('❌ Enter a valid number (0 or more).');
          return;
        }
        const draft = ctx.session.admin!.draft!;
        const created = await prisma.package.create({
          data: {
            name: String(draft.name),
            priceUsdt: Number(draft.priceUsdt),
            coinAmount: Number(draft.coinAmount),
            bonusCoinAmount: bonus,
            allowedNetworks: ['BEP20'],
            isActive: true,
          },
        });
        ctx.session.admin = undefined;
        await ctx.reply(
          `✅ Package created: *${created.name}*\n${created.priceUsdt} USDT → ${created.coinAmount} COIN + ${created.bonusCoinAmount} bonus`,
          { parse_mode: 'Markdown', ...adminMenuKeyboard }
        );
        return;
      }

      default:
        return next();
    }
  });
}
