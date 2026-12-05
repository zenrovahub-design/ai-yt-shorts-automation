import fs from 'fs';
import path from 'path';
import { prisma } from '../db/prisma';
import { generateStoryWithOpenCode } from './opencode.service';
import { renderShortVideo } from './video.service';
import { uploadShortToCloudinary } from './cloudinary.service';
import { uploadVideoToYouTube } from './youtube.service';
import {
  notifyPipelineError,
  notifyShortGenerated,
  notifyShortUploaded,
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

export async function runGenerationJob(params: {
  scheduleSlot: 'EVENING_6PM' | 'NIGHT_3AM' | 'MANUAL';
  customTopic?: string;
  uploadImmediately: boolean;
}): Promise<string> {
  const scheduledUploadAt =
    params.scheduleSlot === 'EVENING_6PM' && !params.uploadImmediately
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

  let workDirToClean: string | null = null;

  try {
    console.log(`[Pipeline] Starting ${params.scheduleSlot} generation for job ${job.id}`);

    // 1. Generate 90s story + metadata via OpenCode AI & log token usage
    const { story, tokens } = await generateStoryWithOpenCode(params.customTopic);

    await prisma.tokenUsageLog.create({
      data: {
        shortJobId: job.id,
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
      where: { id: job.id },
      data: {
        title: story.title,
        topic: story.topic,
        story: story.story,
        description: story.description,
        tags: JSON.stringify(story.tags),
      },
    });

    // 2. Render 90s 1080x1920 vertical video
    const rendered = await renderShortVideo({ jobId: job.id, story });
    workDirToClean = rendered.workDir;

    // 3. Upload to Cloudinary
    const cloud = await uploadShortToCloudinary({
      videoPath: rendered.videoPath,
      thumbnailPath: rendered.thumbnailPath,
      jobId: job.id,
    });

    await prisma.shortJob.update({
      where: { id: job.id },
      data: {
        durationSeconds: rendered.durationSeconds,
        cloudinaryUrl: cloud.videoUrl,
        cloudinaryPublicId: cloud.publicId,
        thumbnailUrl: cloud.thumbnailUrl,
        status: 'READY_FOR_UPLOAD',
      },
    });

    // 4. Either upload immediately (3 AM / manual) or notify Telegram that 6 PM short is queued for 11 PM
    if (params.uploadImmediately) {
      await uploadShortJobToYouTube(job.id, rendered.videoPath);
    } else {
      await notifyShortGenerated({
        title: story.title,
        cloudinaryUrl: cloud.videoUrl,
        totalTokens: tokens.totalTokens,
        scheduledFor: '11:00 PM',
      }).catch((e) => console.warn('[Telegram] Notify generated failed:', e));
    }

    return job.id;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[Pipeline] Job ${job.id} failed:`, message);

    await prisma.shortJob.update({
      where: { id: job.id },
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
  }
}

export async function uploadShortJobToYouTube(
  jobId: string,
  localVideoPath?: string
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
    data: { status: 'UPLOADING', errorMessage: null },
  });

  const tempDownloadPath = localVideoPath
    ? null
    : path.resolve(process.cwd(), 'tmp', `yt_upload_${job.id}.mp4`);

  try {
    const fileToUpload = localVideoPath || tempDownloadPath!;
    if (tempDownloadPath && job.cloudinaryUrl) {
      await downloadToTempFile(job.cloudinaryUrl, tempDownloadPath);
    }

    const tags = job.tags ? (JSON.parse(job.tags) as string[]) : ['shorts', 'ai'];
    const yt = await uploadVideoToYouTube({
      filePath: fileToUpload,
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
  }
}

export async function runPendingEveningUpload(): Promise<void> {
  const pending = await prisma.shortJob.findFirst({
    where: {
      scheduleSlot: 'EVENING_6PM',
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
