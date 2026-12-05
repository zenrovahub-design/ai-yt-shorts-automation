import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';

export interface AdminRequest extends Request {
  admin?: { username: string; role: 'admin' };
}

export const ADMIN_COOKIE_NAME = 'shorts_admin_token';

export function signAdminToken(username: string): string {
  return jwt.sign({ username, role: 'admin' }, env.jwtSecret, { expiresIn: '7d' });
}

export function requireAdmin(req: AdminRequest, res: Response, next: NextFunction): void {
  const token =
    req.cookies?.[ADMIN_COOKIE_NAME] ||
    (req.headers.authorization?.startsWith('Bearer ')
      ? req.headers.authorization.slice(7)
      : undefined);

  if (!token) {
    res.status(401).json({ error: 'Admin authentication required' });
    return;
  }

  try {
    const payload = jwt.verify(token, env.jwtSecret) as { username: string; role: string };
    if (payload.role !== 'admin') {
      res.status(403).json({ error: 'Admin role required' });
      return;
    }
    req.admin = { username: payload.username, role: 'admin' };
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired admin session' });
  }
}
