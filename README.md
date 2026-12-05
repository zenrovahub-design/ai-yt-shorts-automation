# AI YouTube Shorts Generator & Auto-Uploader (OpenCode AI)

Full-stack Node.js + React (Admin-only) application that generates 90-second story-driven YouTube Shorts using **OpenCode AI**, stores videos on **Cloudinary**, auto-uploads to **YouTube**, sends **Telegram** notifications, and tracks **OpenCode token usage** and generated stories in an Admin dashboard.

## Daily Automated Schedule
- **6:15 PM** (`15 18 * * *`): Sends OpenCode story prompt preview to Telegram (15 mins early).
- **6:30 PM** (`30 18 * * *`): Finalizes story, renders a `1080x1920` MP4 with voiceover & captions, uploads to Cloudinary, and queues it for 11:00 PM.
- **11:00 PM** (`0 23 * * *`): Auto-uploads the 6:30 PM Short to YouTube and sends a Telegram notification.
- **2:45 AM** (`45 2 * * *`) & **3:00 AM** (`0 3 * * *`): Sends 15-min Telegram preview, then generates a 90-second Short, stores on Cloudinary, immediately uploads to YouTube, and notifies Telegram.

## Local Development
1. Install dependencies:
   ```bash
   npm run install:all
   ```
2. Configure `backend/.env` (see `backend/.env.example`).
3. Initialize Supabase PostgreSQL (set `DATABASE_URL` and `DIRECT_URL` in `backend/.env` first):
   ```bash
   npm --prefix backend run db:generate
   npm --prefix backend run db:push
   ```
4. Start both servers:
   ```bash
   npm run dev:backend
   npm run dev:frontend
   ```

## Production Deployment (Render + Vercel)

### 1. Backend on Render
1. Push this repo to GitHub.
2. On Render, create a **New Blueprint** (uses `render.yaml`) or **New Web Service**:
   - **Root Directory**: `backend`
   - **Build Command**: `npm install && npm install -g opencode-ai && npm run db:generate && npm run db:push && npm run build`
   - **Start Command**: `npm run start`
   - **Health Check Path**: `/api/health`
3. Set all environment variables on Render:
   - `NODE_ENV=production`
   - `APP_TIMEZONE=Asia/Kolkata`
   - `FRONTEND_URL=https://<your-vercel-app>.vercel.app`
   - `ADMIN_USERNAME` / `ADMIN_PASSWORD` / `JWT_SECRET`
   - `DATABASE_URL` & `DIRECT_URL` (from Supabase → Settings → Database → Connection string)
   - `OPENCODE_API_KEY`
   - `CLOUDINARY_CLOUD_NAME` / `CLOUDINARY_API_KEY` / `CLOUDINARY_API_SECRET`
   - `YOUTUBE_CLIENT_ID` / `YOUTUBE_CLIENT_SECRET`
   - `YOUTUBE_REDIRECT_URI=https://<your-render-service>.onrender.com/api/youtube/callback`
   - `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID`
4. In **Google Cloud Console → Credentials → OAuth Client**, add `https://<your-render-service>.onrender.com/api/youtube/callback` to **Authorized redirect URIs**.

### 2. Frontend on Vercel
1. On Vercel, import the same GitHub repo:
   - **Root Directory**: `frontend`
   - **Framework Preset**: `Vite`
   - **Build Command**: `npm run build`
   - **Output Directory**: `dist`
2. Add Environment Variable on Vercel:
   - `VITE_API_URL=https://<your-render-service>.onrender.com`
3. Deploy, open `https://<your-vercel-app>.vercel.app`, sign in as Admin, and click **Connect YouTube** once.
