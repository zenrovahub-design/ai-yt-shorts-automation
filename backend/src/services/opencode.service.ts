import { spawn } from 'child_process';
import { z } from 'zod';
import { env } from '../config/env';
import { prisma } from '../db/prisma';

const SceneSchema = z.object({
  narration: z.string().min(1),
  visualPrompt: z.string().min(1),
  caption: z.string().min(1),
  cameraMotion: z
    .enum(['zoom_in', 'pan_left', 'pan_right', 'tilt_up', 'tilt_down'])
    .optional(),
});

const GeneratedStorySchema = z.object({
  title: z.string().min(3).max(100),
  thumbnailText: z.string().min(2).max(50).optional(),
  topic: z.string().min(2),
  story: z.string().min(50),
  description: z.string().min(10),
  tags: z.array(z.string()).min(1).max(20),
  scenes: z.array(SceneSchema).min(4).max(8),
});

export type GeneratedStory = z.infer<typeof GeneratedStorySchema>;

export interface OpenCodeTokenMetrics {
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
  costUsd: number;
  rawSummary: string;
}

export interface OpenCodeGenerationResult {
  story: GeneratedStory;
  tokens: OpenCodeTokenMetrics;
}

function buildStoryPrompt(customTopic?: string): string {
  const topicInstruction = customTopic
    ? `Topic focus: "${customTopic}".`
    : 'Pick a captivating, original, high-retention story topic (e.g. an astonishing true-style mystery, sci-fi twist, historical micro-story, or psychological thriller).';

  return [
    'You are a viral YouTube Shorts storyteller.',
    topicInstruction,
    'Write a 90-second narrated YouTube Short story (around 210 to 235 words total across all scenes so it takes ~85-90 seconds when spoken).',
    'Split the story into exactly 6 sequential scenes.',
    'Return ONLY valid raw JSON (no markdown fences, no commentary) matching this exact schema:',
    '{',
    '  "title": "Catchy high-CTR YouTube Shorts title under 75 chars including #Shorts",',
    '  "thumbnailText": "Punchy 2-5 word hook text for the thumbnail (e.g. DONT LOOK BACK)",',
    '  "topic": "Short 2-4 word topic label",',
    '  "story": "The complete cohesive story text combining all scenes",',
    '  "description": "SEO-optimized YouTube Shorts description (2-3 engaging sentences + CTA to subscribe + 5 relevant hashtags including #Shorts #StoryTime)",',
    '  "tags": ["youtube shorts", "storytime", "ai story", "thriller", "mystery", "viral shorts", "90 second story", "suspense", "plot twist", "short film"],',
    '  "scenes": [',
    '    {',
    '      "narration": "Spoken narration for this ~15s scene (35-40 words)",',
    '      "visualPrompt": "3D Pixar animated style scene prompt: expressive 3D cartoon character, emotion/pose, detailed surroundings, dramatic lighting, camera angle (e.g. close-up low-angle shot of a shocked 3D Pixar style man in a hoodie looking at a glowing phone in a dark rainy street, cinematic lighting)",',
    '      "caption": "Punchy 6-10 word on-screen hook/caption for this scene",',
    '      "cameraMotion": "zoom_in | pan_left | pan_right | tilt_up | tilt_down"',
    '    }',
    '  ]',
    '}',
  ].join('\n');
}

function extractJsonObject(text: string): unknown {
  const cleaned = text
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();

  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
    throw new Error('OpenCode response did not contain a valid JSON object');
  }
  return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
}

export async function getSelectedOpenCodeModel(): Promise<string> {
  const setting = await prisma.integrationSetting.findUnique({ where: { id: 'default' } });
  return setting?.selectedOpenCodeModel || env.opencodeModel || '';
}

function normalizeModelArg(modelId: string): string {
  const trimmed = modelId.trim();
  if (!trimmed) return '';
  return trimmed.includes('/') ? trimmed : `opencode/${trimmed}`;
}

function stripProviderPrefix(modelId: string): string {
  const trimmed = modelId.trim();
  if (!trimmed) return 'gpt-6-luna';
  return trimmed.includes('/') ? trimmed.split('/').slice(1).join('/') : trimmed;
}

async function runOpenCodeZenApi(
  prompt: string,
  modelOverride?: string,
  jsonMode = false
): Promise<{ combinedText: string; tokens: OpenCodeTokenMetrics }> {
  const rawModel = modelOverride?.trim() || (await getSelectedOpenCodeModel());
  const modelId = stripProviderPrefix(rawModel);

  const body: Record<string, unknown> = {
    model: modelId,
    messages: [{ role: 'user', content: prompt }],
  };
  if (jsonMode) {
    body.response_format = { type: 'json_object' };
  }

  let res: Response | null = null;
  let lastFetchErr: unknown = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      res = await fetch('https://opencode.ai/zen/go/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.opencodeApiKey}`,
          'Content-Type': 'application/json',
          'x-opencode-session': `shortsai-${Date.now()}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(120_000),
      });
      if (res.status < 500 || attempt === 2) break;
    } catch (err) {
      lastFetchErr = err;
      if (attempt === 2) throw err;
    }
  }
  if (!res) {
    throw lastFetchErr instanceof Error ? lastFetchErr : new Error('OpenCode API request failed');
  }

  const data = (await res.json().catch(() => ({}))) as {
    error?: { message?: string; type?: string };
    choices?: Array<{ message?: { content?: string } }>;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      total_tokens?: number;
      completion_tokens_details?: { reasoning_tokens?: number };
      prompt_tokens_details?: { cached_tokens?: number };
    };
    model?: string;
  };

  if (!res.ok || data.error) {
    const errMsg = data.error?.message || `OpenCode API returned HTTP ${res.status}`;
    throw new Error(
      `${data.error?.type ? `${data.error.type}: ` : ''}${errMsg} (model: ${modelId})`
    );
  }

  const combinedText = data.choices?.[0]?.message?.content?.trim() || '';
  if (!combinedText) {
    throw new Error(`OpenCode API returned empty content for model ${modelId}`);
  }

  const inputTokens = Number(data.usage?.prompt_tokens || 0);
  const outputTokens = Number(data.usage?.completion_tokens || 0);
  const reasoningTokens = Number(data.usage?.completion_tokens_details?.reasoning_tokens || 0);
  const cacheReadTokens = Number(data.usage?.prompt_tokens_details?.cached_tokens || 0);
  const totalTokens = Number(data.usage?.total_tokens || inputTokens + outputTokens);

  return {
    combinedText,
    tokens: {
      provider: 'opencode',
      model: data.model || modelId,
      inputTokens,
      outputTokens,
      reasoningTokens,
      cacheReadTokens,
      totalTokens,
      costUsd: 0,
      rawSummary: JSON.stringify({
        api: 'zen-chat-completions',
        model: data.model || modelId,
        inputTokens,
        outputTokens,
        reasoningTokens,
        cacheReadTokens,
        totalTokens,
      }),
    },
  };
}

export async function generateStoryWithOpenCode(
  customTopic?: string,
  modelOverride?: string
): Promise<OpenCodeGenerationResult> {
  const prompt = buildStoryPrompt(customTopic);
  const { combinedText, tokens } = env.opencodeApiKey
    ? await runOpenCodeZenApi(prompt, modelOverride, true)
    : await runOpenCodeCli(prompt, modelOverride);
  const parsedJson = extractJsonObject(combinedText);
  const story = GeneratedStorySchema.parse(parsedJson);

  return { story, tokens };
}

export async function refineStoryPromptWithOpenCode(
  rawPrompt: string,
  modelOverride?: string
): Promise<{ refinedPrompt: string; tokens: OpenCodeTokenMetrics }> {
  const instruction = [
    'You are an expert YouTube Shorts viral scriptwriter and prompt engineer.',
    'Take the user\'s rough story idea below and refine it into a vivid, high-retention 90-second YouTube Shorts story prompt.',
    'Include: a 3-second scroll-stopping hook, central mystery/conflict, escalating tension, and a memorable twist ending.',
    'Return ONLY the refined prompt text in 3-5 concise sentences (no markdown, no quotes, no commentary).',
    '',
    `Rough idea: ${rawPrompt.trim() || 'A surprising, mind-bending mystery story'}`,
  ].join('\n');

  const { combinedText, tokens } = env.opencodeApiKey
    ? await runOpenCodeZenApi(instruction, modelOverride, false)
    : await runOpenCodeCli(instruction, modelOverride);
  const refinedPrompt = combinedText.replace(/^["'`]+|["'`]+$/g, '').trim();
  return { refinedPrompt, tokens };
}

export async function generateSceneSvgWithOpenCode(
  visualPrompt: string,
  modelOverride?: string
): Promise<string | null> {
  const instruction = [
    'Create a rich, expressive, 3D-shaded cartoon SVG illustration for a vertical YouTube Short scene.',
    `Scene description: ${visualPrompt}`,
    'Requirements:',
    '- Root element: <svg xmlns="http://www.w3.org/2000/svg" width="864" height="1536" viewBox="0 0 864 1536">',
    '- Use <defs> with linearGradient and radialGradient for 3D spherical shading, rim lighting, and depth.',
    '- Draw the main character clearly (head, expressive eyes/eyebrows/mouth, hair, outfit, hands/props) and rich surroundings (buildings/room/nature, sky/lights, foreground/background layers).',
    '- Do NOT include any <text> elements or words inside the SVG.',
    '- Keep the lower 300px clean/darker for video captions.',
    '- Return ONLY raw <svg ...>...</svg> with no markdown fences and no commentary.',
  ].join('\n');

  try {
    const { combinedText } = env.opencodeApiKey
      ? await runOpenCodeZenApi(instruction, modelOverride, false)
      : await runOpenCodeCli(instruction, modelOverride);

    const start = combinedText.indexOf('<svg');
    const end = combinedText.lastIndexOf('</svg>');
    if (start === -1 || end === -1 || end <= start) return null;
    return combinedText.slice(start, end + 6);
  } catch (err) {
    console.warn('[OpenCode SVG] Failed:', err instanceof Error ? err.message : String(err));
    return null;
  }
}

async function runOpenCodeCli(
  prompt: string,
  modelOverride?: string
): Promise<{ combinedText: string; tokens: OpenCodeTokenMetrics }> {
  const rawModel = modelOverride?.trim() || (await getSelectedOpenCodeModel());
  const effectiveModel = normalizeModelArg(rawModel);

  const args = ['run', '--format', 'json'];
  if (effectiveModel) {
    args.push('-m', effectiveModel);
  }
  args.push(prompt);

  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];

  await new Promise<void>((resolve, reject) => {
    const childEnv = {
      ...process.env,
      ...(env.opencodeApiKey ? { OPENCODE_API_KEY: env.opencodeApiKey } : {}),
    };

    const child = spawn(env.opencodeBin, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      shell: process.platform === 'win32',
      env: childEnv,
    });

    const TWO_AND_HALF_HOURS_MS = 2.5 * 60 * 60 * 1000;
    const timeout = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error('OpenCode CLI timed out after 2.5 hours'));
    }, TWO_AND_HALF_HOURS_MS);

    child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk.toString('utf8')));

    child.on('error', (err) => {
      clearTimeout(timeout);
      reject(new Error(`Failed to launch OpenCode CLI (${env.opencodeBin}): ${err.message}`));
    });

    child.on('close', (code) => {
      clearTimeout(timeout);
      if (code !== 0) {
        const stderrText = stderrChunks.join('').trim();
        reject(new Error(`OpenCode CLI exited with code ${code}: ${stderrText || 'Unknown error'}`));
        return;
      }
      resolve();
    });
  });

  const rawOutput = stdoutChunks.join('');
  const lines = rawOutput
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let textParts: string[] = [];
  let provider = 'opencode';
  let model = effectiveModel || 'default';
  let inputTokens = 0;
  let outputTokens = 0;
  let reasoningTokens = 0;
  let cacheReadTokens = 0;
  let costUsd = 0;

  for (const line of lines) {
    try {
      const event = JSON.parse(line) as Record<string, unknown>;
      const type = String(event.type || '');

      if (type === 'error') {
        const errObj = event.error as Record<string, unknown> | undefined;
        const msg =
          (typeof errObj?.message === 'string' && errObj.message) ||
          (typeof event.message === 'string' && event.message) ||
          JSON.stringify(event);
        throw new Error(`OpenCode error: ${msg}`);
      }

      if (type === 'text' && event.part && typeof event.part === 'object') {
        const part = event.part as Record<string, unknown>;
        if (typeof part.text === 'string') {
          textParts.push(part.text);
        }
      }

      if (typeof event.text === 'string' && !type) {
        textParts.push(event.text);
      }

      // OpenCode emits token usage on step_finish / message events
      const partObj = (event.part as Record<string, unknown> | undefined) || event;
      const tokensObj = partObj.tokens as Record<string, unknown> | undefined;
      if (tokensObj) {
        inputTokens += Number(tokensObj.input || 0);
        outputTokens += Number(tokensObj.output || 0);
        reasoningTokens += Number(tokensObj.reasoning || 0);
        const cache = tokensObj.cache as Record<string, unknown> | undefined;
        if (cache) {
          cacheReadTokens += Number(cache.read || 0);
        }
      }
      if (typeof partObj.cost === 'number') {
        costUsd += partObj.cost;
      }
      if (typeof partObj.providerID === 'string') {
        provider = partObj.providerID;
      }
      if (typeof partObj.modelID === 'string') {
        model = partObj.modelID;
      }
    } catch {
      // Non-JSON line in stdout; append as raw text fallback
      textParts.push(line);
    }
  }

  const combinedText = textParts.join('\n').trim() || rawOutput.trim();
  const totalTokens = inputTokens + outputTokens + reasoningTokens;

  return {
    combinedText,
    tokens: {
      provider,
      model,
      inputTokens,
      outputTokens,
      reasoningTokens,
      cacheReadTokens,
      totalTokens,
      costUsd,
      rawSummary: JSON.stringify({
        eventsCount: lines.length,
        provider,
        model,
        inputTokens,
        outputTokens,
        reasoningTokens,
        cacheReadTokens,
        totalTokens,
        costUsd,
      }),
    },
  };
}

export async function checkOpenCodeStatus(): Promise<{ available: boolean; version?: string; error?: string }> {
  return new Promise((resolve) => {
    const childEnv = {
      ...process.env,
      ...(env.opencodeApiKey ? { OPENCODE_API_KEY: env.opencodeApiKey } : {}),
    };
    const child = spawn(env.opencodeBin, ['--version'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      shell: process.platform === 'win32',
      env: childEnv,
    });
    let out = '';
    let errOut = '';
    child.stdout.on('data', (d: Buffer) => {
      out += d.toString('utf8');
    });
    child.stderr.on('data', (d: Buffer) => {
      errOut += d.toString('utf8');
    });
    child.on('error', (err) => {
      resolve({ available: false, error: err.message });
    });
    child.on('close', (code) => {
      if (code === 0) {
        resolve({ available: true, version: out.trim() || 'installed' });
      } else {
        resolve({ available: false, error: errOut.trim() || `Exited with code ${code}` });
      }
    });
  });
}

export interface OpenCodeModelInfo {
  id: string;
  name: string;
  inputPricePerM: number | null;
  outputPricePerM: number | null;
}

export async function listOpenCodeModels(): Promise<OpenCodeModelInfo[]> {
  if (!env.opencodeApiKey) {
    return [];
  }
  let res = await fetch('https://opencode.ai/zen/go/v1/models', {
    headers: { Authorization: `Bearer ${env.opencodeApiKey}` },
  });
  if (!res.ok) {
    res = await fetch('https://opencode.ai/zen/v1/models', {
      headers: { Authorization: `Bearer ${env.opencodeApiKey}` },
    });
  }
  if (!res.ok) {
    throw new Error(`OpenCode models API returned ${res.status}`);
  }
  const json = (await res.json()) as {
    data?: Array<{
      id: string;
      name?: string;
      cost?: { text?: { input?: { price?: number }; output?: { price?: number } } };
    }>;
  };
  return (json.data || []).map((m) => ({
    id: m.id,
    name: m.name || m.id,
    inputPricePerM: m.cost?.text?.input?.price ?? null,
    outputPricePerM: m.cost?.text?.output?.price ?? null,
  }));
}
