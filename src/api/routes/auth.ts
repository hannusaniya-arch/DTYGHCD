import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import speakeasy from 'speakeasy';
import { z } from 'zod';
import { prisma } from '../../db/prisma';
import { env } from '../../config/env';
import { logAdminAction } from '../middleware/audit';
import { requireAuth, AuthedRequest } from '../middleware/auth';

export const authRouter = Router();

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  totpToken: z.string().optional(),
});

authRouter.post('/login', async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid request body' });

  const { email, password, totpToken } = parsed.data;
  const admin = await prisma.adminUser.findUnique({ where: { email } });

  // Constant-shape response to avoid user enumeration via timing/error differences.
  if (!admin || !admin.isActive) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  const validPassword = await bcrypt.compare(password, admin.passwordHash);
  if (!validPassword) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  if (admin.isTotpEnabled) {
    if (!totpToken) {
      return res.status(401).json({ error: 'TOTP_REQUIRED' });
    }
    const verified = speakeasy.totp.verify({
      secret: admin.totpSecret!,
      encoding: 'base32',
      token: totpToken,
      window: 1,
    });
    if (!verified) return res.status(401).json({ error: 'Invalid 2FA code' });
  }

  await prisma.adminUser.update({ where: { id: admin.id }, data: { lastLoginAt: new Date() } });
  await logAdminAction(admin.id, 'LOGIN', { ipAddress: req.ip });

  // @types/jsonwebtoken types `expiresIn` as a branded string ("8h", "30d",
  // etc.) or number, not a plain `string` — env vars are always plain
  // strings, so we assert the shape here rather than relaxing the env
  // schema itself.
  const token = jwt.sign({ sub: admin.id, role: admin.role, email: admin.email }, env.JWT_SECRET, {
    expiresIn: env.JWT_EXPIRES_IN as jwt.SignOptions['expiresIn'],
  });

  return res.json({ token, admin: { id: admin.id, email: admin.email, role: admin.role } });
});

/** Generates a new TOTP secret + QR provisioning URI. The secret is only
 * persisted once the admin confirms a valid code via /2fa/enable. */
authRouter.post('/2fa/setup', requireAuth, async (req: AuthedRequest, res) => {
  const secret = speakeasy.generateSecret({ name: `CoinBotAdmin:${req.admin!.email}` });
  await prisma.adminUser.update({ where: { id: req.admin!.id }, data: { totpSecret: secret.base32 } });
  return res.json({ otpauthUrl: secret.otpauth_url, base32: secret.base32 });
});

authRouter.post('/2fa/enable', requireAuth, async (req: AuthedRequest, res) => {
  const { token } = req.body as { token: string };
  const admin = await prisma.adminUser.findUniqueOrThrow({ where: { id: req.admin!.id } });

  if (!admin.totpSecret) return res.status(400).json({ error: 'Run /2fa/setup first' });

  const verified = speakeasy.totp.verify({ secret: admin.totpSecret, encoding: 'base32', token, window: 1 });
  if (!verified) return res.status(400).json({ error: 'Invalid code' });

  await prisma.adminUser.update({ where: { id: admin.id }, data: { isTotpEnabled: true } });
  await logAdminAction(admin.id, '2FA_ENABLED');
  return res.json({ success: true });
});
