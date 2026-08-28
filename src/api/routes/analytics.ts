import { Router } from 'express';
import { prisma } from '../../db/prisma';
import { requireAuth } from '../middleware/auth';

export const analyticsRouter = Router();
analyticsRouter.use(requireAuth);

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

analyticsRouter.get('/dashboard', async (_req, res) => {
  const [totalUsers, totalOrders, completedOrders, pendingOrders, failedOrders] = await Promise.all([
    prisma.user.count(),
    prisma.order.count(),
    prisma.order.count({ where: { status: 'COMPLETED' } }),
    prisma.order.count({
      where: { status: { in: ['CREATED', 'PAYMENT_PENDING', 'PAYMENT_DETECTED', 'CONFIRMING', 'PAYMENT_CONFIRMED', 'TOKEN_DISTRIBUTION_PENDING'] } },
    }),
    prisma.order.count({ where: { status: { in: ['PAYMENT_EXPIRED', 'DISTRIBUTION_FAILED', 'MANUAL_REVIEW'] } } }),
  ]);

  const completed = await prisma.order.findMany({
    where: { status: 'COMPLETED' },
    select: { network: true, expectedUsdtAmount: true, expectedCoinAmount: true, createdAt: true, packageId: true },
  });

  const usdtVolume = completed.reduce((sum, o) => sum + Number(o.expectedUsdtAmount), 0);
  const coinsDistributed = completed.reduce((sum, o) => sum + Number(o.expectedCoinAmount), 0);

  const volumeByNetwork: Record<string, number> = { BEP20: 0, TRC20: 0, ERC20: 0 };
  for (const o of completed) volumeByNetwork[o.network] += Number(o.expectedUsdtAmount);

  const today = startOfDay();
  const weekAgo = daysAgo(7);
  const monthAgo = daysAgo(30);

  const sumSince = (since: Date) =>
    completed.filter((o) => o.createdAt >= since).reduce((sum, o) => sum + Number(o.expectedUsdtAmount), 0);

  const packageCounts = new Map<number, number>();
  for (const o of completed) {
    if (!o.packageId) continue;
    packageCounts.set(o.packageId, (packageCounts.get(o.packageId) ?? 0) + 1);
  }
  const topPackageIds = [...packageCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  const topPackages = await prisma.package.findMany({ where: { id: { in: topPackageIds.map((p) => p[0]) } } });

  const referralStats = await prisma.referralReward.aggregate({ _sum: { rewardCoin: true }, _count: true });

  res.json({
    totalUsers,
    totalOrders,
    completedOrders,
    pendingOrders,
    failedOrders,
    usdtVolume,
    coinsDistributed,
    volumeByNetwork,
    todaysSales: sumSince(today),
    weeklySales: sumSince(weekAgo),
    monthlySales: sumSince(monthAgo),
    topPackages: topPackageIds.map(([id, count]) => ({
      package: topPackages.find((p) => p.id === id),
      purchaseCount: count,
    })),
    referralStats: { totalRewardsCoin: referralStats._sum.rewardCoin ?? 0, totalRewardsGranted: referralStats._count },
  });
});
