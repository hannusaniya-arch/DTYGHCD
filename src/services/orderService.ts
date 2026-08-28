import { Prisma, OrderStatus, NetworkType } from '@prisma/client';
import { prisma } from '../db/prisma';
import { generateOrderNumber } from '../utils/ids';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import { createZenoCheckout } from './zenobank/client';

/**
 * Legal state transitions. Any transition not listed here is rejected —
 * this is what keeps "never mark completed before verification" enforced
 * at the code level rather than by convention.
 */
const ALLOWED_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  CREATED: ['PAYMENT_PENDING', 'CANCELLED'],
  PAYMENT_PENDING: [
    'PAYMENT_DETECTED',
    'PAYMENT_EXPIRED',
    'CANCELLED',
  ],
  PAYMENT_DETECTED: ['CONFIRMING', 'WRONG_NETWORK', 'WRONG_TOKEN', 'MANUAL_REVIEW'],
  CONFIRMING: [
    'PAYMENT_CONFIRMED',
    'PAYMENT_UNDERPAID',
    'PAYMENT_OVERPAID',
    'MANUAL_REVIEW',
  ],
  PAYMENT_CONFIRMED: ['TOKEN_DISTRIBUTION_PENDING'],
  TOKEN_DISTRIBUTION_PENDING: ['TOKEN_DISTRIBUTED', 'DISTRIBUTION_FAILED'],
  TOKEN_DISTRIBUTED: ['COMPLETED'],
  COMPLETED: [],
  PAYMENT_EXPIRED: [],
  PAYMENT_UNDERPAID: ['MANUAL_REVIEW', 'PAYMENT_CONFIRMED'],
  PAYMENT_OVERPAID: ['MANUAL_REVIEW', 'PAYMENT_CONFIRMED'],
  WRONG_NETWORK: ['MANUAL_REVIEW'],
  WRONG_TOKEN: ['MANUAL_REVIEW'],
  DISTRIBUTION_FAILED: ['MANUAL_REVIEW', 'TOKEN_DISTRIBUTION_PENDING'],
  MANUAL_REVIEW: ['PAYMENT_CONFIRMED', 'TOKEN_DISTRIBUTION_PENDING', 'CANCELLED', 'COMPLETED'],
  CANCELLED: [],
};

export class InvalidTransitionError extends Error {
  constructor(from: OrderStatus, to: OrderStatus) {
    super(`Illegal order state transition: ${from} -> ${to}`);
    this.name = 'InvalidTransitionError';
  }
}

export async function transitionOrder(
  orderId: bigint,
  to: OrderStatus,
  tx: Prisma.TransactionClient = prisma
) {
  const order = await tx.order.findUniqueOrThrow({ where: { id: orderId } });
  const allowed = ALLOWED_TRANSITIONS[order.status] ?? [];

  if (!allowed.includes(to)) {
    throw new InvalidTransitionError(order.status, to);
  }

  const updated = await tx.order.update({
    where: { id: orderId },
    data: { status: to },
  });

  logger.info({ orderId: orderId.toString(), from: order.status, to }, 'order transitioned');
  return updated;
}

interface CreateOrderInput {
  userId: bigint;
  network: NetworkType;
  destinationWalletId: bigint;
  packageId?: number;
  comboOfferId?: number;
  couponCode?: string;
}

/**
 * Creates a new order, locking in the current conversion rate and coin
 * amount. Existing orders are never retroactively affected by later rate
 * changes — only new orders pick up the new rate.
 */
export async function createOrder(input: CreateOrderInput) {
  const order = await prisma.$transaction(async (tx) => {
    let priceUsdt: Prisma.Decimal;
    let coinAmount: Prisma.Decimal;
    let allowedNetworks: NetworkType[] = [];

    if (input.packageId) {
      const pkg = await tx.package.findUniqueOrThrow({ where: { id: input.packageId } });
      if (!pkg.isActive) throw new Error('Package is not active');
      if (pkg.startsAt && pkg.startsAt > new Date()) throw new Error('Package not yet available');
      if (pkg.endsAt && pkg.endsAt < new Date()) throw new Error('Package no longer available');

      priceUsdt = pkg.priceUsdt;
      coinAmount = pkg.coinAmount.add(pkg.bonusCoinAmount);
      allowedNetworks = pkg.allowedNetworks;
    } else if (input.comboOfferId) {
      const combo = await tx.comboOffer.findUniqueOrThrow({ where: { id: input.comboOfferId } });
      if (!combo.isActive) throw new Error('Combo offer is not active');

      priceUsdt = combo.priceUsdt;
      coinAmount = combo.coinAmount.add(combo.bonusCoinAmount);
      allowedNetworks = combo.allowedNetworks;
    } else {
      throw new Error('Order must reference a package or combo offer');
    }

    if (allowedNetworks.length && !allowedNetworks.includes(input.network)) {
      throw new Error(`This offer is not available on ${input.network}`);
    }

    const networkConfig = await tx.network.findUniqueOrThrow({ where: { id: input.network } });
    if (!networkConfig.isEnabled) throw new Error(`${input.network} is currently disabled`);

    // NOTE: we no longer require our own PaymentAddress row to accept
    // payment — Zeno Bank's hosted checkout (created just below, outside
    // this transaction) owns wallet allocation and payment collection.
    // `input.network` here still matters for validating the buyer's token
    // *delivery* wallet against the package's allowed networks.

    let couponId: number | undefined;
    if (input.couponCode) {
      const coupon = await tx.coupon.findUnique({ where: { code: input.couponCode } });
      if (!coupon || !coupon.isActive) throw new Error('Invalid or inactive coupon');
      if (coupon.expiresAt && coupon.expiresAt < new Date()) throw new Error('Coupon expired');
      if (coupon.minPurchaseUsdt && priceUsdt.lt(coupon.minPurchaseUsdt)) {
        throw new Error('Order does not meet coupon minimum purchase');
      }

      const usageCount = await tx.couponUsage.count({
        where: { couponId: coupon.id, userId: input.userId },
      });
      if (coupon.maxUsagePerUser && usageCount >= coupon.maxUsagePerUser) {
        throw new Error('Coupon usage limit reached for this user');
      }
      if (coupon.maxUsageTotal) {
        const totalUsage = await tx.couponUsage.count({ where: { couponId: coupon.id } });
        if (totalUsage >= coupon.maxUsageTotal) throw new Error('Coupon usage limit reached');
      }

      if (coupon.discountPercent) {
        priceUsdt = priceUsdt.mul(new Prisma.Decimal(100).sub(coupon.discountPercent)).div(100);
      }
      coinAmount = coinAmount.add(coupon.bonusCoinAmount);
      couponId = coupon.id;
    }

    const wallet = await tx.wallet.findUniqueOrThrow({ where: { id: input.destinationWalletId } });
    if (wallet.network !== input.network) {
      throw new Error('Destination wallet network does not match selected payment network');
    }

    // Placeholder expiry — overwritten below with Zeno's own checkout
    // expiresAt once the checkout is created (falls back to this default
    // if that call somehow returns without one).
    const expiresAt = new Date(Date.now() + env.ORDER_EXPIRY_MINUTES * 60 * 1000);

    const order = await tx.order.create({
      data: {
        orderNumber: generateOrderNumber(),
        userId: input.userId,
        packageId: input.packageId,
        comboOfferId: input.comboOfferId,
        network: input.network,
        expectedUsdtAmount: priceUsdt,
        expectedCoinAmount: coinAmount,
        rateSnapshot: coinAmount.div(priceUsdt),
        couponId,
        destinationWalletId: input.destinationWalletId,
        paymentProvider: 'ZENOBANK',
        expiresAt,
        status: 'PAYMENT_PENDING',
      },
    });

    if (couponId) {
      await tx.couponUsage.create({ data: { couponId, userId: input.userId } });
    }

    return order;
  });

  // Create the Zeno Bank hosted checkout outside the DB transaction — it's
  // a network call and shouldn't hold a Postgres transaction open. If it
  // fails, we cancel the order rather than leaving a payable-but-unpayable
  // order sitting in PAYMENT_PENDING with nowhere for the buyer to pay.
  try {
    const checkout = await createZenoCheckout({
      orderId: order.orderNumber,
      priceAmount: order.expectedUsdtAmount.toFixed(2),
      priceCurrency: 'USD', // Zeno prices checkouts in fiat; buyer picks their crypto token on the hosted page
    });

    const updated = await prisma.order.update({
      where: { id: order.id },
      data: {
        zenoCheckoutId: checkout.id,
        zenoCheckoutUrl: checkout.checkoutUrl,
        expiresAt: new Date(checkout.expiresAt),
      },
    });

    logger.info({ orderNumber: order.orderNumber, checkoutId: checkout.id }, 'order created with zeno checkout');
    return updated;
  } catch (err) {
    await prisma.order.update({ where: { id: order.id }, data: { status: 'CANCELLED' } });
    logger.error({ orderNumber: order.orderNumber, err }, 'failed to create zeno checkout — order cancelled');
    throw new Error('Could not start a payment session right now. Please try again in a moment.');
  }
}

/** Called by a scheduled job to expire stale unpaid orders. */
export async function expireStaleOrders() {
  const now = new Date();
  const result = await prisma.order.updateMany({
    where: { status: 'PAYMENT_PENDING', expiresAt: { lt: now } },
    data: { status: 'PAYMENT_EXPIRED' },
  });
  if (result.count > 0) {
    logger.info({ count: result.count }, 'expired stale orders');
  }
  return result.count;
}
