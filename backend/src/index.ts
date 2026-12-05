import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import { env } from './config/env';
import { startCronScheduler } from './jobs/scheduler';
import adminRoutes from './routes/admin';
import authRoutes from './routes/auth';
import youtubeRoutes from './routes/youtube';

const app = express();
app.set('trust proxy', 1);

const allowedOrigins = env.frontendUrl
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

app.use(
  cors({
    origin: allowedOrigins,
    credentials: true,
  })
);
app.use(express.json());
app.use(cookieParser());

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, timezone: env.appTimezone, time: new Date().toISOString() });
});

app.use('/api/auth', authRoutes);
app.use('/api/youtube', youtubeRoutes);
app.use('/api/admin', adminRoutes);

app.listen(env.port, () => {
  console.log(`[Server] AI YT Shorts Backend running on http://localhost:${env.port}`);
  startCronScheduler();
});
