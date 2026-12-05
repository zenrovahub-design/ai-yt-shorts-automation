import { env } from '../config/env';

export function isTelegramConfigured(): boolean {
  return Boolean(env.telegramBotToken && env.telegramChatId);
}

export async function sendTelegramMessageWithId(text: string): Promise<number | null> {
  if (!isTelegramConfigured()) {
    console.warn('[Telegram] Skipping notification: TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID not set');
    return null;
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

  const json = (await response.json()) as { result?: { message_id?: number } };
  return json.result?.message_id ?? null;
}

export async function sendTelegramMessage(text: string): Promise<boolean> {
  const id = await sendTelegramMessageWithId(text);
  return id !== null;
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

export async function notifyStoryPreview(params: {
  title: string;
  topic: string;
  story: string;
  generateAtLabel: string;
  totalTokens: number;
}): Promise<number | null> {
  const storyPreview =
    params.story.length > 1200 ? `${params.story.slice(0, 1197)}...` : params.story;

  const lines = [
    `<b>Story Prompt Preview (${escapeHtml(params.generateAtLabel)} Run)</b>`,
    '',
    `<b>Title:</b> ${escapeHtml(params.title)}`,
    `<b>Topic:</b> ${escapeHtml(params.topic)}`,
    `<b>OpenCode Tokens:</b> ${params.totalTokens.toLocaleString()}`,
    '',
    `<b>Story:</b>`,
    escapeHtml(storyPreview),
    '',
    `<i>Video generation starts in 15 minutes (${escapeHtml(params.generateAtLabel)}).</i>`,
    `To change the topic, reply: <code>/topic your new idea</code>`,
    `To skip this run, reply: <code>/cancel</code>`,
    `Or edit/finalize in the Admin Dashboard.`,
  ];

  return sendTelegramMessageWithId(lines.join('\n'));
}

export async function checkTelegramOverrideSince(
  afterMessageId: number | null
): Promise<{ action: 'none' } | { action: 'cancel' } | { action: 'topic'; topic: string }> {
  if (!isTelegramConfigured()) return { action: 'none' };

  try {
    const url = `https://api.telegram.org/bot${env.telegramBotToken}/getUpdates?limit=30`;
    const res = await fetch(url);
    if (!res.ok) return { action: 'none' };

    const data = (await res.json()) as {
      result?: Array<{
        message?: {
          message_id: number;
          chat?: { id: number | string };
          text?: string;
        };
      }>;
    };

    const targetChat = String(env.telegramChatId);
    const messages = (data.result || [])
      .map((u) => u.message)
      .filter(
        (m): m is { message_id: number; chat?: { id: number | string }; text?: string } =>
          Boolean(m && String(m.chat?.id) === targetChat && m.text)
      )
      .filter((m) => (afterMessageId ? m.message_id > afterMessageId : true))
      .sort((a, b) => b.message_id - a.message_id);

    for (const msg of messages) {
      const text = (msg.text || '').trim();
      if (/^\/cancel\b/i.test(text)) {
        return { action: 'cancel' };
      }
      const topicMatch = text.match(/^\/topic\s+(.+)/is);
      if (topicMatch && topicMatch[1].trim()) {
        return { action: 'topic', topic: topicMatch[1].trim() };
      }
    }
  } catch (err) {
    console.warn('[Telegram] Failed checking override commands:', err);
  }

  return { action: 'none' };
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
