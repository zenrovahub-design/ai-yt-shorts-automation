import cron from 'node-cron';
import { env } from '../config/env';
import {
  finalizeAndGenerateFromPreview,
  runPendingEveningUpload,
  runPreviewJob,
} from '../services/pipeline.service';

export interface ScheduleInfo {
  id: string;
  label: string;
  cron: string;
  timezone: string;
  description: string;
}

export const SCHEDULE_DEFINITIONS: ScheduleInfo[] = [
  {
    id: 'evening-preview',
    label: '5:30 PM — Telegram Story Preview',
    cron: '30 17 * * *',
    timezone: env.appTimezone,
    description:
      'Generates story prompt with OpenCode AI and sends to Telegram at 5:30 PM so you can review or change topic before 6:00 PM.',
  },
  {
    id: 'evening-generate',
    label: '6:00 PM — Finalize & Generate 90s Short',
    cron: '0 18 * * *',
    timezone: env.appTimezone,
    description:
      'Finalizes the 5:30 PM story (or Telegram /topic override), renders 9:16 video, stores on Cloudinary, queues for 11 PM.',
  },
  {
    id: 'evening-upload',
    label: '11:00 PM — Upload to YouTube',
    cron: '0 23 * * *',
    timezone: env.appTimezone,
    description: 'Uploads the 6:00 PM Short to YouTube and sends Telegram notification.',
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

export function startCronScheduler(): void {
  // 1. Daily 5:30 PM: Story preview to Telegram
  cron.schedule(
    '30 17 * * *',
    () => {
      runPreviewJob({
        scheduleSlot: 'EVENING_630PM',
        generateAtLabel: '6:00 PM',
      }).catch((err) => {
        console.error('[Cron 5:30 PM] Error:', err);
      });
    },
    { timezone: env.appTimezone }
  );

  // 2. Daily 6:00 PM: Finalize & generate 90s Short, store on Cloudinary
  cron.schedule(
    '0 18 * * *',
    () => {
      finalizeAndGenerateFromPreview({
        scheduleSlot: 'EVENING_630PM',
        uploadImmediately: false,
      }).catch((err) => {
        console.error('[Cron 6:00 PM] Error:', err);
      });
    },
    { timezone: env.appTimezone }
  );

  // 3. Daily 11:00 PM: Upload the 4:30 PM Short to YouTube
  cron.schedule(
    '0 23 * * *',
    () => {
      runPendingEveningUpload().catch((err) => {
        console.error('[Cron 11:00 PM] Error:', err);
      });
    },
    { timezone: env.appTimezone }
  );

  // 4. Daily 2:45 AM: 15-min story preview to Telegram
  cron.schedule(
    '45 2 * * *',
    () => {
      runPreviewJob({
        scheduleSlot: 'NIGHT_3AM',
        generateAtLabel: '3:00 AM',
      }).catch((err) => {
        console.error('[Cron 2:45 AM] Error:', err);
      });
    },
    { timezone: env.appTimezone }
  );

  // 5. Daily 3:00 AM: Finalize, generate 90s Short, and immediately upload to YouTube
  cron.schedule(
    '0 3 * * *',
    () => {
      finalizeAndGenerateFromPreview({
        scheduleSlot: 'NIGHT_3AM',
        uploadImmediately: true,
      }).catch((err) => {
        console.error('[Cron 3:00 AM] Error:', err);
      });
    },
    { timezone: env.appTimezone }
  );

  console.log(`[Scheduler] Cron jobs active (timezone: ${env.appTimezone}):`);
  for (const s of SCHEDULE_DEFINITIONS) {
    console.log(`  - ${s.label} (${s.cron})`);
  }
}
