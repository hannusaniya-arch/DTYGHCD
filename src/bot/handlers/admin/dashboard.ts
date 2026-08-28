import { Telegraf } from 'telegraf';
import { prisma } from '../../../db/prisma';
import type { BotContext } from '../../types';

function startOfDay(d = new Date()) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}
function daysAgo(n: number) {
  const x = new Date();
  x.setDate(x.getDate() - n);
  return x;
}

export function registerAdminDashboardHandlers(bot: Telegraf<BotContext>) {
  bot.hears('📊 Dashboard', async (ctx) => {
    if (!ctx.isAdmin) return;

    const [totalUsers, totalOrders, completedOrders, pendingOrders, reviewOrders] = await Promise.all([
      prisma.user.count(),
      prisma.order.count(),
      prisma.order.count({ where: { status: 'COMPLETED' } }),
      prisma.order.count({
        where: {
          status: {
            in: ['CREATED', 'PAYMENT_PENDING', 'PAYMENT_DETECTED', 'CONFIRMING', 'PAYMENT_CONFIRMED', 'TOKEN_DISTRIBUTION_PENDING'],
          },
        },
      }),
      prisma.order.count({ where: { status: { in: ['MANUAL_REVIEW', 'DISTRIBUTION_FAILED', 'PAYMENT_UNDERPAID', 'PAYMENT_OVERPAID'] } } }),
    ]);

    const completed = await prisma.order.findMany({
      where: { status: 'COMPLETED' },
      select: { expectedUsdtAmount: true, expectedCoinAmount: true, createdAt: true },
    });

    const sumSince = (since: Date) =>
      completed.filter((o) => o.createdAt >= since).reduce((sum, o) => sum + Number(o.expectedUsdtAmount), 0);

    const usdtVolume = completed.reduce((sum, o) => sum + Number(o.expectedUsdtAmount), 0);
    const coinsDistributed = completed.reduce((sum, o) => sum + Number(o.expectedCoinAmount), 0);

    await ctx.reply(
      [
        '*📊 Dashboard*',
        '',
        `👥 Total users: ${totalUsers}`,
        `📦 Total orders: ${totalOrders}`,
        `✅ Completed: ${completedOrders}`,
        `⏳ In progress: ${pendingOrders}`,
        `⚠️ Needs review: ${reviewOrders}`,
        '',
        `💰 Total USDT volume: ${usdtVolume.toFixed(2)}`,
        `🪙 Total COIN distributed: ${coinsDistributed.toFixed(2)}`,
        '',
        `Today: ${sumSince(startOfDay()).toFixed(2)} USDT`,
        `Last 7 days: ${sumSince(daysAgo(7)).toFixed(2)} USDT`,
        `Last 30 days: ${sumSince(daysAgo(30)).toFixed(2)} USDT`,
      ].join('\n'),
      { parse_mode: 'Markdown' }
    );

    if (reviewOrders > 0) {
      await ctx.reply(`⚠️ You have ${reviewOrders} order(s) needing review. Use 📦 Orders to see them.`);
    }
  });
}
