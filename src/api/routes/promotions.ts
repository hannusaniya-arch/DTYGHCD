import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../db/prisma';
import { requireAuth, requireRole, AuthedRequest } from '../middleware/auth';
import { logAdminAction } from '../middleware/audit';
import { generateCouponCode } from '../../utils/ids';

export const promotionsRouter = Router();
promotionsRouter.use(requireAuth);

// ---- Coupons ----

const couponSchema = z.object({
  code: z.string().min(3).optional(),
  discountPercent: z.number().min(0).max(100).optional(),
  bonusCoinAmount: z.number().nonnegative().default(0),
  minPurchaseUsdt: z.number().positive().optional(),
  maxUsageTotal: z.number().int().positive().optional(),
  maxUsagePerUser: z.number().int().positive().default(1),
  isActive: z.boolean().default(true),
  expiresAt: z.string().datetime().optional(),
});

promotionsRouter.get('/coupons', async (_req, res) => {
  res.json(await prisma.coupon.findMany({ orderBy: { createdAt: 'desc' } }));
});

promotionsRouter.post('/coupons', requireRole('SUPER_ADMIN', 'ADMIN'), async (req: AuthedRequest, res) => {
  const parsed = couponSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const created = await prisma.coupon.create({
    data: {
      ...parsed.data,
      code: parsed.data.code?.toUpperCase() ?? generateCouponCode(),
      expiresAt: parsed.data.expiresAt ? new Date(parsed.data.expiresAt) : undefined,
    },
  });
  await logAdminAction(req.admin!.id, 'CREATE_COUPON', { entityId: created.code });
  res.status(201).json(created);
});

promotionsRouter.put('/coupons/:id', requireRole('SUPER_ADMIN', 'ADMIN'), async (req: AuthedRequest, res) => {
  const parsed = couponSchema.partial().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const updated = await prisma.coupon.update({
    where: { id: Number(req.params.id) },
    data: {
      ...parsed.data,
      code: parsed.data.code?.toUpperCase(),
      expiresAt: parsed.data.expiresAt ? new Date(parsed.data.expiresAt) : undefined,
    },
  });
  await logAdminAction(req.admin!.id, 'UPDATE_COUPON', { entityId: req.params.id });
  res.json(updated);
});

// ---- Referral settings ----

const referralSettingsSchema = z.object({
  isEnabled: z.boolean(),
  percentageReward: z.number().min(0).max(100),
  fixedReward: z.number().nonnegative(),
  minQualifyingUsdt: z.number().nonnegative(),
  maxRewardUsdt: z.number().nonnegative(),
});

promotionsRouter.get('/referral-settings', async (_req, res) => {
  res.json(await prisma.referralSettings.findUnique({ where: { id: 1 } }));
});

promotionsRouter.put('/referral-settings', requireRole('SUPER_ADMIN', 'ADMIN'), async (req: AuthedRequest, res) => {
  const parsed = referralSettingsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const updated = await prisma.referralSettings.upsert({
    where: { id: 1 },
    update: parsed.data,
    create: { id: 1, ...parsed.data },
  });
  await logAdminAction(req.admin!.id, 'UPDATE_REFERRAL_SETTINGS');
  res.json(updated);
});
