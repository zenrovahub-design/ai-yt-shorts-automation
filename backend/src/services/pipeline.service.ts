import fs from 'fs';
import path from 'path';
import { prisma } from '../db/prisma';
import { flushDeferredScheduleIfIdle } from '../jobs/scheduler';
import {
  generateStoryWithOpenCode,
  type GeneratedStory,
} from './opencode.service';
import { renderShortVideo } from './video.service';
import { uploadShortToCloudinary } from './cloudinary.service';
import { uploadVideoToYouTube } from './youtube.service';
import {
  checkTelegramOverrideSince,
  notifyPipelineError,
  notifyShortGenerated,
  notifyShortUploaded,
  notifyStoryPreview,
} from './telegram.service';

function safeRemoveDir(dirPath: string): void {
  try {
    if (fs.existsSync(dirPath)) {
      fs.rmSync(dirPath, { recursive: true, force: true });
    }
  } catch (err) {
    console.warn(`[Cleanup] Failed to remove ${dirPath}:`, err);
  }
}

async function downloadToTempFile(url: string, destPath: string): Promise<void> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to download video from Cloudinary (${res.status})`);
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, buffer);
}

async function updateJobProgress(
  jobId: string,
  progress: number,
  progressStage: string
): Promise<void> {
  await prisma.shortJob
    .update({
      where: { id: jobId },
      data: {
        progress: Math.max(0, Math.min(100, Math.round(progress))),
        progressStage,
      },
    })
    .catch((err) => console.warn(`[Progress] Failed to update ${jobId}:`, err));
}

async function generateAndStoreStoryForJob(
  jobId: string,
  customTopic?: string
): Promise<{ story: GeneratedStory; totalTokens: number }> {
  await updateJobProgress(jobId, 8, 'Generating story & scenes with OpenCode AI...');
  const { story, tokens } = await generateStoryWithOpenCode(customTopic);

  await prisma.tokenUsageLog.create({
    data: {
      shortJobId: jobId,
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

  await prisma.shortJob.update({
    where: { id: jobId },
    data: {
      title: story.title,
      topic: story.topic,
      story: story.story,
      description: story.description,
      tags: JSON.stringify(story.tags),
      scenesJson: JSON.stringify(story.scenes),
    },
  });

  return { story, totalTokens: tokens.totalTokens };
}

async function renderAndStoreJobVideo(params: {
  jobId: string;
  scheduleSlot: string;
  story: GeneratedStory;
  totalTokens: number;
  uploadImmediately: boolean;
}): Promise<string> {
  let workDirToClean: string | null = null;

  try {
    await prisma.shortJob.update({
      where: { id: params.jobId },
      data: {
        status: 'GENERATING',
        progress: 20,
        progressStage: 'Starting video rendering...',
        errorMessage: null,
      },
    });

    const rendered = await renderShortVideo({
      jobId: params.jobId,
      story: params.story,
      onProgress: (pct, stage) => updateJobProgress(params.jobId, pct, stage),
    });
    workDirToClean = rendered.workDir;

    await updateJobProgress(params.jobId, 88, 'Uploading video & thumbnail to Cloudinary...');
    const cloud = await uploadShortToCloudinary({
      videoPath: rendered.videoPath,
      thumbnailPath: rendered.thumbnailPath,
      jobId: params.jobId,
    });

    await prisma.shortJob.update({
      where: { id: params.jobId },
      data: {
        durationSeconds: rendered.durationSeconds,
        cloudinaryUrl: cloud.videoUrl,
        cloudinaryPublicId: cloud.publicId,
        thumbnailUrl: cloud.thumbnailUrl,
        status: 'READY_FOR_UPLOAD',
        progress: params.uploadImmediately ? 92 : 100,
        progressStage: params.uploadImmediately
          ? 'Stored on Cloudinary — uploading to YouTube...'
          : 'Ready on Cloudinary (queued for 11:00 PM YouTube upload)',
      },
    });

    await notifyShortGenerated({
      title: params.story.title,
      cloudinaryUrl: cloud.videoUrl,
      totalTokens: params.totalTokens,
      scheduledFor: params.uploadImmediately ? 'Uploading to YouTube now' : '11:00 PM',
    }).catch((e) => console.warn('[Telegram] Notify generated failed:', e));

    if (params.uploadImmediately) {
      await uploadShortJobToYouTube(params.jobId, rendered.videoPath, rendered.thumbnailPath);
    }

    return params.jobId;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[Pipeline] Job ${params.jobId} failed:`, message);

    await prisma.shortJob.update({
      where: { id: params.jobId },
      data: {
        status: 'FAILED',
        errorMessage: message,
      },
    });

    await notifyPipelineError({
      stage: 'GENERATION',
      scheduleSlot: params.scheduleSlot,
      error: message,
    }).catch(() => {});

    throw err;
  } finally {
    if (workDirToClean) {
      safeRemoveDir(workDirToClean);
    }
    if (!params.uploadImmediately) {
      void flushDeferredScheduleIfIdle();
    }
  }
}

/**
 * Runs 15 minutes before scheduled generation (4:15 PM & 2:45 AM)
 * Generates the OpenCode story draft and sends it to Telegram for review/finalization.
 */
export async function runPreviewJob(params: {
  scheduleSlot: 'EVENING_630PM' | 'NIGHT_3AM';
  generateAtLabel: string;
}): Promise<string> {
  const scheduledUploadAt =
    params.scheduleSlot === 'EVENING_630PM'
      ? (() => {
          const d = new Date();
          d.setHours(23, 0, 0, 0);
          return d;
        })()
      : null;

  const job = await prisma.shortJob.create({
    data: {
      scheduleSlot: params.scheduleSlot,
      status: 'PENDING_APPROVAL',
      scheduledUploadAt,
    },
  });

  try {
    console.log(`[Preview] Generating 15-min preview for ${params.scheduleSlot} (${job.id})`);
    const { story, totalTokens } = await generateAndStoreStoryForJob(job.id);

    const previewMessageId = await notifyStoryPreview({
      title: story.title,
      topic: story.topic,
      story: story.story,
      generateAtLabel: params.generateAtLabel,
      totalTokens,
    }).catch((e) => {
      console.warn('[Telegram] Preview notification failed:', e);
      return null;
    });

    if (previewMessageId) {
      await prisma.shortJob.update({
        where: { id: job.id },
        data: { previewMessageId },
      });
    }

    return job.id;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await prisma.shortJob.update({
      where: { id: job.id },
      data: { status: 'FAILED', errorMessage: message },
    });
    await notifyPipelineError({
      stage: 'PREVIEW',
      scheduleSlot: params.scheduleSlot,
      error: message,
    }).catch(() => {});
    throw err;
  }
}

/**
 * Runs at 4:30 PM & 3:00 AM:
 * Picks up the PENDING_APPROVAL preview (or creates fresh if none),
 * checks Telegram for /topic or /cancel replies, and renders + uploads.
 */
export async function finalizeAndGenerateFromPreview(params: {
  scheduleSlot: 'EVENING_630PM' | 'NIGHT_3AM';
  uploadImmediately: boolean;
}): Promise<string | null> {
  const pending = await prisma.shortJob.findFirst({
    where: {
      scheduleSlot: params.scheduleSlot,
      status: 'PENDING_APPROVAL',
    },
    orderBy: { createdAt: 'desc' },
    include: { tokenLogs: true },
  });

  if (!pending) {
    return runGenerationJob({
      scheduleSlot: params.scheduleSlot,
      uploadImmediately: params.uploadImmediately,
    });
  }

  const override = await checkTelegramOverrideSince(pending.previewMessageId);
  if (override.action === 'cancel') {
    await prisma.shortJob.update({
      where: { id: pending.id },
      data: { status: 'CANCELLED', errorMessage: 'Cancelled via Telegram /cancel' },
    });
    console.log(`[Pipeline] Job ${pending.id} cancelled via Telegram.`);
    return null;
  }

  let story: GeneratedStory;
  let totalTokens = pending.tokenLogs.reduce((s, l) => s + l.totalTokens, 0);

  if (override.action === 'topic') {
    console.log(`[Pipeline] Regenerating job ${pending.id} with Telegram /topic: ${override.topic}`);
    const regenerated = await generateAndStoreStoryForJob(pending.id, override.topic);
    story = regenerated.story;
    totalTokens += regenerated.totalTokens;
  } else if (pending.scenesJson && pending.title && pending.story) {
    const scenes = JSON.parse(pending.scenesJson) as GeneratedStory['scenes'];
    story = {
      title: pending.title,
      topic: pending.topic || 'AI Story',
      story: pending.story,
      description: pending.description || pending.story,
      tags: pending.tags ? (JSON.parse(pending.tags) as string[]) : ['shorts', 'ai'],
      scenes,
    };
  } else {
    const regenerated = await generateAndStoreStoryForJob(
      pending.id,
      pending.topic || undefined
    );
    story = regenerated.story;
    totalTokens += regenerated.totalTokens;
  }

  return renderAndStoreJobVideo({
    jobId: pending.id,
    scheduleSlot: params.scheduleSlot,
    story,
    totalTokens,
    uploadImmediately: params.uploadImmediately,
  });
}

export async function finalizeJobByAdmin(params: {
  jobId: string;
  topic?: string;
  title?: string;
  story?: string;
  generateNow?: boolean;
}): Promise<void> {
  const job = await prisma.shortJob.findUnique({
    where: { id: params.jobId },
    include: { tokenLogs: true },
  });
  if (!job) throw new Error('ShortJob not found');

  let finalStory: GeneratedStory;
  let totalTokens = job.tokenLogs.reduce((s, l) => s + l.totalTokens, 0);

  if (params.topic && params.topic.trim() && params.topic.trim() !== (job.topic || '').trim()) {
    const regenerated = await generateAndStoreStoryForJob(job.id, params.topic.trim());
    finalStory = regenerated.story;
    totalTokens += regenerated.totalTokens;
  } else {
    const scenes = job.scenesJson
      ? (JSON.parse(job.scenesJson) as GeneratedStory['scenes'])
      : [];
    const updatedTitle = params.title?.trim() || job.title || 'AI Story Short #Shorts';
    const updatedStory = params.story?.trim() || job.story || '';

    await prisma.shortJob.update({
      where: { id: job.id },
      data: {
        title: updatedTitle,
        story: updatedStory,
      },
    });

    finalStory = {
      title: updatedTitle,
      topic: job.topic || 'AI Story',
      story: updatedStory,
      description: job.description || updatedStory,
      tags: job.tags ? (JSON.parse(job.tags) as string[]) : ['shorts', 'ai'],
      scenes:
        scenes.length > 0
          ? scenes
          : [
              {
                narration: updatedStory,
                visualPrompt: job.topic || 'mystery story',
                caption: updatedTitle,
              },
            ],
    };
  }

  if (params.generateNow) {
    renderAndStoreJobVideo({
      jobId: job.id,
      scheduleSlot: job.scheduleSlot,
      story: finalStory,
      totalTokens,
      uploadImmediately: job.scheduleSlot === 'NIGHT_3AM',
    }).catch((err) => console.error('[Admin Finalize] Video render error:', err));
  }
}

export async function runGenerationJob(params: {
  scheduleSlot: 'EVENING_630PM' | 'NIGHT_3AM' | 'MANUAL';
  customTopic?: string;
  uploadImmediately: boolean;
}): Promise<string> {
  const scheduledUploadAt =
    params.scheduleSlot === 'EVENING_630PM' && !params.uploadImmediately
      ? (() => {
          const d = new Date();
          d.setHours(23, 0, 0, 0);
          return d;
        })()
      : null;

  const job = await prisma.shortJob.create({
    data: {
      scheduleSlot: params.scheduleSlot,
      status: 'GENERATING',
      topic: params.customTopic || null,
      scheduledUploadAt,
    },
  });

  try {
    console.log(`[Pipeline] Starting ${params.scheduleSlot} generation for job ${job.id}`);
    const { story, totalTokens } = await generateAndStoreStoryForJob(job.id, params.customTopic);

    return await renderAndStoreJobVideo({
      jobId: job.id,
      scheduleSlot: params.scheduleSlot,
      story,
      totalTokens,
      uploadImmediately: params.uploadImmediately,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await prisma.shortJob.update({
      where: { id: job.id },
      data: { status: 'FAILED', errorMessage: message },
    });
    await notifyPipelineError({
      stage: 'GENERATION',
      scheduleSlot: params.scheduleSlot,
      error: message,
    }).catch(() => {});
    throw err;
  }
}

export async function uploadShortJobToYouTube(
  jobId: string,
  localVideoPath?: string,
  localThumbnailPath?: string
): Promise<{ youtubeVideoId: string; youtubeUrl: string }> {
  const job = await prisma.shortJob.findUnique({
    where: { id: jobId },
    include: { tokenLogs: true },
  });

  if (!job) {
    throw new Error(`ShortJob ${jobId} not found`);
  }
  if (!job.cloudinaryUrl && !localVideoPath) {
    throw new Error(`ShortJob ${jobId} has no Cloudinary URL or local video`);
  }

  await prisma.shortJob.update({
    where: { id: job.id },
    data: {
      status: 'UPLOADING',
      progress: 95,
      progressStage: 'Uploading Short to YouTube...',
      errorMessage: null,
    },
  });

  const tempDownloadPath = localVideoPath
    ? null
    : path.resolve(process.cwd(), 'tmp', `yt_upload_${job.id}.mp4`);
  const tempThumbPath =
    localThumbnailPath || !job.thumbnailUrl
      ? null
      : path.resolve(process.cwd(), 'tmp', `yt_thumb_${job.id}.jpg`);

  try {
    const fileToUpload = localVideoPath || tempDownloadPath!;
    if (tempDownloadPath && job.cloudinaryUrl) {
      await downloadToTempFile(job.cloudinaryUrl, tempDownloadPath);
    }
    const thumbToUpload = localThumbnailPath || tempThumbPath;
    if (tempThumbPath && job.thumbnailUrl) {
      await downloadToTempFile(job.thumbnailUrl, tempThumbPath).catch(() => {});
    }

    const tags = job.tags ? (JSON.parse(job.tags) as string[]) : ['shorts', 'ai'];
    const yt = await uploadVideoToYouTube({
      filePath: fileToUpload,
      thumbnailPath: thumbToUpload,
      title: job.title || 'AI Story Short #Shorts',
      description: job.description || job.story || '#Shorts',
      tags,
    });

    const totalTokens = job.tokenLogs.reduce((sum, l) => sum + l.totalTokens, 0);
    let telegramNotified = false;
    try {
      telegramNotified = await notifyShortUploaded({
        title: job.title || 'AI Story Short',
        story: job.story || '',
        youtubeUrl: yt.videoUrl,
        cloudinaryUrl: job.cloudinaryUrl,
        totalTokens,
        scheduleSlot: job.scheduleSlot,
      });
    } catch (tgErr) {
      console.warn('[Telegram] Notification failed after YouTube upload:', tgErr);
    }

    await prisma.shortJob.update({
      where: { id: job.id },
      data: {
        status: 'UPLOADED',
        progress: 100,
        progressStage: 'Uploaded to YouTube',
        youtubeVideoId: yt.videoId,
        youtubeUrl: yt.videoUrl,
        uploadedAt: new Date(),
        telegramNotified,
      },
    });

    return { youtubeVideoId: yt.videoId, youtubeUrl: yt.videoUrl };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await prisma.shortJob.update({
      where: { id: job.id },
      data: {
        status: 'FAILED',
        errorMessage: message,
      },
    });

    await notifyPipelineError({
      stage: 'YOUTUBE_UPLOAD',
      scheduleSlot: job.scheduleSlot,
      error: message,
    }).catch(() => {});

    throw err;
  } finally {
    if (tempDownloadPath && fs.existsSync(tempDownloadPath)) {
      fs.unlinkSync(tempDownloadPath);
    }
    if (tempThumbPath && fs.existsSync(tempThumbPath)) {
      fs.unlinkSync(tempThumbPath);
    }
    void flushDeferredScheduleIfIdle();
  }
}

async function resumeJob(job: {
  id: string;
  scheduleSlot: string;
  status: string;
  topic: string | null;
  title: string | null;
  story: string | null;
  description: string | null;
  tags: string | null;
  scenesJson: string | null;
  cloudinaryUrl: string | null;
  tokenLogs: Array<{ totalTokens: number }>;
}): Promise<void> {
  if (job.status === 'UPLOADING' && job.cloudinaryUrl) {
    console.log(`[Resume] Resuming YouTube upload for job ${job.id}...`);
    await uploadShortJobToYouTube(job.id);
    return;
  }

  if (job.scenesJson && job.title && job.story) {
    console.log(`[Resume] Resuming video rendering for job ${job.id}...`);
    const scenes = JSON.parse(job.scenesJson) as GeneratedStory['scenes'];
    const story: GeneratedStory = {
      title: job.title,
      topic: job.topic || 'AI Story',
      story: job.story,
      description: job.description || job.story,
      tags: job.tags ? (JSON.parse(job.tags) as string[]) : ['shorts', 'ai'],
      scenes,
    };
    const totalTokens = job.tokenLogs.reduce((s, l) => s + l.totalTokens, 0);
    await renderAndStoreJobVideo({
      jobId: job.id,
      scheduleSlot: job.scheduleSlot,
      story,
      totalTokens,
      uploadImmediately: job.scheduleSlot === 'NIGHT_3AM',
    });
    return;
  }

  // Interrupted before OpenCode finished: re-run OpenCode story generation + video rendering
  console.log(`[Resume] Re-running OpenCode & video pipeline for interrupted job ${job.id}...`);
  await updateJobProgress(job.id, 5, 'Resuming generation after interruption...');
  const { story, totalTokens } = await generateAndStoreStoryForJob(
    job.id,
    job.topic || undefined
  );
  await renderAndStoreJobVideo({
    jobId: job.id,
    scheduleSlot: job.scheduleSlot,
    story,
    totalTokens,
    uploadImmediately: job.scheduleSlot === 'NIGHT_3AM',
  });
}

export async function recoverOrphanedJobs(): Promise<void> {
  const orphaned = await prisma.shortJob.findMany({
    where: { status: { in: ['GENERATING', 'UPLOADING'] } },
    orderBy: { createdAt: 'desc' },
    include: { tokenLogs: true },
  });

  if (orphaned.length === 0) return;

  for (const job of orphaned) {
    void resumeJob(job).catch((err) =>
      console.error(`[Startup] Auto-resume failed for ${job.id}:`, err)
    );
  }
}

export async function resumeStaleJobsIfAny(): Promise<void> {
  const fortyFiveMinsAgo = new Date(Date.now() - 45 * 60 * 1000);
  const stale = await prisma.shortJob.findMany({
    where: {
      status: { in: ['GENERATING', 'UPLOADING'] },
      updatedAt: { lt: fortyFiveMinsAgo },
    },
    orderBy: { createdAt: 'asc' },
    include: { tokenLogs: true },
  });

  for (const job of stale) {
    console.warn(`[Watchdog] Job ${job.id} stalled >15m; auto-resuming...`);
    void resumeJob(job).catch((err) =>
      console.error(`[Watchdog] Auto-resume failed for ${job.id}:`, err)
    );
  }
}

export async function runPendingEveningUpload(): Promise<void> {
  const pending = await prisma.shortJob.findFirst({
    where: {
      scheduleSlot: { in: ['EVENING_630PM', 'EVENING_430PM', 'EVENING_6PM'] },
      status: 'READY_FOR_UPLOAD',
    },
    orderBy: { createdAt: 'desc' },
  });

  if (!pending) {
    console.log('[Scheduler] 11:00 PM upload check: no READY_FOR_UPLOAD evening Short found.');
    return;
  }

  console.log(`[Scheduler] 11:00 PM uploading evening Short ${pending.id} to YouTube...`);
  await uploadShortJobToYouTube(pending.id);
}
