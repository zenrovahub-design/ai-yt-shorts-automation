import { FormEvent, useCallback, useEffect, useState } from 'react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from 'recharts';
import {
  Activity,
  Bell,
  Clock,
  Cloud,
  Cpu,
  ExternalLink,
  Film,
  LogOut,
  Play,
  RefreshCw,
  Send,
  Sparkles,
  Upload,
  Wand2,
  Youtube,
} from 'lucide-react';
import {
  api,
  type AdminUser,
  type OpenCodeModelInfo,
  type OverviewResponse,
  type ShortJob,
} from '../api';

interface DashboardProps {
  admin: AdminUser;
  onLogout: () => void;
}

function StatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    UPLOADED: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    READY_FOR_UPLOAD: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    PENDING_APPROVAL: 'bg-purple-500/15 text-purple-300 border-purple-500/30',
    GENERATING: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
    UPLOADING: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
    FAILED: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
    CANCELLED: 'bg-slate-700/40 text-slate-400 border-slate-600/40',
  };
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${
        styles[status] || 'bg-slate-800 text-slate-300 border-slate-700'
      }`}
    >
      {status.replace(/_/g, ' ')}
    </span>
  );
}

export function Dashboard({ admin, onLogout }: DashboardProps) {
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [shorts, setShorts] = useState<ShortJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [topic, setTopic] = useState('');
  const [uploadImmediately, setUploadImmediately] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [expandedStoryId, setExpandedStoryId] = useState<string | null>(null);
  const [models, setModels] = useState<OpenCodeModelInfo[]>([]);
  const [showModels, setShowModels] = useState(false);
  const [selectedModel, setSelectedModel] = useState('');

  const loadData = useCallback(async (retryOnNetErr = false) => {
    try {
      const [ov, sh] = await Promise.all([api.getOverview(), api.getShorts()]);
      setOverview(ov);
      setShorts(sh.shorts);
      setSelectedModel(ov.integrations.openCode.selectedModel || '');
      setToast((prev) => (prev?.type === 'err' ? null : prev));
    } catch (err) {
      if (retryOnNetErr) {
        setTimeout(() => {
          loadData(false);
        }, 1500);
        return;
      }
      setToast({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to load dashboard data',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  const hasActiveJob = (overview?.activeJobs?.length || 0) > 0;

  useEffect(() => {
    loadData(true);
    api
      .getOpenCodeModels()
      .then((res) => setModels(res.models))
      .catch(() => {});
  }, [loadData]);

  useEffect(() => {
    const timer = setInterval(loadData, hasActiveJob ? 4000 : 15000);
    return () => clearInterval(timer);
  }, [loadData, hasActiveJob]);

  async function handleRefinePrompt() {
    setBusyAction('refine');
    setToast(null);
    try {
      const res = await api.refinePrompt(topic);
      setTopic(res.refinedPrompt);
      setToast({
        type: 'ok',
        text: `Prompt refined via OpenCode (${res.tokensUsed.toLocaleString()} tokens used). Review or click Generate!`,
      });
      await loadData();
    } catch (err) {
      setToast({
        type: 'err',
        text: err instanceof Error ? err.message : 'Prompt refinement failed',
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleGenerate(e: FormEvent) {
    e.preventDefault();
    setBusyAction('generate');
    setToast(null);
    try {
      const res = await api.generateShort(topic, uploadImmediately);
      setToast({ type: 'ok', text: res.message });
      setTopic('');
      setTimeout(loadData, 1500);
    } catch (err) {
      setToast({
        type: 'err',
        text: err instanceof Error ? err.message : 'Generation trigger failed',
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleUploadNow(id: string) {
    setBusyAction(`upload:${id}`);
    setToast(null);
    try {
      const res = await api.uploadShort(id);
      setToast({ type: 'ok', text: `Uploaded to YouTube: ${res.youtubeUrl}` });
      await loadData();
    } catch (err) {
      setToast({
        type: 'err',
        text: err instanceof Error ? err.message : 'YouTube upload failed',
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleFinalizeDraft(id: string, generateNow: boolean) {
    setBusyAction(`finalize:${id}`);
    setToast(null);
    try {
      const res = await api.finalizeShort(id, { generateNow });
      setToast({ type: 'ok', text: res.message });
      await loadData();
    } catch (err) {
      setToast({
        type: 'err',
        text: err instanceof Error ? err.message : 'Finalize failed',
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleConnectYouTube() {
    try {
      const { url } = await api.getYouTubeAuthUrl();
      window.location.href = url;
    } catch (err) {
      setToast({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to start YouTube OAuth',
      });
    }
  }

  async function handleSelectModel(modelId: string) {
    setBusyAction('model');
    try {
      await api.setOpenCodeModel(modelId);
      setSelectedModel(modelId);
      setToast({
        type: 'ok',
        text: modelId
          ? `Active OpenCode model set to "${modelId}" for all manual & scheduled Shorts.`
          : 'Active OpenCode model reset to OpenCode default.',
      });
      await loadData();
    } catch (err) {
      setToast({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to update OpenCode model',
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleToggleModels() {
    if (showModels) {
      setShowModels(false);
      return;
    }
    if (models.length > 0) {
      setShowModels(true);
      return;
    }
    try {
      const res = await api.getOpenCodeModels();
      setModels(res.models);
      setShowModels(true);
    } catch (err) {
      setToast({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to load OpenCode models',
      });
    }
  }

  async function handleTestTelegram() {
    setBusyAction('telegram');
    try {
      await api.testTelegram();
      setToast({ type: 'ok', text: 'Test notification sent to Telegram!' });
    } catch (err) {
      setToast({
        type: 'err',
        text: err instanceof Error ? err.message : 'Telegram test failed',
      });
    } finally {
      setBusyAction(null);
    }
  }

  if (loading && !overview) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950 text-slate-400">
        Loading Admin Dashboard...
      </div>
    );
  }

  const tokens = overview?.tokens;
  const integrations = overview?.integrations;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      {/* Top Navbar */}
      <header className="sticky top-0 z-20 border-b border-slate-800/80 bg-slate-950/90 backdrop-blur">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="h-9 w-9 rounded-lg bg-indigo-600/20 border border-indigo-500/30 flex items-center justify-center text-indigo-400">
              <Sparkles className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-bold text-white">ShortsAI Admin</h1>
              <p className="text-xs text-slate-400">
                Signed in as <span className="text-indigo-300">{admin.username}</span> (Admin)
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {integrations?.youtube.connected ? (
              <div
                title="YouTube is permanently connected in Supabase (one-time setup)"
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-300"
              >
                <Youtube className="h-3.5 w-3.5" />
                {integrations.youtube.channelTitle || 'YouTube Connected'}
                <span className="text-[10px] text-emerald-400/80">(Saved)</span>
              </div>
            ) : (
              <button
                onClick={handleConnectYouTube}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20 px-3 py-1.5 text-xs font-medium transition cursor-pointer"
              >
                <Youtube className="h-3.5 w-3.5" />
                Connect YouTube (One-Time Setup)
              </button>
            )}

            <button
              onClick={handleToggleModels}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 px-3 py-1.5 text-xs font-medium text-indigo-300 transition cursor-pointer"
            >
              <Cpu className="h-3.5 w-3.5" />
              {showModels ? 'Hide Models' : 'OpenCode Models'}
            </button>

            <button
              onClick={handleTestTelegram}
              disabled={busyAction === 'telegram'}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 transition cursor-pointer"
            >
              <Send className="h-3.5 w-3.5 text-sky-400" />
              Test Telegram
            </button>

            <button
              onClick={() => loadData(false)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 transition cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </button>

            <button
              onClick={onLogout}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-300 transition cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
              Logout
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 sm:px-6 py-6 space-y-6">
        {hasActiveJob && (
          <section className="rounded-xl border border-indigo-500/40 bg-indigo-500/10 px-4 py-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <span className="relative flex h-3 w-3 shrink-0">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-indigo-400 opacity-75" />
                  <span className="relative inline-flex rounded-full h-3 w-3 bg-indigo-500" />
                </span>
                <div>
                  <div className="text-sm font-semibold text-indigo-200">
                    Engine Running — {overview!.activeJobs[0].progress ?? 0}%{' '}
                    <span className="font-normal text-indigo-300">
                      ({overview!.activeJobs[0].progressStage ||
                        (overview!.activeJobs[0].status === 'UPLOADING'
                          ? 'Uploading Short to YouTube...'
                          : 'Generating 90s AI Short...')})
                    </span>
                  </div>
                  <div className="text-xs text-indigo-300/80 line-clamp-1">
                    Slot: <span className="font-mono">{overview!.activeJobs[0].scheduleSlot}</span>
                    {overview!.activeJobs[0].title
                      ? ` • ${overview!.activeJobs[0].title}`
                      : overview!.activeJobs[0].topic
                      ? ` • Topic: ${overview!.activeJobs[0].topic}`
                      : ''}
                    {overview!.activeJobs.length > 1
                      ? ` (+${overview!.activeJobs.length - 1} more in queue)`
                      : ''}
                  </div>
                </div>
              </div>
              <span className="text-[11px] font-mono text-indigo-300 bg-indigo-950/60 border border-indigo-500/30 px-2.5 py-1 rounded-md">
                {overview!.activeJobs[0].progress ?? 0}% • Live (4s)
              </span>
            </div>
            <div className="w-full h-2 rounded-full bg-indigo-950/80 overflow-hidden">
              <div
                className="h-full bg-indigo-500 transition-all duration-500"
                style={{ width: `${Math.max(4, overview!.activeJobs[0].progress ?? 0)}%` }}
              />
            </div>
          </section>
        )}

        {toast && (
          <div
            className={`rounded-xl border px-4 py-3 text-sm ${
              toast.type === 'ok'
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
            }`}
          >
            {toast.text}
          </div>
        )}

        {showModels && (
          <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">
                Available OpenCode Models ({models.length})
              </h2>
              <span className="text-xs text-slate-400">
                Set <code className="text-indigo-300">OPENCODE_MODEL=opencode/&lt;id&gt;</code> in backend/.env
              </span>
            </div>
            <div className="max-h-72 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {models.map((m) => {
                const isActive = selectedModel === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    disabled={busyAction === 'model'}
                    onClick={() => handleSelectModel(m.id)}
                    className={`text-left rounded-lg border px-3 py-2 text-xs flex items-center justify-between gap-2 transition cursor-pointer ${
                      isActive
                        ? 'border-indigo-500 bg-indigo-500/15 ring-1 ring-indigo-500/40'
                        : 'border-slate-800 bg-slate-950/80 hover:border-slate-600'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-white truncate">
                        {m.name} {isActive && <span className="text-indigo-300">(Active)</span>}
                      </div>
                      <div className="font-mono text-[11px] text-slate-400 truncate">{m.id}</div>
                    </div>
                    <div className="text-right shrink-0 text-[11px] font-mono">
                      {m.inputPricePerM === 0 && m.outputPricePerM === 0 ? (
                        <span className="text-emerald-400">FREE</span>
                      ) : m.inputPricePerM !== null ? (
                        <span className="text-slate-300">
                          ${m.inputPricePerM}/${m.outputPricePerM}/M
                        </span>
                      ) : (
                        <span className="text-slate-500">-</span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* KPI Cards */}
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <div className="flex items-center justify-between text-slate-400 text-xs mb-2">
              <span>OpenCode Tokens Used</span>
              <Cpu className="h-4 w-4 text-indigo-400" />
            </div>
            <div className="text-2xl font-bold text-white">
              {(tokens?.totalTokens || 0).toLocaleString()}
            </div>
            <div className="mt-1 text-xs text-slate-400">
              In: {(tokens?.inputTokens || 0).toLocaleString()} • Out:{' '}
              {(tokens?.outputTokens || 0).toLocaleString()}
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <div className="flex items-center justify-between text-slate-400 text-xs mb-2">
              <span>Generated Shorts</span>
              <Film className="h-4 w-4 text-amber-400" />
            </div>
            <div className="text-2xl font-bold text-white">{overview?.stats.totalShorts || 0}</div>
            <div className="mt-1 text-xs text-slate-400">
              Queued for 11 PM: {overview?.stats.readyShorts || 0} • Failed:{' '}
              {overview?.stats.failedShorts || 0}
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <div className="flex items-center justify-between text-slate-400 text-xs mb-2">
              <span>Uploaded to YouTube</span>
              <Youtube className="h-4 w-4 text-rose-400" />
            </div>
            <div className="text-2xl font-bold text-white">
              {overview?.stats.uploadedShorts || 0}
            </div>
            <div className="mt-1 text-xs text-slate-400">
              OpenCode Runs: {tokens?.totalRuns || 0}
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <div className="flex items-center justify-between text-slate-400 text-xs mb-2">
              <span>Integrations Status</span>
              <Activity className="h-4 w-4 text-emerald-400" />
            </div>
            <div className="flex flex-wrap gap-1.5 mt-1">
              <span
                className={`text-xs px-2 py-0.5 rounded border ${
                  integrations?.openCode.available
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                    : 'border-rose-500/30 bg-rose-500/10 text-rose-300'
                }`}
              >
                OpenCode {integrations?.openCode.available ? 'OK' : 'Missing'}
              </span>
              <span
                className={`text-xs px-2 py-0.5 rounded border ${
                  integrations?.cloudinary.configured
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                    : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                }`}
              >
                Cloudinary
              </span>
              <span
                className={`text-xs px-2 py-0.5 rounded border ${
                  integrations?.telegram.configured
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                    : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                }`}
              >
                Telegram
              </span>
            </div>
          </div>
        </section>

        {/* Token Chart + Schedule + Manual Trigger */}
        <section className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 rounded-xl border border-slate-800 bg-slate-900/70 p-5">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h2 className="text-sm font-semibold text-white">
                  OpenCode AI Token Usage (Daily)
                </h2>
                <p className="text-xs text-slate-400">
                  Input vs Output tokens consumed across story generations
                </p>
              </div>
              {tokens && tokens.costUsd > 0 && (
                <span className="text-xs font-mono text-emerald-300 bg-emerald-500/10 border border-emerald-500/20 px-2.5 py-1 rounded-md">
                  Est. Cost: ${tokens.costUsd.toFixed(4)}
                </span>
              )}
            </div>

            <div className="h-60">
              {tokens && tokens.daily.length > 0 ? (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={tokens.daily}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                    <XAxis dataKey="date" stroke="#94a3b8" fontSize={11} />
                    <YAxis stroke="#94a3b8" fontSize={11} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#0f172a',
                        borderColor: '#334155',
                        borderRadius: '8px',
                        fontSize: '12px',
                      }}
                    />
                    <Bar dataKey="inputTokens" name="Input Tokens" fill="#6366f1" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="outputTokens" name="Output Tokens" fill="#10b981" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              ) : (
                <div className="h-full flex items-center justify-center text-xs text-slate-500">
                  No OpenCode token usage recorded yet. Generate your first Short to see analytics.
                </div>
              )}
            </div>
          </div>

          <div className="space-y-4">
            {/* Manual Trigger */}
            <form
              onSubmit={handleGenerate}
              className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-3"
            >
              <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                <Play className="h-4 w-4 text-indigo-400" />
                Manual 90s Short Trigger
              </h2>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  OpenCode Model (used for Manual &amp; Scheduled runs)
                </label>
                <select
                  value={selectedModel}
                  disabled={busyAction === 'model'}
                  onChange={(e) => handleSelectModel(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-indigo-500 focus:outline-none"
                >
                  <option value="">Default OpenCode Model</option>
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} ({m.id})
                      {m.inputPricePerM === 0 && m.outputPricePerM === 0 ? ' — FREE' : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-[11px] text-slate-400">
                    Story Topic / Prompt
                  </label>
                  <button
                    type="button"
                    disabled={busyAction === 'refine' || busyAction === 'generate'}
                    onClick={handleRefinePrompt}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-400 hover:text-indigo-300 disabled:opacity-50 cursor-pointer"
                  >
                    <Wand2 className="h-3 w-3" />
                    {busyAction === 'refine' ? 'Refining...' : 'Refine My Prompt'}
                  </button>
                </div>
                <textarea
                  rows={3}
                  value={topic}
                  onChange={(e) => setTopic(e.target.value)}
                  placeholder="Optional story topic or rough idea (leave blank for AI, or type an idea & click Refine My Prompt)"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none resize-y"
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={uploadImmediately}
                  onChange={(e) => setUploadImmediately(e.target.checked)}
                  className="rounded border-slate-700 bg-slate-950 text-indigo-600"
                />
                Upload to YouTube immediately after generation
              </label>
              <button
                type="submit"
                disabled={busyAction === 'generate'}
                className="w-full rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-3 py-2 text-xs font-semibold text-white transition cursor-pointer"
              >
                {busyAction === 'generate' ? 'Starting...' : 'Generate 90s Short Now'}
              </button>
            </form>

            {/* Daily Schedule */}
            <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                  <Clock className="h-4 w-4 text-amber-400" />
                  Automated Daily Schedule
                </h2>
                {hasActiveJob && (
                  <span className="text-[10px] font-medium px-2 py-0.5 rounded-full border border-amber-500/30 bg-amber-500/10 text-amber-300">
                    Paused (Engine Running)
                  </span>
                )}
              </div>
              <div className="space-y-2.5">
                {overview?.schedules.map((s) => (
                  <div
                    key={s.id}
                    className={`rounded-lg border p-2.5 ${
                      s.deferred
                        ? 'border-amber-500/40 bg-amber-500/5'
                        : 'border-slate-800 bg-slate-950/70'
                    }`}
                  >
                    <div className="flex items-center justify-between text-xs font-medium text-white gap-2">
                      <span>{s.label}</span>
                      <span className="font-mono text-[10px] text-slate-400 shrink-0">
                        {s.timezone}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-400 leading-relaxed">
                      {s.description}
                    </p>
                    {s.todayNote && (
                      <div className="mt-1.5 text-[11px] font-medium text-amber-300">
                        {s.todayNote}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Generated Shorts & Stories (Cloudinary) */}
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-white flex items-center gap-2">
              <Cloud className="h-4 w-4 text-sky-400" />
              Generated AI YouTube Shorts &amp; Stories (Cloudinary)
            </h2>
            <span className="text-xs text-slate-400">{shorts.length} total</span>
          </div>

          {shorts.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 bg-slate-900/40 p-10 text-center text-sm text-slate-500">
              No Shorts generated yet. Use &ldquo;Generate 90s Short Now&rdquo; or wait for the 6:00 PM / 3:00 AM cron job.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              {shorts.map((short) => {
                const isExpanded = expandedStoryId === short.id;
                return (
                  <article
                    key={short.id}
                    className="rounded-xl border border-slate-800 bg-slate-900/70 overflow-hidden flex flex-col"
                  >
                    {short.cloudinaryUrl ? (
                      <div className="bg-black aspect-[9/16] max-h-80 w-full flex items-center justify-center">
                        <video
                          src={short.cloudinaryUrl}
                          poster={short.thumbnailUrl || undefined}
                          controls
                          className="h-full w-full object-contain"
                        />
                      </div>
                    ) : (
                      <div className="aspect-[9/16] max-h-56 w-full bg-slate-950 flex flex-col items-center justify-center gap-2 px-6 text-center text-xs text-slate-400">
                        {short.status === 'GENERATING' || short.status === 'UPLOADING' ? (
                          <>
                            <div className="text-lg font-bold text-indigo-300">
                              {short.progress ?? 0}%
                            </div>
                            <div className="w-full max-w-[180px] h-1.5 rounded-full bg-slate-800 overflow-hidden">
                              <div
                                className="h-full bg-indigo-500 transition-all duration-500"
                                style={{ width: `${Math.max(4, short.progress ?? 0)}%` }}
                              />
                            </div>
                            <div className="text-[11px] text-slate-400">
                              {short.progressStage || 'Generating video...'}
                            </div>
                          </>
                        ) : (
                          'No video available'
                        )}
                      </div>
                    )}

                    <div className="p-4 flex-1 flex flex-col gap-3">
                      <div className="flex items-center justify-between gap-2">
                        <StatusBadge status={short.status} />
                        <span className="text-[11px] font-mono text-slate-400">
                          {short.scheduleSlot}
                        </span>
                      </div>

                      <div>
                        <h3 className="text-sm font-semibold text-white line-clamp-2">
                          {short.title ||
                            (short.status === 'GENERATING'
                              ? 'Generating title & story with OpenCode AI...'
                              : short.topic || 'Untitled AI Short')}
                        </h3>
                        <div className="mt-1 flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
                          <span>Tokens: {short.totalTokensUsed.toLocaleString()}</span>
                          {short.durationSeconds && (
                            <span>{Math.round(short.durationSeconds)}s</span>
                          )}
                          {short.telegramNotified && (
                            <span className="inline-flex items-center gap-1 text-sky-400">
                              <Bell className="h-3 w-3" /> Telegram Sent
                            </span>
                          )}
                        </div>
                      </div>

                      {short.story && (
                        <div className="rounded-lg bg-slate-950/80 border border-slate-800 p-3 text-xs text-slate-300">
                          <div className="font-semibold text-slate-400 mb-1">AI Story:</div>
                          <p className={isExpanded ? 'whitespace-pre-wrap' : 'line-clamp-4'}>
                            {short.story}
                          </p>
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedStoryId(isExpanded ? null : short.id)
                            }
                            className="mt-1.5 text-[11px] text-indigo-400 hover:text-indigo-300 cursor-pointer"
                          >
                            {isExpanded ? 'Show less' : 'Read full story'}
                          </button>
                        </div>
                      )}

                      {short.description && (
                        <div className="rounded-lg bg-slate-950/60 border border-slate-800/80 p-2.5 text-[11px] text-slate-300">
                          <div className="font-semibold text-slate-400 mb-0.5">
                            YouTube Description:
                          </div>
                          <p className="line-clamp-3 whitespace-pre-wrap text-slate-400">
                            {short.description}
                          </p>
                        </div>
                      )}

                      {short.tags && short.tags.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {short.tags.slice(0, 10).map((tag, idx) => (
                            <span
                              key={`${short.id}-tag-${idx}`}
                              className="rounded bg-slate-800/90 border border-slate-700/70 px-1.5 py-0.5 text-[10px] text-slate-300"
                            >
                              #{tag.replace(/^#/, '')}
                            </span>
                          ))}
                        </div>
                      )}

                      {short.errorMessage && (
                        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-[11px] text-rose-300">
                          {short.errorMessage}
                        </div>
                      )}

                      <div className="mt-auto pt-2 flex flex-wrap items-center gap-2">
                        {short.cloudinaryUrl && (
                          <a
                            href={short.cloudinaryUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 px-2.5 py-1.5 text-xs text-slate-200"
                          >
                            <Cloud className="h-3.5 w-3.5 text-sky-400" />
                            Cloudinary
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        )}

                        {short.youtubeUrl && (
                          <a
                            href={short.youtubeUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded-md border border-rose-500/30 bg-rose-500/15 hover:bg-rose-500/25 px-2.5 py-1.5 text-xs text-rose-200"
                          >
                            <Youtube className="h-3.5 w-3.5" />
                            YouTube
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        )}

                        {(short.status === 'PENDING_APPROVAL') && (
                          <button
                            type="button"
                            disabled={busyAction === `finalize:${short.id}`}
                            onClick={() => handleFinalizeDraft(short.id, true)}
                            className="inline-flex items-center gap-1 rounded-md bg-purple-600 hover:bg-purple-500 disabled:opacity-50 px-2.5 py-1.5 text-xs font-medium text-white cursor-pointer"
                          >
                            <Play className="h-3.5 w-3.5" />
                            {busyAction === `finalize:${short.id}`
                              ? 'Generating...'
                              : 'Finalize & Generate Now'}
                          </button>
                        )}

                        {(short.status === 'READY_FOR_UPLOAD' || short.status === 'FAILED') &&
                          short.cloudinaryUrl && (
                            <button
                              type="button"
                              disabled={busyAction === `upload:${short.id}`}
                              onClick={() => handleUploadNow(short.id)}
                              className="inline-flex items-center gap-1 rounded-md bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-2.5 py-1.5 text-xs font-medium text-white cursor-pointer"
                            >
                              <Upload className="h-3.5 w-3.5" />
                              {busyAction === `upload:${short.id}`
                                ? 'Uploading...'
                                : 'Upload to YT'}
                            </button>
                          )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
