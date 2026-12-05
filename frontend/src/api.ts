export interface AdminUser {
  username: string;
  role: 'admin';
}

export interface TokenUsageLog {
  id: string;
  shortJobId: string | null;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
  costUsd: number;
  createdAt: string;
  shortJob?: {
    id: string;
    title: string | null;
    scheduleSlot: string;
    status: string;
  } | null;
}

export interface ShortJob {
  id: string;
  scheduleSlot: 'EVENING_6PM' | 'NIGHT_3AM' | 'MANUAL' | string;
  status: 'GENERATING' | 'READY_FOR_UPLOAD' | 'UPLOADING' | 'UPLOADED' | 'FAILED' | string;
  progress?: number;
  progressStage?: string | null;
  topic: string | null;
  title: string | null;
  story: string | null;
  description: string | null;
  tags: string[];
  durationSeconds: number | null;
  cloudinaryUrl: string | null;
  cloudinaryPublicId: string | null;
  thumbnailUrl: string | null;
  youtubeVideoId: string | null;
  youtubeUrl: string | null;
  telegramNotified: boolean;
  errorMessage: string | null;
  scheduledUploadAt: string | null;
  uploadedAt: string | null;
  createdAt: string;
  totalTokensUsed: number;
}

export interface OpenCodeModelInfo {
  id: string;
  name: string;
  inputPricePerM: number | null;
  outputPricePerM: number | null;
}

export interface OverviewResponse {
  stats: {
    totalShorts: number;
    uploadedShorts: number;
    readyShorts: number;
    failedShorts: number;
  };
  activeJobs: Array<{
    id: string;
    scheduleSlot: string;
    status: string;
    progress: number;
    progressStage: string | null;
    title: string | null;
    topic: string | null;
    createdAt: string;
  }>;
  tokens: {
    totalRuns: number;
    inputTokens: number;
    outputTokens: number;
    reasoningTokens: number;
    cacheReadTokens: number;
    totalTokens: number;
    costUsd: number;
    daily: Array<{
      date: string;
      inputTokens: number;
      outputTokens: number;
      totalTokens: number;
    }>;
    recentLogs: TokenUsageLog[];
  };
  integrations: {
    openCode: { available: boolean; version?: string; error?: string; selectedModel?: string };
    cloudinary: { configured: boolean };
    telegram: { configured: boolean };
    youtube: { oauthConfigured: boolean; connected: boolean; channelTitle: string | null };
  };
  schedules: Array<{
    id: string;
    label: string;
    cron: string;
    timezone: string;
    description: string;
    paused?: boolean;
    deferred?: boolean;
    todayNote?: string | null;
  }>;
}

const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');
const TOKEN_STORAGE_KEY = 'shorts_admin_jwt';

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const storedToken = localStorage.getItem(TOKEN_STORAGE_KEY);
  const res = await fetch(`${API_BASE}${url}`, {
    ...options,
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(storedToken ? { Authorization: `Bearer ${storedToken}` } : {}),
      ...(options?.headers || {}),
    },
  });

  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export const api = {
  me: () => request<{ admin: AdminUser }>('/api/auth/me'),
  login: async (username: string, password: string) => {
    const res = await request<{ admin: AdminUser; token?: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    if (res.token) {
      localStorage.setItem(TOKEN_STORAGE_KEY, res.token);
    }
    return res;
  },
  logout: async () => {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    return request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
  },
  getOverview: () => request<OverviewResponse>('/api/admin/overview'),
  getShorts: () => request<{ shorts: ShortJob[] }>('/api/admin/shorts'),
  generateShort: (topic?: string, uploadImmediately?: boolean) =>
    request<{ ok: boolean; message: string }>('/api/admin/shorts/generate', {
      method: 'POST',
      body: JSON.stringify({ topic, uploadImmediately }),
    }),
  uploadShort: (id: string) =>
    request<{ ok: boolean; youtubeVideoId: string; youtubeUrl: string }>(
      `/api/admin/shorts/${id}/upload`,
      { method: 'POST' }
    ),
  finalizeShort: (
    id: string,
    payload: { topic?: string; title?: string; story?: string; generateNow?: boolean }
  ) =>
    request<{ ok: boolean; message: string }>(`/api/admin/shorts/${id}/finalize`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  getYouTubeAuthUrl: () => request<{ url: string }>('/api/youtube/auth-url'),
  getOpenCodeModels: () => request<{ models: OpenCodeModelInfo[] }>('/api/admin/opencode/models'),
  setOpenCodeModel: (model: string) =>
    request<{ ok: boolean; selectedModel: string }>('/api/admin/opencode/model', {
      method: 'PUT',
      body: JSON.stringify({ model }),
    }),
  refinePrompt: (prompt: string) =>
    request<{ refinedPrompt: string; tokensUsed: number }>('/api/admin/opencode/refine-prompt', {
      method: 'POST',
      body: JSON.stringify({ prompt }),
    }),
  testTelegram: () => request<{ ok: boolean }>('/api/admin/telegram/test', { method: 'POST' }),
};
