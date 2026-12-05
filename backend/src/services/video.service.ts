import fs from 'fs';
import path from 'path';
import ffmpeg from 'fluent-ffmpeg';
import ffmpegStatic from 'ffmpeg-static';
import ffprobeStatic from 'ffprobe-static';
import sharp from 'sharp';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import { env } from '../config/env';
import {
  generateSceneSvgWithOpenCode,
  type GeneratedStory,
} from './opencode.service';

if (ffmpegStatic) {
  ffmpeg.setFfmpegPath(ffmpegStatic);
}
if (ffprobeStatic?.path) {
  ffmpeg.setFfprobePath(ffprobeStatic.path);
}
sharp.cache(false);

const WIDTH = 720;
const HEIGHT = 1280;
const CANVAS_WIDTH = 864;
const CANVAS_HEIGHT = 1536;

const SCENE_PALETTES = [
  ['#0f172a', '#1e1b4b', '#312e81'],
  ['#111827', '#1f2937', '#0f766e'],
  ['#18181b', '#3b0764', '#581c87'],
  ['#0c0a09', '#431407', '#7c2d12'],
  ['#09090b', '#172554', '#1e3a8a'],
  ['#0f172a', '#3f0f2e', '#831843'],
];

function wrapText(text: string, maxCharsPerLine: number): string[] {
  const words = text.trim().split(/\s+/);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    if ((current + ' ' + word).trim().length <= maxCharsPerLine) {
      current = (current + ' ' + word).trim();
    } else {
      if (current) lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

async function fetchPexelsBackground(query: string): Promise<Buffer | null> {
  if (!env.pexelsApiKey) return null;
  try {
    const url = `https://api.pexels.com/v1/search?query=${encodeURIComponent(
      query
    )}&orientation=portrait&size=large&per_page=1`;
    const res = await fetch(url, {
      headers: { Authorization: env.pexelsApiKey },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      photos?: Array<{ src?: { large2x?: string; portrait?: string } }>;
    };
    const photoUrl = data.photos?.[0]?.src?.portrait || data.photos?.[0]?.src?.large2x;
    if (!photoUrl) return null;
    const imgRes = await fetch(photoUrl);
    if (!imgRes.ok) return null;
    return Buffer.from(await imgRes.arrayBuffer());
  } catch {
    return null;
  }
}

async function fetchPollinationsBackground(
  prompt: string,
  seed: number
): Promise<Buffer | null> {
  try {
    const fullPrompt = `${prompt}, cinematic vertical 9:16 composition, dramatic lighting, rich details, no text`;
    const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(
      fullPrompt
    )}?width=720&height=1280&nologo=true&seed=${seed}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(25_000) });
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.startsWith('image/')) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > 5000 ? buf : null;
  } catch {
    return null;
  }
}

async function fetchHuggingFaceImage(prompt: string): Promise<Buffer | null> {
  if (!env.hfToken) return null;
  try {
    const styledPrompt = `${prompt}, 3D Pixar animation style, expressive character, rich detailed environment, cinematic lighting, vertical 9:16, vibrant colors, 4k`;
    const res = await fetch(
      'https://router.huggingface.co/hf-inference/models/black-forest-labs/FLUX.1-schnell',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.hfToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          inputs: styledPrompt,
          parameters: { width: 720, height: 1280, num_inference_steps: 4 },
        }),
        signal: AbortSignal.timeout(45_000),
      }
    );
    if (!res.ok) {
      console.warn(`[HF Image] HTTP ${res.status}:`, await res.text().catch(() => ''));
      return null;
    }
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.startsWith('image/')) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > 5000 ? buf : null;
  } catch (err) {
    console.warn('[HF Image] Error:', err instanceof Error ? err.message : String(err));
    return null;
  }
}

async function fetchSceneBackground(prompt: string): Promise<Buffer | null> {
  const pexels = await fetchPexelsBackground(prompt);
  if (pexels) return pexels;

  const svg = await generateSceneSvgWithOpenCode(prompt);
  if (svg) {
    try {
      return await sharp(Buffer.from(svg))
        .resize(CANVAS_WIDTH, CANVAS_HEIGHT, { fit: 'cover' })
        .png()
        .toBuffer();
    } catch (err) {
      console.warn('[OpenCode SVG] sharp render failed:', err instanceof Error ? err.message : String(err));
    }
  }

  return null;
}

async function renderSceneImage(params: {
  outputPath: string;
  sceneIndex: number;
  totalScenes: number;
  title: string;
  caption: string;
  visualPrompt: string;
  preloadedBg?: Buffer | null;
}): Promise<void> {
  const palette = SCENE_PALETTES[params.sceneIndex % SCENE_PALETTES.length];
  const captionLines = wrapText(params.caption, 22).slice(0, 4);

  const captionSvg = captionLines
    .map(
      (line, idx) =>
        `<text x="432" y="${1135 + idx * 54}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="40" font-weight="800" fill="#ffffff" stroke="#000000" stroke-width="6" paint-order="stroke">${escapeXml(
          line
        )}</text>`
    )
    .join('\n');

  const bgBuf =
    params.preloadedBg !== undefined
      ? params.preloadedBg
      : await fetchSceneBackground(params.visualPrompt);

  if (bgBuf) {
    // Subtle bottom vignette + bold YouTube Shorts captions so character & surroundings remain 100% visible
    const captionOverlaySvg = `
      <svg width="${CANVAS_WIDTH}" height="${CANVAS_HEIGHT}" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="vignette" x1="0" y1="0.55" x2="0" y2="1">
            <stop offset="0%" stop-color="#000000" stop-opacity="0" />
            <stop offset="100%" stop-color="#000000" stop-opacity="0.78" />
          </linearGradient>
        </defs>
        <rect width="${CANVAS_WIDTH}" height="${CANVAS_HEIGHT}" fill="url(#vignette)" />
        ${captionSvg}
      </svg>
    `;
    await sharp(bgBuf)
      .resize(CANVAS_WIDTH, CANVAS_HEIGHT, { fit: 'cover' })
      .composite([{ input: Buffer.from(captionOverlaySvg), top: 0, left: 0 }])
      .png()
      .toFile(params.outputPath);
  } else {
    // Fallback gradient scene when external image API is unavailable
    const fallbackSvg = `
      <svg width="${CANVAS_WIDTH}" height="${CANVAS_HEIGHT}" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="${palette[0]}" />
            <stop offset="55%" stop-color="${palette[1]}" />
            <stop offset="100%" stop-color="${palette[2]}" />
          </linearGradient>
        </defs>
        <rect width="${CANVAS_WIDTH}" height="${CANVAS_HEIGHT}" fill="url(#bg)" />
        <circle cx="432" cy="540" r="240" fill="#ffffff" fill-opacity="0.06" />
        <circle cx="432" cy="540" r="140" fill="#ffffff" fill-opacity="0.05" />
        <rect x="72" y="1060" width="720" height="${Math.max(150, captionLines.length * 56 + 70)}" rx="24" fill="#000000" fill-opacity="0.55" />
        ${captionSvg}
      </svg>
    `;
    await sharp({
      create: {
        width: CANVAS_WIDTH,
        height: CANVAS_HEIGHT,
        channels: 4,
        background: { r: 15, g: 23, b: 42, alpha: 1 },
      },
    })
      .composite([{ input: Buffer.from(fallbackSvg), top: 0, left: 0 }])
      .png()
      .toFile(params.outputPath);
  }
}

function sanitizeTtsText(text: string): string {
  return text
    .replace(/[<>&"']/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitTextIntoChunks(text: string, maxLen = 170): string[] {
  const words = text.split(/\s+/);
  const chunks: string[] = [];
  let current = '';
  for (const w of words) {
    if ((current + ' ' + w).trim().length <= maxLen) {
      current = (current + ' ' + w).trim();
    } else {
      if (current) chunks.push(current);
      current = w;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

async function synthesizeWithGoogleFallback(text: string, outputAudioPath: string): Promise<void> {
  const chunks = splitTextIntoChunks(text, 170);
  const buffers: Buffer[] = [];
  for (const chunk of chunks) {
    const url = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=en&q=${encodeURIComponent(
      chunk
    )}`;
    const res = await fetch(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      },
    });
    if (!res.ok) {
      throw new Error(`Google TTS fallback failed with HTTP ${res.status}`);
    }
    buffers.push(Buffer.from(await res.arrayBuffer()));
  }
  const combined = Buffer.concat(buffers);
  if (combined.length < 1024) {
    throw new Error('Google TTS fallback produced an empty audio file');
  }
  fs.writeFileSync(outputAudioPath, combined);
}

async function synthesizeVoiceover(text: string, outputAudioPath: string): Promise<void> {
  const cleanText = sanitizeTtsText(text);

  try {
    const tts = new MsEdgeTTS();
    await tts.setMetadata(
      'en-US-AndrewMultilingualNeural',
      OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3
    );
    const { audioStream } = tts.toStream(cleanText);

    await new Promise<void>((resolve, reject) => {
      const writeStream = fs.createWriteStream(outputAudioPath);
      audioStream.pipe(writeStream);
      audioStream.on('error', reject);
      writeStream.on('error', reject);
      writeStream.on('finish', resolve);
    });

    const stat = fs.existsSync(outputAudioPath) ? fs.statSync(outputAudioPath) : null;
    if (stat && stat.size > 1024) {
      return;
    }
    console.warn('[TTS] MsEdgeTTS produced empty/tiny file; switching to Google TTS fallback.');
  } catch (err) {
    console.warn(
      '[TTS] MsEdgeTTS failed, switching to Google TTS fallback:',
      err instanceof Error ? err.message : String(err)
    );
  }

  await synthesizeWithGoogleFallback(cleanText, outputAudioPath);
}

function getMediaDuration(filePath: string): Promise<number> {
  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(filePath, (err, metadata) => {
      if (err) return reject(err);
      resolve(Number(metadata.format.duration || 0));
    });
  });
}

type CameraMotion = 'zoom_in' | 'pan_left' | 'pan_right' | 'tilt_up' | 'tilt_down';

function buildMotionFilter(motion: CameraMotion, durationSeconds: number): string {
  const d = Math.max(1, durationSeconds).toFixed(2);
  switch (motion) {
    case 'pan_right':
      return `crop=${WIDTH}:${HEIGHT}:x='(iw-${WIDTH})*t/${d}':y='(ih-${HEIGHT})/2',setsar=1,fps=10`;
    case 'pan_left':
      return `crop=${WIDTH}:${HEIGHT}:x='(iw-${WIDTH})*(1-t/${d})':y='(ih-${HEIGHT})/2',setsar=1,fps=10`;
    case 'tilt_up':
      return `crop=${WIDTH}:${HEIGHT}:x='(iw-${WIDTH})/2':y='(ih-${HEIGHT})*(1-t/${d})',setsar=1,fps=10`;
    case 'tilt_down':
      return `crop=${WIDTH}:${HEIGHT}:x='(iw-${WIDTH})/2':y='(ih-${HEIGHT})*t/${d}',setsar=1,fps=10`;
    case 'zoom_in':
    default:
      return `crop=${WIDTH}:${HEIGHT}:x='(iw-${WIDTH})/2*(1-t/${d})':y='(ih-${HEIGHT})/2*(1-t/${d})',setsar=1,fps=10`;
  }
}

function createSceneClip(
  imagePath: string,
  durationSeconds: number,
  clipPath: string,
  motion: CameraMotion
): Promise<void> {
  const vf = buildMotionFilter(motion, durationSeconds);
  return new Promise((resolve, reject) => {
    ffmpeg()
      .input(imagePath)
      .loop(durationSeconds)
      .outputOptions([
        '-t',
        durationSeconds.toFixed(2),
        '-vf',
        vf,
        '-c:v',
        'libx264',
        '-crf',
        '28',
        '-tune',
        'stillimage',
        '-pix_fmt',
        'yuv420p',
        '-preset',
        'ultrafast',
        '-x264-params',
        'rc-lookahead=10:ref=1:bframes=0',
        '-threads',
        '1',
      ])
      .output(clipPath)
      .on('end', () => resolve())
      .on('error', (err) => reject(err))
      .run();
  });
}

function concatClipsAndAudio(
  concatListPath: string,
  audioPath: string,
  outputVideoPath: string,
  totalDurationSeconds: number,
  onProgress?: (percent: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    let lastReported = -1;
    ffmpeg()
      .input(concatListPath)
      .inputOptions(['-f', 'concat', '-safe', '0'])
      .input(audioPath)
      .outputOptions([
        '-c:v',
        'copy',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-movflags',
        '+faststart',
        '-shortest',
      ])
      .output(outputVideoPath)
      .on('progress', (p) => {
        if (!onProgress) return;
        let pct = typeof p.percent === 'number' && !Number.isNaN(p.percent) ? p.percent : 0;
        if (!pct && p.timemark && totalDurationSeconds > 0) {
          const parts = p.timemark.split(':').map(Number);
          if (parts.length === 3 && parts.every((n) => !Number.isNaN(n))) {
            const secs = parts[0] * 3600 + parts[1] * 60 + parts[2];
            pct = (secs / totalDurationSeconds) * 100;
          }
        }
        const clamped = Math.max(0, Math.min(100, Math.round(pct)));
        if (clamped >= lastReported + 5) {
          lastReported = clamped;
          onProgress(clamped);
        }
      })
      .on('end', () => resolve())
      .on('error', (err) => reject(err))
      .run();
  });
}

export async function renderShortVideo(params: {
  jobId: string;
  story: GeneratedStory;
  onProgress?: (percent: number, stage: string) => void | Promise<void>;
}): Promise<{
  workDir: string;
  videoPath: string;
  thumbnailPath: string;
  durationSeconds: number;
}> {
  const workDir = path.resolve(process.cwd(), 'tmp', params.jobId);
  fs.mkdirSync(workDir, { recursive: true });

  await params.onProgress?.(22, 'Synthesizing voiceover audio...');
  const fullNarration = params.story.scenes.map((s) => s.narration).join(' ');
  const audioPath = path.join(workDir, 'voiceover.mp3');
  await synthesizeVoiceover(fullNarration, audioPath);

  const audioDuration = Math.max(10, await getMediaDuration(audioPath));
  const targetDuration = Math.min(90, Math.max(audioDuration, 15));
  const sceneCount = params.story.scenes.length;
  const perSceneDuration = targetDuration / sceneCount;

  const clipPaths: string[] = [];
  let thumbnailPath = '';

  await params.onProgress?.(28, `Generating all ${sceneCount} scene illustrations in parallel...`);
  const preloadedBgs = await Promise.all(
    params.story.scenes.map((s) => fetchSceneBackground(s.visualPrompt))
  );

  for (let i = 0; i < sceneCount; i++) {
    const scenePct = 30 + Math.round(((i + 1) / sceneCount) * 35);
    await params.onProgress?.(scenePct - 3, `Rendering scene ${i + 1} of ${sceneCount}...`);

    const scene = params.story.scenes[i];
    const imgPath = path.join(workDir, `scene_${i}.png`);
    const clipPath = path.join(workDir, `clip_${i}.mp4`);

    await renderSceneImage({
      outputPath: imgPath,
      sceneIndex: i,
      totalScenes: sceneCount,
      title: params.story.title,
      caption: scene.caption,
      visualPrompt: scene.visualPrompt,
      preloadedBg: preloadedBgs[i],
    });

    if (i === 0) {
      thumbnailPath = path.join(workDir, 'thumbnail.jpg');
      const thumbHook = (
        params.story.thumbnailText ||
        params.story.title.replace(/#Shorts/gi, '').trim()
      )
        .toUpperCase()
        .slice(0, 42);
      const hookLines = wrapText(thumbHook, 14).slice(0, 3);
      const hookSvg = hookLines
        .map(
          (line, idx) =>
            `<text x="360" y="${540 + idx * 78}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="64" font-weight="900" fill="#fde047" stroke="#000000" stroke-width="10" paint-order="stroke">${escapeXml(
              line
            )}</text>`
        )
        .join('\n');
      const thumbOverlay = `
        <svg width="${WIDTH}" height="${HEIGHT}" xmlns="http://www.w3.org/2000/svg">
          <rect width="${WIDTH}" height="${HEIGHT}" fill="#000000" fill-opacity="0.28" />
          ${hookSvg}
        </svg>
      `;
      await sharp(imgPath)
        .resize(WIDTH, HEIGHT, { fit: 'cover' })
        .composite([{ input: Buffer.from(thumbOverlay), top: 0, left: 0 }])
        .jpeg({ quality: 92 })
        .toFile(thumbnailPath);
    }

    const defaultMotions: CameraMotion[] = [
      'pan_right',
      'tilt_up',
      'pan_left',
      'zoom_in',
      'tilt_down',
      'pan_right',
    ];
    const motion: CameraMotion =
      scene.cameraMotion || defaultMotions[i % defaultMotions.length];

    await createSceneClip(imgPath, perSceneDuration, clipPath, motion);
    if (fs.existsSync(imgPath) && i > 0) {
      fs.unlinkSync(imgPath);
    }
    clipPaths.push(clipPath);
    await params.onProgress?.(scenePct, `Rendered scene ${i + 1} of ${sceneCount}`);
  }

  await params.onProgress?.(68, 'Stitching scenes and audio with FFmpeg...');
  const concatListPath = path.join(workDir, 'concat.txt');
  const concatContent = clipPaths
    .map((p) => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`)
    .join('\n');
  fs.writeFileSync(concatListPath, concatContent, 'utf8');

  const videoPath = path.join(workDir, `short_${params.jobId}.mp4`);
  await concatClipsAndAudio(concatListPath, audioPath, videoPath, targetDuration, (ffmpegPct) => {
    const overall = 68 + Math.round((ffmpegPct / 100) * 17); // 68% -> 85%
    void params.onProgress?.(overall, `Encoding final video (${ffmpegPct}%)...`);
  });

  const finalDuration = await getMediaDuration(videoPath);

  return {
    workDir,
    videoPath,
    thumbnailPath,
    durationSeconds: finalDuration,
  };
}
