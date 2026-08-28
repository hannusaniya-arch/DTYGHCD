import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../db/prisma';
import { requireAuth, requireRole, AuthedRequest } from '../middleware/auth';
import { logAdminAction } from '../middleware/audit';
import { isValidAddressForNetwork } from '../../utils/addressValidation';

export const settingsRouter = Router();
settingsRouter.use(requireAuth);

// ---- Coin settings (global rate, min/max purchase, branding) ----

settingsRouter.get('/coin', async (_req, res) => {
  const settings = await prisma.coinSettings.findUnique({ where: { id: 1 } });
  res.json(settings);
});

const coinSettingsSchema = z.object({
  coinName: z.string().min(1),
  coinSymbol: z.string().min(1),
  logoUrl: z.string().url().optional(),
  decimals: z.number().int().min(0).max(36),
  defaultRatePerUsdt: z.number().positive(),
  minPurchaseUsdt: z.number().positive(),
  maxPurchaseUsdt: z.number().positive(),
});

settingsRouter.put('/coin', requireRole('SUPER_ADMIN', 'ADMIN'), async (req: AuthedRequest, res) => {
  const parsed = coinSettingsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  // Important: this only affects NEW orders. Existing orders keep their
  // rateSnapshot captured at creation time (see orderService.createOrder).
  const updated = await prisma.coinSettings.upsert({
    where: { id: 1 },
    update: parsed.data,
    create: { id: 1, ...parsed.data },
  });

  await logAdminAction(req.admin!.id, 'UPDATE_COIN_SETTINGS', { metadata: parsed.data });
  res.json(updated);
});

// ---- Networks ----

settingsRouter.get('/networks', async (_req, res) => {
  res.json(await prisma.network.findMany());
});

settingsRouter.put('/networks/:id', requireRole('SUPER_ADMIN', 'ADMIN'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    displayName: z.string().optional(),
    isEnabled: z.boolean().optional(),
    usdtContractAddress: z.string().optional(),
    requiredConfirmations: z.number().int().positive().optional(),
    rpcUrl: z.string().optional(),
    explorerTxUrlTemplate: z.string().optional(),
    chainId: z.number().int().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const updated = await prisma.network.update({
    where: { id: req.params.id as any },
    data: parsed.data,
  });
  await logAdminAction(req.admin!.id, 'UPDATE_NETWORK', { entityId: req.params.id, metadata: parsed.data });
  res.json(updated);
});

// ---- Payment addresses (never expose private keys — addresses only) ----

settingsRouter.get('/payment-addresses', async (_req, res) => {
  res.json(await prisma.paymentAddress.findMany());
});

settingsRouter.put('/payment-addresses/:network', requireRole('SUPER_ADMIN'), async (req: AuthedRequest, res) => {
  const schema = z.object({ address: z.string().min(10), isActive: z.boolean().optional() });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const network = req.params.network as any;

  // Validate the address format matches the target network before allowing
  // it to be saved — a mismatched address here would misdirect real funds.
  if (!isValidAddressForNetwork(parsed.data.address, network)) {
    return res.status(400).json({ error: `Address is not a valid ${network} address` });
  }

  const updated = await prisma.paymentAddress.upsert({
    where: { network },
    update: parsed.data,
    create: { network, address: parsed.data.address, isActive: parsed.data.isActive ?? true },
  });

  await logAdminAction(req.admin!.id, 'UPDATE_PAYMENT_ADDRESS', { entityId: network, metadata: { address: parsed.data.address } });
  res.json(updated);
});

// ---- Token distribution config (private keys never touch this API — only KMS references) ----

settingsRouter.get('/distribution-config', requireRole('SUPER_ADMIN'), async (_req, res) => {
  const configs = await prisma.tokenDistributionConfig.findMany();
  // kmsKeyReference is a pointer, not a secret, but we still avoid echoing
  // it back verbatim in list views as a defense-in-depth habit.
  res.json(configs.map((c) => ({ ...c, kmsKeyReference: c.kmsKeyReference ? '••• configured •••' : null })));
});

settingsRouter.put('/distribution-config/:network', requireRole('SUPER_ADMIN'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    tokenContractAddress: z.string().min(10),
    distributionWalletAddress: z.string().min(10),
    kmsKeyReference: z.string().min(1),
    gasReserveMinimum: z.number().nonnegative().optional(),
    isEnabled: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const network = req.params.network as any;
  const updated = await prisma.tokenDistributionConfig.upsert({
    where: { network },
    update: parsed.data,
    create: { network, ...parsed.data },
  });

  await logAdminAction(req.admin!.id, 'UPDATE_DISTRIBUTION_CONFIG', { entityId: network });
  res.json({ ...updated, kmsKeyReference: '••• configured •••' });
});
