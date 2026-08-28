import { prisma } from '../../db/prisma';

export async function logAdminAction(
  adminId: number,
  action: string,
  opts: { entityType?: string; entityId?: string; metadata?: unknown; ipAddress?: string } = {}
) {
  await prisma.adminLog.create({
    data: {
      adminId,
      action,
      entityType: opts.entityType,
      entityId: opts.entityId,
      metadata: opts.metadata as any,
      ipAddress: opts.ipAddress,
    },
  });
}
