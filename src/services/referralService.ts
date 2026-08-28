import { Prisma } from '@prisma/client';
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';

/**
 * Called after an order reaches COMPLETED. Referral rewards are only ever
 * granted for real, fully completed purchases — never for pending or
 * unverified payments.
 */
export async function grantReferralRewardIfEligible(orderId: bigint) {
  const order = await prisma.order.findUniqueOrThrow({
    where: { id: orderId },
    include: { user: true },
  });

  if (order.status !== 'COMPLETED') return;
  if (!order.user.referredById) return;

  const settings = await prisma.referralSettings.findUnique({ where: { id: 1 } });
  if (!settings || !settings.isEnabled) return;
  if (order.expectedUsdtAmount.lt(settings.minQualifyingUsdt)) return;

  const alreadyRewarded = await prisma.referralReward.findUnique({ where: { orderId } });
  if (alreadyRewarded) return;

  let reward = settings.fixedReward;
  if (settings.percentageReward.gt(0)) {
    const pctReward = order.expectedCoinAmount.mul(settings.percentageReward).div(100);
    reward = reward.add(pctReward);
  }
  if (settings.maxRewardUsdt.gt(0) && reward.gt(settings.maxRewardUsdt)) {
    reward = settings.maxRewardUsdt;
  }

  await prisma.$transaction(async (tx) => {
    await tx.referralReward.create({
      data: {
        orderId,
        earnerId: order.user.referredById!,
        sourceUserId: order.userId,
        rewardCoin: reward,
      },
    });

    await tx.balance.upsert({
      where: { userId: order.user.referredById! },
      update: { totalCoin: { increment: reward } },
      create: { userId: order.user.referredById!, totalCoin: reward, totalUsdtPaid: new Prisma.Decimal(0) },
    });
  });

  logger.info({ orderId: orderId.toString(), reward: reward.toString() }, 'referral reward granted');
}
