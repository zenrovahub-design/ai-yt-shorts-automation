import { Router } from 'express';
import { env } from '../config/env';
import { requireAdmin } from '../middleware/auth';
import {
  getYouTubeAuthUrl,
  getYouTubeConnectionStatus,
  handleYouTubeCallback,
} from '../services/youtube.service';

const router = Router();

router.get('/status', requireAdmin, async (_req, res) => {
  try {
    const status = await getYouTubeConnectionStatus();
    res.json(status);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.get('/auth-url', requireAdmin, (_req, res) => {
  try {
    const url = getYouTubeAuthUrl();
    res.json({ url });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.get('/callback', async (req, res) => {
  const code = req.query.code as string | undefined;
  if (!code) {
    res.status(400).send('Missing OAuth code parameter');
    return;
  }

  try {
    const result = await handleYouTubeCallback(code);
    res.redirect(
      `${env.frontendUrl}/?youtube=connected&channel=${encodeURIComponent(result.channelTitle)}`
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.redirect(`${env.frontendUrl}/?youtube=error&message=${encodeURIComponent(message)}`);
  }
});

export default router;
