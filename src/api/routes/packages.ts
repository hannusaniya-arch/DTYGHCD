import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../db/prisma';
import { requireAuth, requireRole, AuthedRequest } from '../middleware/auth';
import { logAdminAction } from '../middleware/audit';

export const packagesRouter = Router();
packagesRouter.use(requireAuth);

const packageSchema = z.object({
  name: z.string().min(1),
  emoji: z.string().optional(),
  description: z.string().optional(),
  priceUsdt: z.number().positive(),
  coinAmount: z.number().positive(),
  bonusCoinAmount: z.number().nonnegative().default(0),
  isStarter: z.boolean().default(false),
  minPurchaseUsdt: z.number().positive().optional(),
  maxPurchaseUsdt: z.number().positive().optional(),
  allowedNetworks: z.array(z.enum(['BEP20', 'TRC20', 'ERC20'])).default([]),
  isActive: z.boolean().default(true),
  startsAt: z.string().datetime().optional(),
  endsAt: z.string().datetime().optional(),
  sortOrder: z.number().int().default(0),
});

packagesRouter.get('/', async (_req, res) => {
  res.json(await prisma.package.findMany({ orderBy: { sortOrder: 'asc' } }));
});

packagesRouter.post('/', requireRole('SUPER_ADMIN', 'ADMIN'), async (req: AuthedRequest, res) => {
  const parsed = packageSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const created = await prisma.package.create({
    data: {
      ...parsed.data,
      startsAt: parsed.data.startsAt ? new Date(parsed.data.startsAt) : undefined,
      endsAt: parsed.data.endsAt ? new Date(parsed.data.endsAt) : undefined,
    },
  });
  await logAdminAction(req.admin!.id, 'CREATE_PACKAGE', { entityId: String(created.id) });
  res.status(201).json(created);
});

packagesRouter.put('/:id', requireRole('SUPER_ADMIN', 'ADMIN'), async (req: AuthedRequest, res) => {
  const parsed = packageSchema.partial().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const updated = await prisma.package.update({
    where: { id: Number(req.params.id) },
    data: {
      ...parsed.data,
      startsAt: parsed.data.startsAt ? new Date(parsed.data.startsAt) : undefined,
      endsAt: parsed.data.endsAt ? new Date(parsed.data.endsAt) : undefined,
    },
  });
  await logAdminAction(req.admin!.id, 'UPDATE_PACKAGE', { entityId: req.params.id, metadata: parsed.data });
  res.json(updated);
});

packagesRouter.delete('/:id', requireRole('SUPER_ADMIN'), async (req: AuthedRequest, res) => {
  await prisma.package.update({ where: { id: Number(req.params.id) }, data: { isActive: false } });
  await logAdminAction(req.admin!.id, 'DEACTIVATE_PACKAGE', { entityId: req.params.id });
  res.status(204).send();
});

// ---- Combo offers ----

const comboSchema = z.object({
  name: z.string().min(1),
  priceUsdt: z.number().positive(),
  coinAmount: z.number().positive(),
  bonusCoinAmount: z.number().nonnegative().default(0),
  allowedNetworks: z.array(z.enum(['BEP20', 'TRC20', 'ERC20'])).default([]),
  isActive: z.boolean().default(true),
  startsAt: z.string().datetime().optional(),
  endsAt: z.string().datetime().optional(),
});

packagesRouter.get('/combos/all', async (_req, res) => {
  res.json(await prisma.comboOffer.findMany());
});

packagesRouter.post('/combos', requireRole('SUPER_ADMIN', 'ADMIN'), async (req: AuthedRequest, res) => {
  const parsed = comboSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const created = await prisma.comboOffer.create({
    data: {
      ...parsed.data,
      startsAt: parsed.data.startsAt ? new Date(parsed.data.startsAt) : undefined,
      endsAt: parsed.data.endsAt ? new Date(parsed.data.endsAt) : undefined,
    },
  });
  await logAdminAction(req.admin!.id, 'CREATE_COMBO', { entityId: String(created.id) });
  res.status(201).json(created);
});

packagesRouter.put('/combos/:id', requireRole('SUPER_ADMIN', 'ADMIN'), async (req: AuthedRequest, res) => {
  const parsed = comboSchema.partial().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const updated = await prisma.comboOffer.update({
    where: { id: Number(req.params.id) },
    data: parsed.data,
  });
  await logAdminAction(req.admin!.id, 'UPDATE_COMBO', { entityId: req.params.id });
  res.json(updated);
});
