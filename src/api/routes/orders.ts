import { Router } from 'express';
import { z } from 'zod';
import { OrderStatus } from '@prisma/client';
import { prisma } from '../../db/prisma';
import { requireAuth, requireRole, AuthedRequest } from '../middleware/auth';
import { logAdminAction } from '../middleware/audit';
import { transitionOrder } from '../../services/orderService';
import { enqueueDistribution } from '../../services/tokenDistributionService';

export const ordersRouter = Router();
ordersRouter.use(requireAuth);

ordersRouter.get('/', async (req, res) => {
  const { status, network, userId, page = '1', pageSize = '25' } = req.query as Record<string, string>;

  const where: any = {};
  if (status) where.status = status as OrderStatus;
  if (network) where.network = network;
  if (userId) where.userId = BigInt(userId);

  const take = Math.min(Number(pageSize) || 25, 100);
  const skip = (Math.max(Number(page) || 1, 1) - 1) * take;

  const [orders, total] = await Promise.all([
    prisma.order.findMany({
      where,
      include: { user: true, payment: true, tokenDistribution: true },
      orderBy: { createdAt: 'desc' },
      take,
      skip,
    }),
    prisma.order.count({ where }),
  ]);

  res.json({ orders, total, page: Number(page) || 1, pageSize: take });
});

ordersRouter.get('/:orderNumber', async (req, res) => {
  const order = await prisma.order.findUnique({
    where: { orderNumber: req.params.orderNumber },
    include: { user: true, payment: true, tokenDistribution: true, package: true, comboOffer: true },
  });
  if (!order) return res.status(404).json({ error: 'Order not found' });
  res.json(order);
});

/** Manual-review resolution: admin explicitly decides how to handle an
 * underpaid/overpaid/ambiguous order rather than the system guessing. */
const resolveSchema = z.object({
  action: z.enum(['CREDIT_AS_PAID', 'REFUND_MARK_CANCELLED', 'FORCE_DISTRIBUTION', 'REJECT']),
  note: z.string().optional(),
});

ordersRouter.post('/:orderNumber/resolve', requireRole('SUPER_ADMIN', 'ADMIN'), async (req: AuthedRequest, res) => {
  const parsed = resolveSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const order = await prisma.order.findUniqueOrThrow({ where: { orderNumber: req.params.orderNumber } });
  if (!['MANUAL_REVIEW', 'PAYMENT_UNDERPAID', 'PAYMENT_OVERPAID'].includes(order.status)) {
    return res.status(400).json({ error: `Order is not in a reviewable state (${order.status})` });
  }

  switch (parsed.data.action) {
    case 'CREDIT_AS_PAID':
      await transitionOrder(order.id, 'PAYMENT_CONFIRMED');
      await transitionOrder(order.id, 'TOKEN_DISTRIBUTION_PENDING');
      await enqueueDistribution(order.id);
      break;
    case 'FORCE_DISTRIBUTION':
      // Must land the order in TOKEN_DISTRIBUTION_PENDING before enqueueing
      // — see the warning in tokenDistributionService.enqueueDistribution
      // for why skipping this can cause a token to be sent twice.
      if (order.status !== 'TOKEN_DISTRIBUTION_PENDING') {
        await transitionOrder(order.id, 'PAYMENT_CONFIRMED');
        await transitionOrder(order.id, 'TOKEN_DISTRIBUTION_PENDING');
      }
      await enqueueDistribution(order.id);
      break;
    case 'REFUND_MARK_CANCELLED':
      await prisma.order.update({ where: { id: order.id }, data: { status: 'CANCELLED' } });
      break;
    case 'REJECT':
      // Leave in MANUAL_REVIEW but log the rejection reason for the audit trail.
      break;
  }

  await logAdminAction(req.admin!.id, `RESOLVE_ORDER_${parsed.data.action}`, {
    entityType: 'Order',
    entityId: order.orderNumber,
    metadata: { note: parsed.data.note },
  });

  res.json({ success: true });
});
