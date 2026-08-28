import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { TronUsdtScanner } from '../services/chain/tronScanner';
import { processDetectedTransfer, checkConfirmationsAndAdvance } from '../services/paymentVerificationService';
import { env } from '../config/env';

export async function runTronMonitorCycle() {
  const networkConfig = await prisma.network.findUnique({ where: { id: 'TRC20' } });
  if (!networkConfig || !networkConfig.isEnabled) return;

  const paymentAddress = await prisma.paymentAddress.findUnique({ where: { network: 'TRC20' } });
  if (!paymentAddress || !paymentAddress.isActive) return;

  const scanner = new TronUsdtScanner(env.TRON_FULL_NODE, networkConfig.usdtContractAddress, env.TRONGRID_API_KEY);

  const settingKey = 'last_scanned_ts_TRC20';
  const setting = await prisma.systemSetting.findUnique({ where: { key: settingKey } });
  const minTimestampMs = setting ? Number(setting.value) : Date.now() - 30 * 60_000; // 30 min bootstrap window

  try {
    const transfers = await scanner.scanTransfersTo(paymentAddress.address, minTimestampMs);

    for (const transfer of transfers) {
      const confirmations = await scanner.getConfirmations(transfer.txHash);
      await processDetectedTransfer(
        'TRC20',
        { ...transfer, confirmations },
        networkConfig.usdtContractAddress,
        networkConfig.requiredConfirmations
      );
    }

    await prisma.systemSetting.upsert({
      where: { key: settingKey },
      update: { value: Date.now() },
      create: { key: settingKey, value: Date.now() },
    });
  } catch (err) {
    logger.error({ network: 'TRC20', err }, 'tron monitor cycle failed');
    return;
  }

  const confirmingOrders = await prisma.order.findMany({ where: { network: 'TRC20', status: 'CONFIRMING' } });
  for (const order of confirmingOrders) {
    const payment = await prisma.payment.findUnique({ where: { orderId: order.id } });
    if (!payment) continue;
    const confirmations = await scanner.getConfirmations(payment.txHash);
    if (confirmations !== payment.confirmations) {
      await prisma.payment.update({ where: { orderId: order.id }, data: { confirmations } });
    }
    await checkConfirmationsAndAdvance(order.id, networkConfig.requiredConfirmations);
  }
}
