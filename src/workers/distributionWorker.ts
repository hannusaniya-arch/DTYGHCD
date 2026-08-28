import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { processPendingDistribution } from '../services/tokenDistributionService';
import { expireStaleOrders } from '../services/orderService';
import { notifyUser } from '../services/notificationService';

export async function runDistributionCycle() {
  const pending = await prisma.tokenDistribution.findMany({
    where: { status: 'TOKEN_DISTRIBUTION_PENDING', attempts: { lt: 5 } },
    take: 20,
  });

  for (const dist of pending) {
    try {
      await processPendingDistribution(dist.id);
    } catch (err) {
      logger.error({ distributionId: dist.id.toString(), err }, 'distribution cycle error');
    }
  }
}

export async function runExpiryCycle() {
  // Grab the orders about to expire so we can notify their owners, then
  // expire them.
  const expiringSoon = await prisma.order.findMany({
    where: { status: 'PAYMENT_PENDING', expiresAt: { lt: new Date() } },
  });

  await expireStaleOrders();

  for (const order of expiringSoon) {
    await notifyUser(order.userId, 'ORDER_EXPIRED', { orderNumber: order.orderNumber });
  }
}
