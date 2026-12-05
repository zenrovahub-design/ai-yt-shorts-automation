import cron from 'node-cron';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import {
  finalizeAndGenerateFromPreview,
  resumeStaleJobsIfAny,
  runPendingEveningUpload,
  runPreviewJob,
} from '../services/pipeline.service';

export interface ScheduleInfo {
  id: string;
  label: string;
  cron: string;
  timezone: string;
  description: string;
  paused?: boolean;
  deferred?: boolean;
  todayNote?: string | null;
}

export const SCHEDULE_DEFINITIONS: ScheduleInfo[] = [
  {
    id: 'evening-preview',
    label: '6:00 PM — Telegram Story Preview',
    cron: '0 18 * * *',
    timezone: env.appTimezone,
    description:
      'Generates story prompt with OpenCode AI and sends to Telegram at 6:00 PM so you can review or change topic before 6:45 PM.',
  },
  {
    id: 'evening-generate',
    label: '6:45 PM — Finalize & Generate 90s Short',
    cron: '45 18 * * *',
    timezone: env.appTimezone,
    description:
      'Finalizes the 6:00 PM story (or Telegram /topic override), renders 9:16 video, stores on Cloudinary, queues for 11 PM.',
  },
  {
    id: 'evening-upload',
    label: '11:00 PM — Upload to YouTube',
    cron: '0 23 * * *',
    timezone: env.appTimezone,
    description: 'Uploads the 6:45 PM Short to YouTube and sends Telegram notification.',
  },
  {
    id: 'night-preview',
    label: '2:45 AM — Telegram Story Preview',
    cron: '45 2 * * *',
    timezone: env.appTimezone,
    description:
      'Generates night story prompt with OpenCode AI and sends to Telegram 15 minutes before 3:00 AM generation.',
  },
  {
    id: 'night-generate-upload',
    label: '3:00 AM — Finalize, Generate & Upload',
    cron: '0 3 * * *',
    timezone: env.appTimezone,
    description:
      'Finalizes the 2:45 AM story, renders 9:16 video, stores on Cloudinary, uploads immediately to YouTube, and notifies Telegram.',
  },
];

interface DeferredTask {
  id: string;
  runner: () => Promise<unknown>;
  queuedAt: Date;
}

function getTodayDateString(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: env.appTimezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function formatTimeInTimezone(date: Date): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: env.appTimezone,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(date);
}

let stateDate = getTodayDateString();
const deferredQueue: DeferredTask[] = [];
const todayShiftNotes = new Map<string, string>();
let flushing = false;

function resetIfNewDay(): void {
  const today = getTodayDateString();
  if (today !== stateDate) {
    stateDate = today;
    deferredQueue.length = 0;
    todayShiftNotes.clear();
  }
}

async function isEngineRunning(): Promise<boolean> {
  const count = await prisma.shortJob.count({
    where: { status: { in: ['GENERATING', 'UPLOADING'] } },
  });
  return count > 0;
}

async function enqueueOrRun(id: string, runner: () => Promise<unknown>): Promise<void> {
  resetIfNewDay();

  if (await isEngineRunning()) {
    if (!deferredQueue.some((t) => t.id === id)) {
      deferredQueue.push({ id, runner, queuedAt: new Date() });
      todayShiftNotes.set(
        id,
        `Paused at ${formatTimeInTimezone(new Date())} — waiting for active engine (resets tomorrow)`
      );
      console.log(`[Scheduler] Engine busy: paused "${id}" until current engine completes.`);
    }
    return;
  }

  await runner();
}

export async function flushDeferredScheduleIfIdle(): Promise<void> {
  resetIfNewDay();
  if (flushing || deferredQueue.length === 0) return;

  flushing = true;
  try {
    if (await isEngineRunning()) return;
    const next = deferredQueue.shift();
    if (!next) return;

    const ranAt = formatTimeInTimezone(new Date());
    todayShiftNotes.set(
      next.id,
      `Resumed & ran at ${ranAt} today (returns to default time tomorrow)`
    );
    console.log(`[Scheduler] Engine idle: running deferred task "${next.id}" at ${ranAt}.`);
    await next.runner();
  } catch (err) {
    console.error('[Scheduler] Deferred task failed:', err);
  } finally {
    flushing = false;
  }
}

export function getScheduleStatusForDashboard(engineRunning: boolean): ScheduleInfo[] {
  resetIfNewDay();
  return SCHEDULE_DEFINITIONS.map((item) => {
    const isDeferred = deferredQueue.some((t) => t.id === item.id);
    const shiftNote = todayShiftNotes.get(item.id) || null;
    return {
      ...item,
      paused: engineRunning,
      deferred: isDeferred,
      todayNote:
        shiftNote ||
        (engineRunning
          ? 'Paused while active engine is running (returns to default tomorrow)'
          : null),
    };
  });
}

export function startCronScheduler(): void {
  // 1. Daily 6:00 PM: Story preview to Telegram
  cron.schedule(
    '0 18 * * *',
    () => {
      enqueueOrRun('evening-preview', () =>
        runPreviewJob({
          scheduleSlot: 'EVENING_630PM',
          generateAtLabel: '6:45 PM',
        })
      ).catch((err) => console.error('[Cron 6:00 PM] Error:', err));
    },
    { timezone: env.appTimezone }
  );

  // 2. Daily 6:45 PM: Finalize & generate 90s Short, store on Cloudinary
  cron.schedule(
    '45 18 * * *',
    () => {
      enqueueOrRun('evening-generate', () =>
        finalizeAndGenerateFromPreview({
          scheduleSlot: 'EVENING_630PM',
          uploadImmediately: false,
        })
      ).catch((err) => console.error('[Cron 6:45 PM] Error:', err));
    },
    { timezone: env.appTimezone }
  );

  // 3. Daily 11:00 PM: Upload the 6:00 PM Short to YouTube
  cron.schedule(
    '0 23 * * *',
    () => {
      enqueueOrRun('evening-upload', () => runPendingEveningUpload()).catch((err) =>
        console.error('[Cron 11:00 PM] Error:', err)
      );
    },
    { timezone: env.appTimezone }
  );

  // 4. Daily 2:45 AM: 15-min story preview to Telegram
  cron.schedule(
    '45 2 * * *',
    () => {
      enqueueOrRun('night-preview', () =>
        runPreviewJob({
          scheduleSlot: 'NIGHT_3AM',
          generateAtLabel: '3:00 AM',
        })
      ).catch((err) => console.error('[Cron 2:45 AM] Error:', err));
    },
    { timezone: env.appTimezone }
  );

  // 5. Daily 3:00 AM: Finalize, generate 90s Short, and immediately upload to YouTube
  cron.schedule(
    '0 3 * * *',
    () => {
      enqueueOrRun('night-generate-upload', () =>
        finalizeAndGenerateFromPreview({
          scheduleSlot: 'NIGHT_3AM',
          uploadImmediately: true,
        })
      ).catch((err) => console.error('[Cron 3:00 AM] Error:', err));
    },
    { timezone: env.appTimezone }
  );

  // 6. Watchdog every 5 minutes: auto-resume any job stalled >15 minutes
  cron.schedule(
    '*/5 * * * *',
    () => {
      resumeStaleJobsIfAny().catch((err) => console.error('[Watchdog] Error:', err));
    },
    { timezone: env.appTimezone }
  );

  console.log(`[Scheduler] Cron jobs active (timezone: ${env.appTimezone}):`);
  for (const s of SCHEDULE_DEFINITIONS) {
    console.log(`  - ${s.label} (${s.cron})`);
  }
}
