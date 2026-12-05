import fs from 'fs';
import { google } from 'googleapis';
import { env } from '../config/env';
import { prisma } from '../db/prisma';

function createOAuthClient() {
  if (!env.youtubeClientId || !env.youtubeClientSecret) {
    throw new Error(
      'YouTube OAuth credentials missing. Set YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET in backend/.env'
    );
  }
  return new google.auth.OAuth2(
    env.youtubeClientId,
    env.youtubeClientSecret,
    env.youtubeRedirectUri
  );
}

export function isYouTubeOAuthConfigured(): boolean {
  return Boolean(env.youtubeClientId && env.youtubeClientSecret);
}

export function getYouTubeAuthUrl(): string {
  const oauth2Client = createOAuthClient();
  return oauth2Client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    scope: [
      'https://www.googleapis.com/auth/youtube.upload',
      'https://www.googleapis.com/auth/youtube.readonly',
    ],
  });
}

export async function handleYouTubeCallback(code: string): Promise<{ channelTitle: string }> {
  const oauth2Client = createOAuthClient();
  const { tokens } = await oauth2Client.getToken(code);

  if (!tokens.refresh_token) {
    throw new Error(
      'No refresh_token returned by Google. Revoke app access in Google Account and reconnect with consent.'
    );
  }

  oauth2Client.setCredentials(tokens);
  const youtube = google.youtube({ version: 'v3', auth: oauth2Client });
  const channelRes = await youtube.channels.list({ part: ['snippet'], mine: true });
  const channelTitle =
    channelRes.data.items?.[0]?.snippet?.title || 'Connected YouTube Channel';

  await prisma.integrationSetting.upsert({
    where: { id: 'default' },
    create: {
      id: 'default',
      youtubeRefreshToken: tokens.refresh_token,
      youtubeChannelTitle: channelTitle,
    },
    update: {
      youtubeRefreshToken: tokens.refresh_token,
      youtubeChannelTitle: channelTitle,
    },
  });

  return { channelTitle };
}

export async function getYouTubeConnectionStatus(): Promise<{
  oauthConfigured: boolean;
  connected: boolean;
  channelTitle: string | null;
}> {
  const setting = await prisma.integrationSetting.findUnique({ where: { id: 'default' } });
  return {
    oauthConfigured: isYouTubeOAuthConfigured(),
    connected: Boolean(setting?.youtubeRefreshToken),
    channelTitle: setting?.youtubeChannelTitle || null,
  };
}

export async function uploadVideoToYouTube(params: {
  filePath: string;
  thumbnailPath?: string | null;
  title: string;
  description: string;
  tags: string[];
}): Promise<{ videoId: string; videoUrl: string }> {
  const setting = await prisma.integrationSetting.findUnique({ where: { id: 'default' } });
  if (!setting?.youtubeRefreshToken) {
    throw new Error('YouTube channel is not connected. Connect it in the Admin dashboard first.');
  }

  const oauth2Client = createOAuthClient();
  oauth2Client.setCredentials({ refresh_token: setting.youtubeRefreshToken });

  const youtube = google.youtube({ version: 'v3', auth: oauth2Client });

  const normalizedTitle = params.title.includes('#Shorts')
    ? params.title.slice(0, 100)
    : `${params.title.slice(0, 91)} #Shorts`;

  const normalizedDescription = params.description.includes('#Shorts')
    ? params.description
    : `${params.description}\n\n#Shorts`;

  const response = await youtube.videos.insert({
    part: ['snippet', 'status'],
    requestBody: {
      snippet: {
        title: normalizedTitle,
        description: normalizedDescription,
        tags: params.tags.slice(0, 15),
        categoryId: '24', // Entertainment
      },
      status: {
        privacyStatus: env.youtubePrivacyStatus,
        selfDeclaredMadeForKids: false,
      },
    },
    media: {
      body: fs.createReadStream(params.filePath),
    },
  });

  const videoId = response.data.id;
  if (!videoId) {
    throw new Error('YouTube upload succeeded but no video ID was returned');
  }

  if (params.thumbnailPath && fs.existsSync(params.thumbnailPath)) {
    try {
      await youtube.thumbnails.set({
        videoId,
        media: {
          body: fs.createReadStream(params.thumbnailPath),
        },
      });
    } catch (thumbErr) {
      console.warn(
        '[YouTube] Thumbnail upload skipped (channel may require verification):',
        thumbErr instanceof Error ? thumbErr.message : String(thumbErr)
      );
    }
  }

  return {
    videoId,
    videoUrl: `https://youtube.com/shorts/${videoId}`,
  };
}
