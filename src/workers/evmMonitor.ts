import { NetworkType } from '@prisma/client';
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { EvmUsdtScanner } from '../services/chain/evmScanner';
import { processDetectedTransfer, checkConfirmationsAndAdvance } from '../services/paymentVerificationService';

/**
 * Polls an EVM chain (BSC or Ethereum) for USDT transfers into the
 * configured payment address, and advances any orders already sitting in
 * CONFIRMING as new blocks land.
 */
export async function runEvmMonitorCycle(network: NetworkType, rpcUrl: string) {
  const networkConfig = await prisma.network.findUnique({ where: { id: network } });
  if (!networkConfig || !networkConfig.isEnabled) return;

  const paymentAddress = await prisma.paymentAddress.findUnique({ where: { network } });
  if (!paymentAddress || !paymentAddress.isActive) return;

  const scanner = new EvmUsdtScanner(rpcUrl, networkConfig.usdtContractAddress);

  const settingKey = `last_scanned_block_${network}`;
  const setting = await prisma.systemSetting.findUnique({ where: { key: settingKey } });
  const currentBlock = await scanner.getCurrentBlock();
  const fromBlock = setting ? Number(setting.value) + 1 : currentBlock - 500; // bootstrap window on first run

  if (fromBlock > currentBlock) return;

  try {
    const transfers = await scanner.scanTransfersTo(paymentAddress.address, fromBlock, currentBlock);

    for (const transfer of transfers) {
      await processDetectedTransfer(network, transfer, networkConfig.usdtContractAddress, networkConfig.requiredConfirmations);
    }

    await prisma.systemSetting.upsert({
      where: { key: settingKey },
      update: { value: currentBlock },
      create: { key: settingKey, value: currentBlock },
    });
  } catch (err) {
    logger.error({ network, err }, 'evm monitor cycle failed');
    return; // don't advance the checkpoint on failure — retry same range next cycle
  }

  // Re-check confirmation depth for orders already awaiting confirmation.
  const confirmingOrders = await prisma.order.findMany({ where: { network, status: 'CONFIRMING' } });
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
