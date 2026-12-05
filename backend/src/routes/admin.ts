import { Router } from 'express';
import { prisma } from '../db/prisma';
import { requireAdmin } from '../middleware/auth';
import { getScheduleStatusForDashboard } from '../jobs/scheduler';
import {
  checkOpenCodeStatus,
  getSelectedOpenCodeModel,
  listOpenCodeModels,
  refineStoryPromptWithOpenCode,
} from '../services/opencode.service';
import { isCloudinaryConfigured } from '../services/cloudinary.service';
import { isTelegramConfigured, sendTelegramMessage } from '../services/telegram.service';
import { getYouTubeConnectionStatus } from '../services/youtube.service';
import {
  finalizeJobByAdmin,
  runGenerationJob,
  uploadShortJobToYouTube,
} from '../services/pipeline.service';

const router = Router();

router.use(requireAdmin);

router.get('/overview', async (_req, res) => {
  try {
    const [
      totalShorts,
      uploadedShorts,
      readyShorts,
      failedShorts,
      activeJobs,
      tokenAgg,
      tokenLogs,
      openCodeStatus,
      youtubeStatus,
    ] = await Promise.all([
      prisma.shortJob.count(),
      prisma.shortJob.count({ where: { status: 'UPLOADED' } }),
      prisma.shortJob.count({ where: { status: 'READY_FOR_UPLOAD' } }),
      prisma.shortJob.count({ where: { status: 'FAILED' } }),
      prisma.shortJob.findMany({
        where: { status: { in: ['GENERATING', 'UPLOADING'] } },
        orderBy: { updatedAt: 'desc' },
        select: {
          id: true,
          scheduleSlot: true,
          status: true,
          progress: true,
          progressStage: true,
          title: true,
          topic: true,
          createdAt: true,
        },
      }),
      prisma.tokenUsageLog.aggregate({
        _sum: {
          inputTokens: true,
          outputTokens: true,
          reasoningTokens: true,
          cacheReadTokens: true,
          totalTokens: true,
          costUsd: true,
        },
        _count: { id: true },
      }),
      prisma.tokenUsageLog.findMany({
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: {
          shortJob: {
            select: { id: true, title: true, scheduleSlot: true, status: true },
          },
        },
      }),
      checkOpenCodeStatus(),
      getYouTubeConnectionStatus(),
    ]);

    const selectedModel = await getSelectedOpenCodeModel();

    // Group token usage by day (last 14 days)
    const dailyMap = new Map<string, { date: string; inputTokens: number; outputTokens: number; totalTokens: number }>();
    for (const log of tokenLogs) {
      const date = log.createdAt.toISOString().slice(0, 10);
      const existing = dailyMap.get(date) || {
        date,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
      };
      existing.inputTokens += log.inputTokens;
      existing.outputTokens += log.outputTokens;
      existing.totalTokens += log.totalTokens;
      dailyMap.set(date, existing);
    }

    const dailyTokens = Array.from(dailyMap.values())
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(-14);

    res.json({
      stats: {
        totalShorts,
        uploadedShorts,
        readyShorts,
        failedShorts,
      },
      activeJobs,
      tokens: {
        totalRuns: tokenAgg._count.id,
        inputTokens: tokenAgg._sum.inputTokens || 0,
        outputTokens: tokenAgg._sum.outputTokens || 0,
        reasoningTokens: tokenAgg._sum.reasoningTokens || 0,
        cacheReadTokens: tokenAgg._sum.cacheReadTokens || 0,
        totalTokens: tokenAgg._sum.totalTokens || 0,
        costUsd: tokenAgg._sum.costUsd || 0,
        daily: dailyTokens,
        recentLogs: tokenLogs.slice(0, 20),
      },
      integrations: {
        openCode: { ...openCodeStatus, selectedModel },
        cloudinary: { configured: isCloudinaryConfigured() },
        telegram: { configured: isTelegramConfigured() },
        youtube: youtubeStatus,
      },
      schedules: getScheduleStatusForDashboard(activeJobs.length > 0),
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.get('/shorts', async (_req, res) => {
  try {
    const shorts = await prisma.shortJob.findMany({
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: {
        tokenLogs: true,
      },
    });

    const formatted = shorts.map((s) => ({
      ...s,
      tags: s.tags ? (JSON.parse(s.tags) as string[]) : [],
      totalTokensUsed: s.tokenLogs.reduce((sum, l) => sum + l.totalTokens, 0),
    }));

    res.json({ shorts: formatted });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.post('/shorts/generate', async (req, res) => {
  const { topic, uploadImmediately } = req.body as {
    topic?: string;
    uploadImmediately?: boolean;
  };

  // Run asynchronously so HTTP request returns immediately while Admin UI polls status
  runGenerationJob({
    scheduleSlot: 'MANUAL',
    customTopic: topic?.trim() || undefined,
    uploadImmediately: Boolean(uploadImmediately),
  }).catch((err) => {
    console.error('[Manual Generate] Error:', err);
  });

  res.status(202).json({
    ok: true,
    message: 'Short generation started via OpenCode AI. Refresh in ~1-2 minutes to see progress.',
  });
});

router.post('/shorts/:id/upload', async (req, res) => {
  try {
    const result = await uploadShortJobToYouTube(req.params.id);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.patch('/shorts/:id/finalize', async (req, res) => {
  const { topic, title, story, generateNow } = req.body as {
    topic?: string;
    title?: string;
    story?: string;
    generateNow?: boolean;
  };
  try {
    await finalizeJobByAdmin({
      jobId: req.params.id,
      topic,
      title,
      story,
      generateNow: Boolean(generateNow),
    });
    res.json({
      ok: true,
      message: generateNow
        ? 'Story finalized and video generation started!'
        : 'Draft story updated and saved for scheduled generation.',
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.get('/opencode/models', async (_req, res) => {
  try {
    const models = await listOpenCodeModels();
    res.json({ models });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.put('/opencode/model', async (req, res) => {
  const { model } = req.body as { model?: string };
  const cleaned = typeof model === 'string' ? model.trim() : '';

  try {
    await prisma.integrationSetting.upsert({
      where: { id: 'default' },
      create: {
        id: 'default',
        selectedOpenCodeModel: cleaned || null,
      },
      update: {
        selectedOpenCodeModel: cleaned || null,
      },
    });
    res.json({ ok: true, selectedModel: cleaned });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.post('/opencode/refine-prompt', async (req, res) => {
  const { prompt } = req.body as { prompt?: string };
  try {
    const { refinedPrompt, tokens } = await refineStoryPromptWithOpenCode(prompt || '');
    await prisma.tokenUsageLog.create({
      data: {
        shortJobId: null,
        provider: tokens.provider,
        model: tokens.model,
        inputTokens: tokens.inputTokens,
        outputTokens: tokens.outputTokens,
        reasoningTokens: tokens.reasoningTokens,
        cacheReadTokens: tokens.cacheReadTokens,
        totalTokens: tokens.totalTokens,
        costUsd: tokens.costUsd,
        rawSummary: tokens.rawSummary,
      },
    });
    res.json({ refinedPrompt, tokensUsed: tokens.totalTokens });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.post('/telegram/test', async (_req, res) => {
  try {
    const sent = await sendTelegramMessage(
      '<b>Test Notification</b>\nAI YouTube Shorts Admin connected successfully.'
    );
    if (!sent) {
      res.status(400).json({
        error: 'Telegram is not configured. Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in backend/.env',
      });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

export default router;
