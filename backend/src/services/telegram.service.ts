import { env } from '../config/env';

export function isTelegramConfigured(): boolean {
  return Boolean(env.telegramBotToken && env.telegramChatId);
}

export async function sendTelegramMessage(text: string): Promise<boolean> {
  if (!isTelegramConfigured()) {
    console.warn('[Telegram] Skipping notification: TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID not set');
    return false;
  }

  const url = `https://api.telegram.org/bot${env.telegramBotToken}/sendMessage`;
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: env.telegramChatId,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: false,
    }),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Telegram API error (${response.status}): ${body}`);
  }

  return true;
}

function escapeHtml(input: string): string {
  return input.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export async function notifyShortUploaded(params: {
  title: string;
  story: string;
  youtubeUrl: string;
  cloudinaryUrl?: string | null;
  totalTokens: number;
  scheduleSlot: string;
}): Promise<boolean> {
  const storySnippet =
    params.story.length > 260 ? `${params.story.slice(0, 257)}...` : params.story;

  const lines = [
    '<b>YouTube Short Uploaded!</b>',
    '',
    `<b>Title:</b> ${escapeHtml(params.title)}`,
    `<b>Slot:</b> ${escapeHtml(params.scheduleSlot)}`,
    `<b>Story:</b> ${escapeHtml(storySnippet)}`,
    `<b>OpenCode Tokens Used:</b> ${params.totalTokens.toLocaleString()}`,
    '',
    `<b>YouTube:</b> ${escapeHtml(params.youtubeUrl)}`,
  ];

  if (params.cloudinaryUrl) {
    lines.push(`<b>Cloudinary:</b> ${escapeHtml(params.cloudinaryUrl)}`);
  }

  return sendTelegramMessage(lines.join('\n'));
}

export async function notifyShortGenerated(params: {
  title: string;
  cloudinaryUrl: string;
  totalTokens: number;
  scheduledFor: string;
}): Promise<boolean> {
  const lines = [
    '<b>AI Short Generated &amp; Stored on Cloudinary</b>',
    '',
    `<b>Title:</b> ${escapeHtml(params.title)}`,
    `<b>Scheduled YouTube Upload:</b> ${escapeHtml(params.scheduledFor)}`,
    `<b>OpenCode Tokens Used:</b> ${params.totalTokens.toLocaleString()}`,
    `<b>Cloudinary Preview:</b> ${escapeHtml(params.cloudinaryUrl)}`,
  ];

  return sendTelegramMessage(lines.join('\n'));
}

export async function notifyPipelineError(params: {
  stage: string;
  scheduleSlot: string;
  error: string;
}): Promise<boolean> {
  const lines = [
    '<b>AI Shorts Pipeline Error</b>',
    '',
    `<b>Stage:</b> ${escapeHtml(params.stage)}`,
    `<b>Slot:</b> ${escapeHtml(params.scheduleSlot)}`,
    `<b>Error:</b> ${escapeHtml(params.error.slice(0, 500))}`,
  ];

  return sendTelegramMessage(lines.join('\n'));
}
