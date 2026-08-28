import { Telegraf, Markup } from 'telegraf';
import { prisma } from '../../../db/prisma';
import { generateCouponCode } from '../../../utils/ids';
import { adminMenuKeyboard } from '../../keyboards';
import type { BotContext } from '../../types';

export function registerAdminCouponHandlers(bot: Telegraf<BotContext>) {
  // Named "Manage Coupons" (not "Coupons") so it never collides with the
  // customer-facing "🎟 Coupons" button, which triggers a totally different
  // "enter a coupon code to apply" flow in handlers/account.ts.
  bot.hears('🎟 Manage Coupons', async (ctx) => {
    if (!ctx.isAdmin) return;

    const coupons = await prisma.coupon.findMany({ orderBy: { createdAt: 'desc' }, take: 15 });

    if (coupons.length === 0) {
      await ctx.reply('No coupons yet.');
    } else {
      const lines = coupons.map(
        (c) =>
          `${c.isActive ? '✅' : '❌'} \`${c.code}\` — ${c.discountPercent ? `${c.discountPercent}% off` : ''}${c.bonusCoinAmount.gt(0) ? ` +${c.bonusCoinAmount} bonus COIN` : ''}`
      );
      await ctx.reply(lines.join('\n'), { parse_mode: 'Markdown' });
    }

    await ctx.reply('Create a new coupon?', Markup.inlineKeyboard([[Markup.button.callback('➕ New Coupon', 'new_coupon')]]));
  });

  bot.action('new_coupon', async (ctx) => {
    if (!ctx.isAdmin) {
      await ctx.answerCbQuery();
      return;
    }
    await ctx.answerCbQuery();
    ctx.session.admin = { draft: {}, awaiting: 'coupon_code' };
    await ctx.reply('Coupon code? (send "auto" to generate one)');
  });

  bot.on('text', async (ctx, next) => {
    if (!ctx.isAdmin) return next();
    const text = ctx.message.text.trim();

    switch (ctx.session.admin?.awaiting) {
      case 'coupon_code': {
        const code = text.toLowerCase() === 'auto' ? generateCouponCode() : text.toUpperCase();
        const existing = await prisma.coupon.findUnique({ where: { code } });
        if (existing) {
          await ctx.reply(`❌ Code "${code}" already exists. Send a different one.`);
          return;
        }
        ctx.session.admin = { ...ctx.session.admin, draft: { ...ctx.session.admin?.draft, code }, awaiting: 'coupon_discount' };
        await ctx.reply('Discount percent? (send "0" for none)');
        return;
      }

      case 'coupon_discount': {
        const discount = Number(text);
        if (Number.isNaN(discount) || discount < 0 || discount > 100) {
          await ctx.reply('❌ Enter a number between 0 and 100.');
          return;
        }
        ctx.session.admin = {
          ...ctx.session.admin,
          draft: { ...ctx.session.admin?.draft, discountPercent: discount },
          awaiting: 'coupon_bonus',
        };
        await ctx.reply('Bonus COIN on top? (send "0" for none)');
        return;
      }

      case 'coupon_bonus': {
        const bonus = Number(text);
        if (Number.isNaN(bonus) || bonus < 0) {
          await ctx.reply('❌ Enter a valid number (0 or more).');
          return;
        }
        const draft = ctx.session.admin!.draft!;
        const created = await prisma.coupon.create({
          data: {
            code: String(draft.code),
            discountPercent: Number(draft.discountPercent) || undefined,
            bonusCoinAmount: bonus,
            isActive: true,
          },
        });
        ctx.session.admin = undefined;
        await ctx.reply(`✅ Coupon created: \`${created.code}\``, { parse_mode: 'Markdown', ...adminMenuKeyboard });
        return;
      }

      default:
        return next();
    }
  });
}
