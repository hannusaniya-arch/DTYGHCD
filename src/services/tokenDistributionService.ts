import { ethers } from 'ethers';
import { Prisma } from '@prisma/client';
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { transitionOrder } from './orderService';
import { notifyUser } from './notificationService';
import { env } from '../config/env';
import { grantReferralRewardIfEligible } from './referralService';

const ERC20_ABI = ['function transfer(address to, uint256 amount) returns (bool)', 'function decimals() view returns (uint8)'];

/**
 * Abstraction over "sign and broadcast a token transfer".
 *
 * Default path — 'env-key': signs with a single hot wallet's private key
 * read straight from server environment (DISTRIBUTION_WALLET_PRIVATE_KEY),
 * never from the database. This is what makes distribution fully automatic
 * out of the box for a single-network (BEP20) deployment — no KMS account
 * needed to get running.
 *
 * Custody tradeoff to be aware of: this key can move funds the moment the
 * process has it in memory. Keep this wallet funded with only what you
 * need for near-term distributions, rotate it periodically, and source
 * DISTRIBUTION_WALLET_PRIVATE_KEY from your platform's secrets manager
 * (not a committed .env) once you're live. For higher-volume/production
 * setups, switch KMS_PROVIDER to aws-kms/gcp-kms/vault and implement that
 * branch below — the interface (`ethers.Signer`) stays the same either way.
 */
interface DistributionResult {
  txHash: string;
}

async function getEvmSigner(rpcUrl: string): Promise<ethers.Signer> {
  const provider = new ethers.JsonRpcProvider(rpcUrl);

  if (env.KMS_PROVIDER === 'env-key') {
    if (!env.DISTRIBUTION_WALLET_PRIVATE_KEY) {
      throw new Error(
        'DISTRIBUTION_WALLET_PRIVATE_KEY is not set. Set it in your environment (workers service) before distribution can run.'
      );
    }
    return new ethers.Wallet(env.DISTRIBUTION_WALLET_PRIVATE_KEY, provider);
  }

  if (env.KMS_PROVIDER === 'local-dev-only') {
    if (!env.LOCAL_DEV_SIGNER_PRIVATE_KEY) {
      throw new Error('LOCAL_DEV_SIGNER_PRIVATE_KEY not set for local-dev-only signer');
    }
    return new ethers.Wallet(env.LOCAL_DEV_SIGNER_PRIVATE_KEY, provider);
  }

  // aws-kms / gcp-kms / vault: integrate your KMS SDK here, e.g.
  //   const signer = new AwsKmsSigner(env.DISTRIBUTION_SIGNER_KEY_REF, provider)
  // This repo intentionally doesn't bundle a specific cloud vendor's SDK.
  throw new Error(
    `KMS provider "${env.KMS_PROVIDER}" is not wired up. Implement getEvmSigner() for your key-management backend before enabling it.`
  );
}

async function distributeEvm(
  rpcUrl: string,
  tokenContract: string,
  toAddress: string,
  amount: Prisma.Decimal
): Promise<DistributionResult> {
  const signer = await getEvmSigner(rpcUrl);
  const contract = new ethers.Contract(tokenContract, ERC20_ABI, signer);
  const decimals: number = await contract.decimals();
  const value = ethers.parseUnits(amount.toString(), decimals);

  const tx = await contract.transfer(toAddress, value);
  await tx.wait(1);
  return { txHash: tx.hash };
}

async function distributeTron(toAddress: string, amount: Prisma.Decimal): Promise<DistributionResult> {
  // Not wired up — this deployment delivers COIN on BEP20 only (see
  // DELIVERY_NETWORK in src/bot/handlers/purchase.ts). Left in place in
  // case you re-enable TRC20 delivery later.
  throw new Error('TRON distribution is not enabled for this deployment (BEP20-only).');
}

/** Marks an order ready for the distribution worker to pick up. Actual
 * broadcast happens in the worker loop (see workers/distributionWorker.ts)
 * so that RPC failures retry independently of the request/response cycle
 * that confirmed the payment.
 *
 * IMPORTANT: the caller is responsible for first transitioning the order
 * itself into TOKEN_DISTRIBUTION_PENDING (see orderService.transitionOrder)
 * *before* calling this. If the order is left in some other status (e.g.
 * still MANUAL_REVIEW), processPendingDistribution() will broadcast the
 * on-chain transfer successfully but then fail to record it — because its
 * own transitionOrder(..., 'TOKEN_DISTRIBUTED') call gets rejected by the
 * state machine and rolls back the DB transaction, leaving the
 * TokenDistribution row looking un-sent and eligible for a retry that
 * would send the tokens a second time. Every call site in this codebase
 * transitions the order first — keep it that way if you add a new one. */
export async function enqueueDistribution(orderId: bigint) {
  const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, include: { destinationWallet: true } });

  // Reset on re-enqueue (e.g. an admin retrying a previously failed
  // distribution) — otherwise a stale DISTRIBUTION_FAILED/attempts-maxed
  // row just gets skipped by the worker's polling query forever.
  await prisma.tokenDistribution.upsert({
    where: { orderId },
    update: { status: 'TOKEN_DISTRIBUTION_PENDING', attempts: 0, lastError: null },
    create: {
      orderId,
      network: order.network,
      fromAddress: 'pending', // filled in by config lookup at send time
      toAddress: order.destinationWallet.address,
      amount: order.expectedCoinAmount,
      status: 'TOKEN_DISTRIBUTION_PENDING',
    },
  });

  logger.info({ orderId: orderId.toString() }, 'distribution enqueued');
}

/** Attempts to broadcast a single pending distribution. Called by the
 * distribution worker's polling loop, not directly from request handlers. */
export async function processPendingDistribution(distributionId: bigint) {
  const dist = await prisma.tokenDistribution.findUniqueOrThrow({
    where: { id: distributionId },
    include: { order: true },
  });

  if (dist.status !== 'TOKEN_DISTRIBUTION_PENDING') return;

  const config = await prisma.tokenDistributionConfig.findUniqueOrThrow({
    where: { network: dist.network },
  });
  if (!config.isEnabled) {
    logger.warn({ network: dist.network }, 'distribution config disabled — skipping');
    return;
  }

  try {
    let result: DistributionResult;

    if (dist.network === 'BEP20') {
      result = await distributeEvm(env.BSC_RPC_URL, config.tokenContractAddress, dist.toAddress, dist.amount);
    } else if (dist.network === 'ERC20') {
      result = await distributeEvm(env.ETH_RPC_URL, config.tokenContractAddress, dist.toAddress, dist.amount);
    } else {
      result = await distributeTron(dist.toAddress, dist.amount);
    }

    await prisma.$transaction(async (tx) => {
      await tx.tokenDistribution.update({
        where: { id: dist.id },
        data: {
          txHash: result.txHash,
          fromAddress: config.distributionWalletAddress,
          status: 'TOKEN_DISTRIBUTED',
          completedAt: new Date(),
          attempts: { increment: 1 },
        },
      });
      await transitionOrder(dist.orderId, 'TOKEN_DISTRIBUTED', tx);
      await transitionOrder(dist.orderId, 'COMPLETED', tx);

      await tx.balance.upsert({
        where: { userId: dist.order.userId },
        update: { totalCoin: { increment: dist.amount }, totalUsdtPaid: { increment: dist.order.expectedUsdtAmount } },
        create: {
          userId: dist.order.userId,
          totalCoin: dist.amount,
          totalUsdtPaid: dist.order.expectedUsdtAmount,
        },
      });
    });

    await notifyUser(dist.order.userId, 'TOKEN_DELIVERED', {
      orderNumber: dist.order.orderNumber,
      amount: dist.amount.toString(),
      txHash: result.txHash,
    });

    await grantReferralRewardIfEligible(dist.orderId);

    logger.info({ orderId: dist.orderId.toString(), txHash: result.txHash }, 'token distributed');
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error({ orderId: dist.orderId.toString(), err: message }, 'distribution failed');

    await prisma.tokenDistribution.update({
      where: { id: dist.id },
      data: { attempts: { increment: 1 }, lastError: message },
    });

    // After repeated failures, stop retrying automatically and surface to
    // admins rather than silently looping forever.
    const updated = await prisma.tokenDistribution.findUniqueOrThrow({ where: { id: dist.id } });
    if (updated.attempts >= 5) {
      await prisma.$transaction(async (tx) => {
        await tx.tokenDistribution.update({ where: { id: dist.id }, data: { status: 'DISTRIBUTION_FAILED' } });
        await transitionOrder(dist.orderId, 'DISTRIBUTION_FAILED', tx);
        await transitionOrder(dist.orderId, 'MANUAL_REVIEW', tx);
      });
      await notifyUser(dist.order.userId, 'ORDER_FAILED', { orderNumber: dist.order.orderNumber });
    }
  }
}
