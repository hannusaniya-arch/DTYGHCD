import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { AdminRole } from '@prisma/client';
import { env } from '../../config/env';

export interface AuthedRequest extends Request {
  admin?: { id: number; role: AdminRole; email: string };
}

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing bearer token' });
  }

  try {
    // jwt.verify returns `string | JwtPayload`, which doesn't overlap
    // enough with our expected shape for a direct `as` cast — go through
    // `unknown` first.
    const payload = jwt.verify(header.slice(7), env.JWT_SECRET) as unknown as {
      sub: number;
      role: AdminRole;
      email: string;
    };
    req.admin = { id: payload.sub, role: payload.role, email: payload.email };
    return next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

export function requireRole(...roles: AdminRole[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    if (!req.admin || !roles.includes(req.admin.role)) {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }
    return next();
  };
}
