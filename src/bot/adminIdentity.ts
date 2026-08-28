import bcrypt from 'bcryptjs';
import { prisma } from '../db/prisma';

/**
 * The web admin panel's AdminLog table requires a real AdminUser row (it's
 * a foreign key, not a free-text field) — this keeps every admin action,
 * whether taken via the web panel or this bot, in one consistent audit
 * trail. For Telegram-only admins (allow-listed by ID, no email/password
 * login) we auto-provision a corresponding AdminUser row on first use.
 *
 * That row is intentionally created with isActive=false and an unusable
 * random password hash — it exists purely to attribute audit log entries,
 * never to allow a password-based web login.
 */
export async function getOrCreateBotAdminUser(telegramId: number) {
  const email = `telegram-admin-${telegramId}@local.invalid`;

  const existing = await prisma.adminUser.findUnique({ where: { email } });
  if (existing) return existing;

  const randomPassword = Math.random().toString(36) + Math.random().toString(36);
  const passwordHash = await bcrypt.hash(randomPassword, 12);

  try {
    return await prisma.adminUser.create({
      data: {
        email,
        passwordHash,
        role: 'SUPER_ADMIN',
        isActive: false, // audit-log attribution only — not a valid login
      },
    });
  } catch (err) {
    // Two concurrent actions from the same admin can both miss the
    // find-then-create race and try to insert the same email at once —
    // the second one loses the unique constraint, so just re-fetch the row
    // the other call created instead of failing the whole action.
    const created = await prisma.adminUser.findUnique({ where: { email } });
    if (created) return created;
    throw err;
  }
}
