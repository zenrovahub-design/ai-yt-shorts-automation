import fs from 'fs';
import path from 'path';
import ffmpeg from 'fluent-ffmpeg';
import ffmpegStatic from 'ffmpeg-static';
import ffprobeStatic from 'ffprobe-static';
import sharp from 'sharp';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import { env } from '../config/env';
import type { GeneratedStory } from './opencode.service';

if (ffmpegStatic) {
  ffmpeg.setFfmpegPath(ffmpegStatic);
}
if (ffprobeStatic?.path) {
  ffmpeg.setFfprobePath(ffprobeStatic.path);
}
sharp.cache(false);

const WIDTH = 1080;
const HEIGHT = 1920;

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

async function renderSceneImage(params: {
  outputPath: string;
  sceneIndex: number;
  totalScenes: number;
  title: string;
  caption: string;
  visualPrompt: string;
}): Promise<void> {
  const palette = SCENE_PALETTES[params.sceneIndex % SCENE_PALETTES.length];
  const captionLines = wrapText(params.caption, 24).slice(0, 5);
  const titleLines = wrapText(params.title.replace(/#Shorts/gi, '').trim(), 28).slice(0, 2);

  const captionSvg = captionLines
    .map(
      (line, idx) =>
        `<text x="540" y="${980 + idx * 78}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="56" font-weight="800" fill="#ffffff">${escapeXml(
          line
        )}</text>`
    )
    .join('\n');

  const titleSvg = titleLines
    .map(
      (line, idx) =>
        `<text x="540" y="${260 + idx * 54}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="40" font-weight="700" fill="#cbd5e1">${escapeXml(
          line
        )}</text>`
    )
    .join('\n');

  const overlaySvg = `
    <svg width="${WIDTH}" height="${HEIGHT}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="${palette[0]}" />
          <stop offset="55%" stop-color="${palette[1]}" />
          <stop offset="100%" stop-color="${palette[2]}" />
        </linearGradient>
      </defs>
      <rect width="${WIDTH}" height="${HEIGHT}" fill="url(#bg)" fill-opacity="0.82" />
      <rect x="80" y="140" width="920" height="1640" rx="44" fill="#020617" fill-opacity="0.45" stroke="#ffffff" stroke-opacity="0.14" stroke-width="3" />
      <rect x="420" y="185" width="240" height="48" rx="24" fill="#6366f1" fill-opacity="0.9" />
      <text x="540" y="218" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="24" font-weight="700" fill="#ffffff">SCENE ${params.sceneIndex + 1} / ${params.totalScenes}</text>
      ${titleSvg}
      <rect x="110" y="880" width="860" height="${Math.max(240, captionLines.length * 85 + 90)}" rx="32" fill="#000000" fill-opacity="0.6" />
      ${captionSvg}
      <text x="540" y="1720" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="28" font-weight="600" fill="#94a3b8">AI Story Shorts</text>
    </svg>
  `;

  const pexelsBg = await fetchPexelsBackground(params.visualPrompt);
  if (pexelsBg) {
    await sharp(pexelsBg)
      .resize(WIDTH, HEIGHT, { fit: 'cover' })
      .composite([{ input: Buffer.from(overlaySvg), top: 0, left: 0 }])
      .png()
      .toFile(params.outputPath);
  } else {
    await sharp({
      create: {
        width: WIDTH,
        height: HEIGHT,
        channels: 4,
        background: { r: 15, g: 23, b: 42, alpha: 1 },
      },
    })
      .composite([{ input: Buffer.from(overlaySvg), top: 0, left: 0 }])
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

function createSceneClip(
  imagePath: string,
  durationSeconds: number,
  clipPath: string
): Promise<void> {
  return new Promise((resolve, reject) => {
    ffmpeg()
      .input(imagePath)
      .loop(durationSeconds)
      .outputOptions([
        '-t',
        durationSeconds.toFixed(2),
        '-vf',
        `scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=increase,crop=${WIDTH}:${HEIGHT},setsar=1,fps=30`,
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-preset',
        'ultrafast',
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
        'libx264',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-pix_fmt',
        'yuv420p',
        '-preset',
        'ultrafast',
        '-threads',
        '1',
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
    });

    if (i === 0) {
      thumbnailPath = path.join(workDir, 'thumbnail.jpg');
      await sharp(imgPath).jpeg({ quality: 90 }).toFile(thumbnailPath);
    }

    await createSceneClip(imgPath, perSceneDuration, clipPath);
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
