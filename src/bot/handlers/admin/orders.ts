import { Telegraf, Markup } from 'telegraf';
import { prisma } from '../../../db/prisma';
import { logger } from '../../../utils/logger';
import { transitionOrder } from '../../../services/orderService';
import { enqueueDistribution } from '../../../services/tokenDistributionService';
import { getOrCreateBotAdminUser } from '../../adminIdentity';
import { orderResolveKeyboard } from '../../keyboards';
import type { BotContext } from '../../types';

async function logAdminBotAction(
  telegramId: number,
  action: string,
  opts: { entityType?: string; entityId?: string } = {}
) {
  const admin = await getOrCreateBotAdminUser(telegramId);
  await prisma.adminLog.create({
    data: { adminId: admin.id, action, entityType: opts.entityType, entityId: opts.entityId },
  });
}

function formatOrder(o: {
  orderNumber: string;
  status: string;
  network: string;
  expectedUsdtAmount: unknown;
  expectedCoinAmount: unknown;
  createdAt: Date;
}) {
  return [
    `📦 *${o.orderNumber}*`,
    `Status: ${o.status}`,
    `${o.expectedUsdtAmount} USDT → ${o.expectedCoinAmount} COIN (${o.network})`,
    `Created: ${o.createdAt.toLocaleString()}`,
  ].join('\n');
}

export function registerAdminOrderHandlers(bot: Telegraf<BotContext>) {
  bot.hears('📦 Orders', async (ctx) => {
    if (!ctx.isAdmin) return;

    const reviewOrders = await prisma.order.findMany({
      where: { status: { in: ['MANUAL_REVIEW', 'DISTRIBUTION_FAILED', 'PAYMENT_UNDERPAID', 'PAYMENT_OVERPAID'] } },
      orderBy: { createdAt: 'desc' },
      take: 10,
    });

    if (reviewOrders.length === 0) {
      await ctx.reply('✅ No orders need review right now.');
    } else {
      await ctx.reply(`⚠️ *${reviewOrders.length} order(s) need review:*`, { parse_mode: 'Markdown' });
      for (const o of reviewOrders) {
        await ctx.reply(formatOrder(o), { parse_mode: 'Markdown', ...orderResolveKeyboard(o.orderNumber) });
      }
    }

    const recent = await prisma.order.findMany({ orderBy: { createdAt: 'desc' }, take: 5 });
    await ctx.reply('*Most recent orders:*', { parse_mode: 'Markdown' });
    for (const o of recent) {
      await ctx.reply(formatOrder(o), { parse_mode: 'Markdown' });
    }
  });

  bot.hears('🔍 Find Order', async (ctx) => {
    if (!ctx.isAdmin) return;
    await ctx.reply('Send the order number (e.g. ORD-AB12CD34).');
    ctx.session.admin = { ...ctx.session.admin, awaiting: 'order_lookup' };
  });

  bot.on('text', async (ctx, next) => {
    if (!ctx.isAdmin || ctx.session.admin?.awaiting !== 'order_lookup') return next();
    ctx.session.admin.awaiting = undefined;

    const orderNumber = ctx.message.text.trim().toUpperCase();
    const order = await prisma.order.findUnique({
      where: { orderNumber },
      include: { user: true, payment: true, tokenDistribution: true },
    });

    if (!order) {
      await ctx.reply(`❌ No order found with number "${orderNumber}".`);
      return;
    }

    const lines = [
      formatOrder(order),
      '',
      `User: ${order.user.username ? '@' + order.user.username : order.user.telegramId.toString()}`,
      `Payment provider: ${order.paymentProvider}`,
      order.zenoCheckoutUrl ? `Zeno checkout: ${order.zenoCheckoutUrl}` : '',
      order.tokenDistribution?.txHash ? `Distribution tx: \`${order.tokenDistribution.txHash}\`` : '',
    ].filter(Boolean);

    const isReviewable = ['MANUAL_REVIEW', 'DISTRIBUTION_FAILED', 'PAYMENT_UNDERPAID', 'PAYMENT_OVERPAID'].includes(
      order.status
    );

    await ctx.reply(lines.join('\n'), {
      parse_mode: 'Markdown',
      ...(isReviewable ? orderResolveKeyboard(order.orderNumber) : Markup.removeKeyboard()),
    });
  });

  bot.action(/resolve:(CREDIT_AS_PAID|FORCE_DISTRIBUTION|REFUND_MARK_CANCELLED|REJECT):(.+)/, async (ctx) => {
    if (!ctx.isAdmin) {
      await ctx.answerCbQuery();
      return;
    }
    await ctx.answerCbQuery();
    const action = ctx.match[1] as 'CREDIT_AS_PAID' | 'FORCE_DISTRIBUTION' | 'REFUND_MARK_CANCELLED' | 'REJECT';
    const orderNumber = ctx.match[2];

    const order = await prisma.order.findUnique({ where: { orderNumber } });
    if (!order) {
      await ctx.reply(`❌ Order ${orderNumber} not found.`);
      return;
    }
    if (!['MANUAL_REVIEW', 'PAYMENT_UNDERPAID', 'PAYMENT_OVERPAID', 'DISTRIBUTION_FAILED'].includes(order.status)) {
      await ctx.reply(`Order ${orderNumber} is not in a reviewable state (status: ${order.status}).`);
      return;
    }

    try {
      switch (action) {
        case 'CREDIT_AS_PAID':
          await transitionOrder(order.id, 'PAYMENT_CONFIRMED');
          await transitionOrder(order.id, 'TOKEN_DISTRIBUTION_PENDING');
          await enqueueDistribution(order.id);
          await ctx.reply(`✅ Order ${orderNumber} credited as paid — distribution enqueued.`);
          break;
        case 'FORCE_DISTRIBUTION':
          if (order.status !== 'TOKEN_DISTRIBUTION_PENDING') {
            await transitionOrder(order.id, 'PAYMENT_CONFIRMED');
            await transitionOrder(order.id, 'TOKEN_DISTRIBUTION_PENDING');
          }
          await enqueueDistribution(order.id);
          await ctx.reply(`🔁 Order ${orderNumber} — distribution re-enqueued.`);
          break;
        case 'REFUND_MARK_CANCELLED':
          await prisma.order.update({ where: { id: order.id }, data: { status: 'CANCELLED' } });
          await ctx.reply(`↩️ Order ${orderNumber} marked cancelled.`);
          break;
        case 'REJECT':
          await ctx.reply(`Closed — no action taken on ${orderNumber}.`);
          break;
      }

      // Logging failure should never make a successful order action look
      // like it failed — attribute what we can, but don't let a duplicate-
      // admin-row race (or any other logging hiccup) surface as an error
      // to the admin after the real action already succeeded.
      if (ctx.from) {
        try {
          await logAdminBotAction(ctx.from.id, `RESOLVE_ORDER_${action}`, { entityType: 'Order', entityId: orderNumber });
        } catch (logErr) {
          logger.error({ orderNumber, action, err: logErr }, 'admin action succeeded but audit log write failed');
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error({ orderNumber, action, err: message }, 'admin resolve failed');
      await ctx.reply(`❌ Failed: ${message}`);
    }
  });
}
