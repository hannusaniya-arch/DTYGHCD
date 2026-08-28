import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { ethers } from 'ethers';

const prisma = new PrismaClient();

async function main() {
  await prisma.coinSettings.upsert({
    where: { id: 1 },
    update: {},
    create: {
      id: 1,
      coinName: 'My Coin',
      coinSymbol: 'COIN',
      decimals: 18,
      defaultRatePerUsdt: 10,
      minPurchaseUsdt: 1,
      maxPurchaseUsdt: 100000,
    },
  });

  await prisma.network.upsert({
    where: { id: 'BEP20' },
    update: {},
    create: {
      id: 'BEP20',
      displayName: 'BNB Smart Chain (BEP20)',
      usdtContractAddress: '0x55d398326f99059fF775485246999027B3197955',
      requiredConfirmations: 15,
      explorerTxUrlTemplate: 'https://bscscan.com/tx/{tx}',
      chainId: 56,
    },
  });

  await prisma.network.upsert({
    where: { id: 'ERC20' },
    update: {},
    create: {
      id: 'ERC20',
      displayName: 'Ethereum (ERC20)',
      usdtContractAddress: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
      requiredConfirmations: 12,
      explorerTxUrlTemplate: 'https://etherscan.io/tx/{tx}',
      chainId: 1,
    },
  });

  await prisma.network.upsert({
    where: { id: 'TRC20' },
    update: {},
    create: {
      id: 'TRC20',
      displayName: 'TRON (TRC20)',
      usdtContractAddress: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
      requiredConfirmations: 20,
      explorerTxUrlTemplate: 'https://tronscan.org/#/transaction/{tx}',
    },
  });

  // Placeholder payment addresses — MUST be replaced with real addresses
  // via the admin panel before going live. Left inactive on purpose.
  for (const network of ['BEP20', 'ERC20', 'TRC20'] as const) {
    await prisma.paymentAddress.upsert({
      where: { network },
      update: {},
      create: { network, address: '0x0000000000000000000000000000000000dEaD', isActive: false },
    });
  }

  await prisma.package.upsert({
    where: { id: 1 },
    update: {},
    create: {
      id: 1,
      name: 'Starter Package',
      emoji: '🥉',
      description: 'A small real purchase to try the platform.',
      priceUsdt: 1,
      coinAmount: 10,
      bonusCoinAmount: 0,
      isStarter: true,
      allowedNetworks: ['BEP20'],
      isActive: true,
      sortOrder: 0,
    },
  });

  await prisma.package.upsert({
    where: { id: 2 },
    update: {},
    create: {
      id: 2,
      name: 'Standard',
      emoji: '🥇',
      priceUsdt: 10,
      coinAmount: 100,
      allowedNetworks: ['BEP20'],
      isActive: true,
      sortOrder: 1,
    },
  });

  await prisma.referralSettings.upsert({
    where: { id: 1 },
    update: {},
    create: {
      id: 1,
      isEnabled: true,
      percentageReward: 5,
      fixedReward: 0,
      minQualifyingUsdt: 1,
      maxRewardUsdt: 1000,
    },
  });

  // If a distribution wallet key is already in the environment, wire up
  // BEP20 distribution automatically — you'll still need to fill in your
  // COIN's actual token contract address via the admin panel (or here).
  if (process.env.DISTRIBUTION_WALLET_PRIVATE_KEY) {
    const wallet = new ethers.Wallet(process.env.DISTRIBUTION_WALLET_PRIVATE_KEY);
    await prisma.tokenDistributionConfig.upsert({
      where: { network: 'BEP20' },
      update: { distributionWalletAddress: wallet.address },
      create: {
        network: 'BEP20',
        tokenContractAddress: process.env.COIN_TOKEN_CONTRACT_ADDRESS || '0x0000000000000000000000000000000000dEaD',
        distributionWalletAddress: wallet.address,
        kmsKeyReference: 'env-key',
        isEnabled: Boolean(process.env.COIN_TOKEN_CONTRACT_ADDRESS),
      },
    });
    // eslint-disable-next-line no-console
    console.log(`BEP20 distribution wallet: ${wallet.address}${process.env.COIN_TOKEN_CONTRACT_ADDRESS ? '' : ' — set COIN_TOKEN_CONTRACT_ADDRESS (or edit it in the admin panel) before it will actually send tokens.'}`);
  }

  const adminEmail = process.env.SEED_ADMIN_EMAIL || 'admin@example.com';
  const adminPassword = process.env.SEED_ADMIN_PASSWORD || 'ChangeMe123!';
  const passwordHash = await bcrypt.hash(adminPassword, 12);

  await prisma.adminUser.upsert({
    where: { email: adminEmail },
    update: {},
    create: { email: adminEmail, passwordHash, role: 'SUPER_ADMIN' },
  });

  // eslint-disable-next-line no-console
  console.log(`Seeded. Default admin: ${adminEmail} / ${adminPassword} — CHANGE THIS PASSWORD IMMEDIATELY.`);
}

main()
  .catch((err) => {
    // eslint-disable-next-line no-console
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
