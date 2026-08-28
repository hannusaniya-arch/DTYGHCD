import { Webhook } from 'svix';
import { Prisma } from '@prisma/client';
import { prisma } from '../../db/prisma';
import { logger } from '../../utils/logger';
import { env } from '../../config/env';
import { transitionOrder } from '../orderService';
import { notifyUser } from '../notificationService';
import { enqueueDistribution } from '../tokenDistributionService';

interface ZenoWebhookEnvelope {
  type: 'checkout.completed' | 'checkout.expired' | 'checkout.partially_paid';
  data: {
    id: string;
    orderId: string;
    priceCurrency: string;
    priceAmount: string;
    paidAmount: string;
    status: string;
  };
}

export class WebhookSignatureError extends Error {}

/**
 * Verifies a raw webhook body against the svix headers Zeno sends, per
 * https://docs.zenobank.io/api-reference/webhooks. Callers MUST pass the
 * untouched raw request body — re-serializing parsed JSON breaks the
 * signature.
 */
export function verifyZenoWebhook(
  rawBody: string | Buffer,
  headers: { 'svix-id': string; 'svix-timestamp': string; 'svix-signature': string }
): ZenoWebhookEnvelope {
  const wh = new Webhook(env.ZENOBANK_WEBHOOK_SECRET);
  try {
    return wh.verify(rawBody, headers) as unknown as ZenoWebhookEnvelope;
  } catch (err) {
    throw new WebhookSignatureError('Invalid Zeno Bank webhook signature');
  }
}

/**
 * Processes an already-verified Zeno webhook event. Idempotent via the
 * svix-id: retried/duplicate deliveries (Zeno's delivery guarantee is
 * at-least-once) are recorded and skipped on replay.
 */
export async function handleZenoWebhookEvent(svixId: string, event: ZenoWebhookEnvelope) {
  try {
    await prisma.webhookEvent.create({ data: { svixId, eventType: event.type } });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      logger.info({ svixId }, 'duplicate zeno webhook delivery — skipping');
      return;
    }
    throw err;
  }

  const order = await prisma.order.findUnique({ where: { zenoCheckoutId: event.data.id } });
  if (!order) {
    logger.warn({ checkoutId: event.data.id, orderId: event.data.orderId }, 'zeno webhook for unknown checkout');
    return;
  }

  switch (event.type) {
    case 'checkout.completed': {
      if (order.status !== 'PAYMENT_PENDING') break; // already processed / not in an eligible state

      await prisma.$transaction(async (tx) => {
        await tx.order.update({
          where: { id: order.id },
          data: { zenoPaidAmount: new Prisma.Decimal(event.data.paidAmount) },
        });
        await transitionOrder(order.id, 'PAYMENT_DETECTED', tx);
        await transitionOrder(order.id, 'CONFIRMING', tx);
        await transitionOrder(order.id, 'PAYMENT_CONFIRMED', tx);
        await transitionOrder(order.id, 'TOKEN_DISTRIBUTION_PENDING', tx);
      });

      await notifyUser(order.userId, 'PAYMENT_CONFIRMED', {
        orderNumber: order.orderNumber,
        amount: event.data.paidAmount,
      });

      await enqueueDistribution(order.id);
      logger.info({ orderNumber: order.orderNumber }, 'zeno checkout completed — distribution enqueued');
      break;
    }

    case 'checkout.expired': {
      if (order.status !== 'PAYMENT_PENDING') break;
      await transitionOrder(order.id, 'PAYMENT_EXPIRED');
      await notifyUser(order.userId, 'ORDER_EXPIRED', { orderNumber: order.orderNumber });
      break;
    }

    case 'checkout.partially_paid': {
      if (order.status !== 'PAYMENT_PENDING') break;
      await prisma.order.update({
        where: { id: order.id },
        data: { zenoPaidAmount: new Prisma.Decimal(event.data.paidAmount) },
      });
      // Per Zeno's docs, the partial funds are already credited to the
      // store's Zeno balance — this does NOT get auto-refunded on our end.
      // Route to manual review so an admin decides: top up the remainder,
      // partially fulfill, or refund via the Zeno dashboard.
      await transitionOrder(order.id, 'PAYMENT_UNDERPAID');
      await transitionOrder(order.id, 'MANUAL_REVIEW');
      await notifyUser(order.userId, 'MANUAL_REVIEW', { orderNumber: order.orderNumber });
      logger.warn(
        { orderNumber: order.orderNumber, paid: event.data.paidAmount, expected: order.expectedUsdtAmount.toString() },
        'zeno checkout partially paid — routed to manual review'
      );
      break;
    }
  }
}
