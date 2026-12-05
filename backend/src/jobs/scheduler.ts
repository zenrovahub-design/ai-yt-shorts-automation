import cron from 'node-cron';
import { env } from '../config/env';
import { runGenerationJob, runPendingEveningUpload } from '../services/pipeline.service';

export interface ScheduleInfo {
  id: string;
  label: string;
  cron: string;
  timezone: string;
  description: string;
}

export const SCHEDULE_DEFINITIONS: ScheduleInfo[] = [
  {
    id: 'evening-generate',
    label: '6:00 PM — Generate 90s Short',
    cron: '0 18 * * *',
    timezone: env.appTimezone,
    description:
      'Generates 90-second story with OpenCode AI, renders 9:16 video, stores on Cloudinary, queues for 11 PM.',
  },
  {
    id: 'evening-upload',
    label: '11:00 PM — Upload to YouTube',
    cron: '0 23 * * *',
    timezone: env.appTimezone,
    description: 'Uploads the 6:00 PM Short to YouTube and sends Telegram notification.',
  },
  {
    id: 'night-generate-upload',
    label: '3:00 AM — Generate & Upload',
    cron: '0 3 * * *',
    timezone: env.appTimezone,
    description:
      'Generates 90-second story with OpenCode AI, stores on Cloudinary, uploads immediately to YouTube, and notifies Telegram.',
  },
];

export function startCronScheduler(): void {
  // 1. Daily 6:00 PM: Generate 90s Short and store on Cloudinary
  cron.schedule(
    '0 18 * * *',
    () => {
      runGenerationJob({
        scheduleSlot: 'EVENING_6PM',
        uploadImmediately: false,
      }).catch((err) => {
        console.error('[Cron 6:00 PM] Error:', err);
      });
    },
    { timezone: env.appTimezone }
  );

  // 2. Daily 11:00 PM: Upload the 6:00 PM Short to YouTube
  cron.schedule(
    '0 23 * * *',
    () => {
      runPendingEveningUpload().catch((err) => {
        console.error('[Cron 11:00 PM] Error:', err);
      });
    },
    { timezone: env.appTimezone }
  );

  // 3. Daily 3:00 AM: Generate 90s Short and immediately upload to YouTube
  cron.schedule(
    '0 3 * * *',
    () => {
      runGenerationJob({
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
