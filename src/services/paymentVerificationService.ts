import { NetworkType, Prisma } from '@prisma/client';
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { transitionOrder } from './orderService';
import type { DetectedTransfer } from './chain/evmScanner';
import { notifyUser } from './notificationService';
import { enqueueDistribution } from './tokenDistributionService';

const AMOUNT_TOLERANCE = new Prisma.Decimal('0.000001'); // dust tolerance for float/rounding noise

/**
 * Records a raw on-chain transfer into the immutable ledger table.
 * The unique constraint on (network, txHash) is what actually prevents
 * double-crediting — this call is safe to run repeatedly / concurrently.
 */
async function recordRawTransaction(network: NetworkType, transfer: DetectedTransfer, tokenContract: string) {
  try {
    return await prisma.blockchainTransaction.create({
      data: {
        network,
        txHash: transfer.txHash,
        fromAddress: transfer.from,
        toAddress: transfer.to,
        tokenContract,
        amount: new Prisma.Decimal(transfer.amount),
        blockNumber: BigInt(transfer.blockNumber || 0),
        confirmations: transfer.confirmations,
      },
    });
  } catch (err) {
    // Unique constraint violation => we've already seen this tx. That's
    // expected on every re-poll of an overlapping block range, not an error.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      return null;
    }
    throw err;
  }
}

/**
 * Given a freshly detected transfer, find the single open order it should
 * be matched against: same network, same receiving address, amount within
 * tolerance, order still in PAYMENT_PENDING and not expired.
 *
 * If more than one order matches by address alone, amount is the
 * disambiguator; if still ambiguous, we do NOT guess — we send to manual
 * review rather than risk crediting the wrong buyer.
 */
async function matchOrderForTransfer(network: NetworkType, transfer: DetectedTransfer) {
  const candidates = await prisma.order.findMany({
    where: {
      network,
      paymentAddress: transfer.to,
      status: 'PAYMENT_PENDING',
      expiresAt: { gt: new Date() },
    },
  });

  if (candidates.length === 0) return { order: null, reason: 'NO_OPEN_ORDER' as const };

  const amount = new Prisma.Decimal(transfer.amount);
  const exact = candidates.filter((o) => o.expectedUsdtAmount.sub(amount).abs().lte(AMOUNT_TOLERANCE));

  if (exact.length === 1) return { order: exact[0], reason: 'EXACT_MATCH' as const };
  if (exact.length > 1) return { order: null, reason: 'AMBIGUOUS' as const };

  // No exact match — if exactly one pending order on this address, treat as
  // that order but flag under/overpayment; otherwise ambiguous.
  if (candidates.length === 1) return { order: candidates[0], reason: 'AMOUNT_MISMATCH' as const };
  return { order: null, reason: 'AMBIGUOUS' as const };
}

export async function processDetectedTransfer(
  network: NetworkType,
  transfer: DetectedTransfer,
  tokenContract: string,
  requiredConfirmations: number
) {
  const rawTx = await recordRawTransaction(network, transfer, tokenContract);
  if (!rawTx) return; // already processed — idempotent no-op

  const { order, reason } = await matchOrderForTransfer(network, transfer);

  if (!order) {
    logger.warn({ txHash: transfer.txHash, reason }, 'unmatched incoming transfer — flagged for manual review');
    // Still worth a support-visible record even with no user to notify.
    return;
  }

  await prisma.$transaction(async (tx) => {
    // Guard against a payment record already existing for this order
    // (e.g. a re-scan racing with a previous poll).
    const existingPayment = await tx.payment.findUnique({ where: { orderId: order.id } });
    if (existingPayment) return;

    await tx.payment.create({
      data: {
        orderId: order.id,
        network,
        txHash: transfer.txHash,
        fromAddress: transfer.from,
        toAddress: transfer.to,
        tokenContract,
        amount: new Prisma.Decimal(transfer.amount),
        confirmations: transfer.confirmations,
      },
    });

    await transitionOrder(order.id, 'PAYMENT_DETECTED', tx);
    await transitionOrder(order.id, 'CONFIRMING', tx);
  });

  await notifyUser(order.userId, 'PAYMENT_DETECTED', {
    orderNumber: order.orderNumber,
    amount: transfer.amount,
    network,
  });

  if (reason === 'AMOUNT_MISMATCH') {
    const amount = new Prisma.Decimal(transfer.amount);
    const status = amount.lt(order.expectedUsdtAmount) ? 'PAYMENT_UNDERPAID' : 'PAYMENT_OVERPAID';
    await transitionOrder(order.id, status);
    logger.warn({ orderNumber: order.orderNumber, status }, 'payment amount mismatch — awaiting admin rules');
    return;
  }

  await checkConfirmationsAndAdvance(order.id, requiredConfirmations);
}

/**
 * Re-checks confirmation depth for an order's payment and advances it to
 * PAYMENT_CONFIRMED once the network's required confirmation count is met.
 * Called both immediately after detection and on each subsequent poll cycle
 * for orders sitting in CONFIRMING.
 */
export async function checkConfirmationsAndAdvance(orderId: bigint, requiredConfirmations: number) {
  const order = await prisma.order.findUniqueOrThrow({
    where: { id: orderId },
    include: { payment: true },
  });

  if (order.status !== 'CONFIRMING' || !order.payment) return;
  if (order.payment.confirmations < requiredConfirmations) return;

  await prisma.$transaction(async (tx) => {
    await tx.payment.update({
      where: { orderId: order.id },
      data: { confirmedAt: new Date() },
    });
    await transitionOrder(order.id, 'PAYMENT_CONFIRMED', tx);
    await transitionOrder(order.id, 'TOKEN_DISTRIBUTION_PENDING', tx);
  });

  await notifyUser(order.userId, 'PAYMENT_CONFIRMED', {
    orderNumber: order.orderNumber,
    amount: order.payment.amount.toString(),
  });

  await enqueueDistribution(order.id);
}
