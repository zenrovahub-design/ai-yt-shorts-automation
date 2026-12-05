import { Router } from 'express';
import { env } from '../config/env';
import {
  ADMIN_COOKIE_NAME,
  AdminRequest,
  requireAdmin,
  signAdminToken,
} from '../middleware/auth';

const router = Router();

router.post('/login', (req, res) => {
  const { username, password } = req.body as { username?: string; password?: string };
  if (!username || !password) {
    res.status(400).json({ error: 'Username and password are required' });
    return;
  }

  if (username !== env.adminUsername || password !== env.adminPassword) {
    res.status(401).json({ error: 'Invalid admin credentials' });
    return;
  }

  const token = signAdminToken(username);
  const isProd = process.env.NODE_ENV === 'production';
  res.cookie(ADMIN_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: isProd ? 'none' : 'lax',
    secure: isProd,
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });

  res.json({
    admin: { username, role: 'admin' },
    token,
  });
});

router.post('/logout', (_req, res) => {
  const isProd = process.env.NODE_ENV === 'production';
  res.clearCookie(ADMIN_COOKIE_NAME, {
    httpOnly: true,
    sameSite: isProd ? 'none' : 'lax',
    secure: isProd,
  });
  res.json({ ok: true });
});

router.get('/me', requireAdmin, (req: AdminRequest, res) => {
  res.json({ admin: req.admin });
});

export default router;
