import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

export const env = {
  port: Number(process.env.PORT || 4000),
  frontendUrl: process.env.FRONTEND_URL || 'http://localhost:5173',
  databaseUrl: process.env.DATABASE_URL || 'file:./dev.db',
  adminUsername: process.env.ADMIN_USERNAME || 'admin',
  adminPassword: process.env.ADMIN_PASSWORD || 'changeme123',
  jwtSecret: process.env.JWT_SECRET || 'dev-jwt-secret-change-me',
  appTimezone: process.env.APP_TIMEZONE || 'Asia/Kolkata',
  opencodeBin: process.env.OPENCODE_BIN || 'opencode',
  opencodeApiKey: process.env.OPENCODE_API_KEY || '',
  opencodeModel: process.env.OPENCODE_MODEL || '',
  cloudinaryCloudName: process.env.CLOUDINARY_CLOUD_NAME || '',
  cloudinaryApiKey: process.env.CLOUDINARY_API_KEY || '',
  cloudinaryApiSecret: process.env.CLOUDINARY_API_SECRET || '',
  cloudinaryFolder: process.env.CLOUDINARY_FOLDER || 'ai-yt-shorts',
  youtubeClientId: process.env.YOUTUBE_CLIENT_ID || '',
  youtubeClientSecret: process.env.YOUTUBE_CLIENT_SECRET || '',
  youtubeRedirectUri:
    process.env.YOUTUBE_REDIRECT_URI || 'http://localhost:4000/api/youtube/callback',
  youtubePrivacyStatus: (process.env.YOUTUBE_PRIVACY_STATUS || 'public') as
    | 'public'
    | 'unlisted'
    | 'private',
  telegramBotToken: process.env.TELEGRAM_BOT_TOKEN || '',
  telegramChatId: process.env.TELEGRAM_CHAT_ID || '',
  hfToken: process.env.HF_TOKEN || '',
  pexelsApiKey: process.env.PEXELS_API_KEY || '',
};
