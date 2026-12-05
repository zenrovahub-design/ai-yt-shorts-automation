import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import { env } from './config/env';
import { startCronScheduler } from './jobs/scheduler';
import { recoverOrphanedJobs } from './services/pipeline.service';
import adminRoutes from './routes/admin';
import authRoutes from './routes/auth';
import youtubeRoutes from './routes/youtube';

const app = express();
app.set('trust proxy', 1);

const allowedOrigins = env.frontendUrl
  .split(',')
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);

const corsOptions: cors.CorsOptions = {
  origin(origin, callback) {
    if (!origin) return callback(null, true);
    const normalized = origin.replace(/\/+$/, '');
    if (
      allowedOrigins.includes(normalized) ||
      /^https:\/\/ai-yt-shorts-automation(-[a-z0-9-]+)?\.vercel\.app$/i.test(normalized)
    ) {
      return callback(null, true);
    }
    return callback(new Error(`CORS blocked for origin: ${origin}`));
  },
  credentials: true,
};

app.use(cors(corsOptions));
app.options('*', cors(corsOptions));
app.use(express.json());
app.use(cookieParser());

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, timezone: env.appTimezone, time: new Date().toISOString() });
});

app.use('/api/auth', authRoutes);
app.use('/api/youtube', youtubeRoutes);
app.use('/api/admin', adminRoutes);

const server = app.listen(env.port, async () => {
  console.log(`[Server] AI YT Shorts Backend running on http://localhost:${env.port}`);
  await recoverOrphanedJobs().catch((err) =>
    console.warn('[Startup] Failed to recover orphaned jobs:', err)
  );
  startCronScheduler();
});

// Allow >2 hours for long-running video generation/upload operations
server.requestTimeout = 2.5 * 60 * 60 * 1000;
server.headersTimeout = 2.5 * 60 * 60 * 1000 + 60_000;
