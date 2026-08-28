import { Telegraf } from 'telegraf';
import type { BotContext } from '../types';
import { prisma } from '../../db/prisma';
import { transactionLinksKeyboard } from '../keyboards';
import { env } from '../../config/env';

export function registerAccountHandlers(bot: Telegraf<BotContext>) {
  bot.hears('🪙 My COIN', async (ctx) => {
    const balance = await prisma.balance.findUnique({ where: { userId: ctx.dbUserId! } });
    const pending = await prisma.order.count({
      where: { userId: ctx.dbUserId!, status: { notIn: ['COMPLETED', 'CANCELLED', 'PAYMENT_EXPIRED'] } },
    });
    const completed = await prisma.order.count({ where: { userId: ctx.dbUserId!, status: 'COMPLETED' } });

    await ctx.reply(
      [
        '*Your account*',
        '',
        `Token balance: ${balance?.totalCoin ?? 0} COIN`,
        `Total USDT paid: ${balance?.totalUsdtPaid ?? 0}`,
        `Pending orders: ${pending}`,
        `Completed orders: ${completed}`,
      ].join('\n'),
      { parse_mode: 'Markdown' }
    );
  });

  bot.hears('📜 Transactions', async (ctx) => {
    const orders = await prisma.order.findMany({
      where: { userId: ctx.dbUserId! },
      orderBy: { createdAt: 'desc' },
      take: 10,
      include: { payment: true, tokenDistribution: true },
    });

    if (orders.length === 0) {
      await ctx.reply('No transactions yet.');
      return;
    }

    for (const o of orders) {
      const networkConfig = await prisma.network.findUnique({ where: { id: o.network } });
      // Payment side: paid via Zeno's hosted checkout (paymentProvider
      // ZENOBANK) has no on-chain txHash of ours to link to — the payment
      // confirmation itself comes from Zeno's webhook, reflected in status.
      const paymentUrl =
        o.paymentProvider === 'SELF_HOSTED' && o.payment
          ? networkConfig?.explorerTxUrlTemplate.replace('{tx}', o.payment.txHash)
          : undefined;
      const tokenUrl =
        o.tokenDistribution?.txHash && networkConfig
          ? networkConfig.explorerTxUrlTemplate.replace('{tx}', o.tokenDistribution.txHash)
          : undefined;

      const paymentConfirmed = o.paymentProvider === 'ZENOBANK'
        ? !['CREATED', 'PAYMENT_PENDING', 'PAYMENT_EXPIRED', 'CANCELLED'].includes(o.status)
        : Boolean(o.payment?.confirmedAt);

      await ctx.reply(
        [
          `Order: ${o.orderNumber}`,
          '',
          `Paid: ${o.expectedUsdtAmount} USDT`,
          `Network: ${o.network}`,
          `Received: ${o.expectedCoinAmount} COIN`,
          '',
          `Payment: ${paymentConfirmed ? '✅ Confirmed' : '⏳ Pending'}`,
          `Token Delivery: ${o.tokenDistribution?.status === 'TOKEN_DISTRIBUTED' || o.status === 'COMPLETED' ? '✅ Completed' : '⏳ Pending'}`,
          `Status: ${o.status}`,
        ].join('\n'),
        transactionLinksKeyboard(paymentUrl, tokenUrl)
      );
    }
  });

  bot.hears('👥 Referral', async (ctx) => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: ctx.dbUserId! } });
    const rewards = await prisma.referralReward.aggregate({
      where: { earnerId: ctx.dbUserId! },
      _sum: { rewardCoin: true },
    });
    const referralCount = await prisma.user.count({ where: { referredById: ctx.dbUserId! } });

    const botInfo = await ctx.telegram.getMe();
    const link = `https://t.me/${botInfo.username}?start=ref_${user.referralCode}`;

    await ctx.reply(
      [
        '*Your referral link*',
        `\`${link}\``,
        '',
        `Referred users: ${referralCount}`,
        `Total rewards earned: ${rewards._sum.rewardCoin ?? 0} COIN`,
      ].join('\n'),
      { parse_mode: 'Markdown' }
    );
  });

  bot.hears('🎟 Coupons', async (ctx) => {
    ctx.session.awaitingCouponCode = true;
    await ctx.reply('Enter your coupon code — it will be applied to your next purchase.');
  });

  bot.hears('🆘 Support', async (ctx) => {
    ctx.session.awaitingSupportMessage = true;
    await ctx.reply(`Describe your issue and our team will get back to you. You can also reach us directly at ${env.SUPPORT_TELEGRAM_USERNAME}.`);
  });

  bot.on('text', async (ctx, next) => {
    if (ctx.session.awaitingCouponCode) {
      const code = ctx.message.text.trim().toUpperCase();
      const coupon = await prisma.coupon.findUnique({ where: { code } });
      ctx.session.awaitingCouponCode = false;

      if (!coupon || !coupon.isActive) {
        await ctx.reply('❌ Invalid or inactive coupon code.');
        return;
      }

      ctx.session.pendingPurchase = { ...ctx.session.pendingPurchase, couponCode: code };
      await ctx.reply(`✅ Coupon "${code}" will be applied to your next purchase.`);
      return;
    }

    if (ctx.session.awaitingSupportMessage) {
      await prisma.supportTicket.create({
        data: { userId: ctx.dbUserId!, subject: 'Bot inquiry', message: ctx.message.text },
      });
      ctx.session.awaitingSupportMessage = false;
      await ctx.reply('✅ Your message has been recorded. Support will follow up soon.');
      return;
    }
    return next();
  });
}
