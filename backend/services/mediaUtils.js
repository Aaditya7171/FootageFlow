const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const prisma = require('./prisma');

const TEMP_ROOT = path.join(os.tmpdir(), 'footageflow');
const STALE_JOB_MS = Number(process.env.STALE_JOB_MS) || 15 * 60 * 1000; // 15 minutes
const MAX_STAGE_RETRIES = Number(process.env.MAX_STAGE_RETRIES) || 2;

const ensureTempDir = (subDir = '') => {
  const dir = subDir ? path.join(TEMP_ROOT, subDir) : TEMP_ROOT;
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
};

const removeFileQuietly = (filePath) => {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch (err) {
    console.warn(`⚠️ Failed to remove temp file ${filePath}:`, err.message);
  }
};

const removeDirQuietly = (dirPath) => {
  if (!dirPath) return;
  try {
    if (fs.existsSync(dirPath)) {
      fs.rmSync(dirPath, { recursive: true, force: true });
    }
  } catch (err) {
    console.warn(`⚠️ Failed to remove temp dir ${dirPath}:`, err.message);
  }
};

const checkBinary = (binName) =>
  new Promise((resolve) => {
    execFile(binName, ['-version'], { timeout: 5000 }, (error, stdout) => {
      if (error) {
        resolve({ available: false, version: null, error: error.message });
      } else {
        const firstLine = (stdout || '').split('\n')[0]?.trim() || 'available';
        resolve({ available: true, version: firstLine, error: null });
      }
    });
  });

const checkMediaBinaries = async () => {
  let bundledFfmpegPath = null;
  try {
    const ffmpegInstaller = require('@ffmpeg-installer/ffmpeg');
    bundledFfmpegPath = ffmpegInstaller?.path || null;
  } catch {
    bundledFfmpegPath = null;
  }

  const ffmpeg = bundledFfmpegPath
    ? await checkBinary(bundledFfmpegPath)
    : await checkBinary('ffmpeg');
  const ffprobe = await checkBinary('ffprobe');

  return {
    ffmpeg: { ...ffmpeg, path: bundledFfmpegPath || 'ffmpeg' },
    ffprobe,
  };
};

// Atomically claim a processing stage (transcriptionStatus or visionStatus)
// Prevents duplicate concurrent jobs for the same video and stage.
const claimVideoStage = async (videoId, stageField) => {
  if (stageField !== 'transcriptionStatus' && stageField !== 'visionStatus') {
    throw new Error(`Invalid stage field: ${stageField}`);
  }

  const result = await prisma.video.updateMany({
    where: {
      id: videoId,
      [stageField]: { in: ['pending', 'failed'] },
    },
    data: {
      [stageField]: 'processing',
    },
  });

  return result.count > 0;
};

// Recover stuck 'processing' statuses after server restart / crash
const recoverStaleJobs = async () => {
  try {
    const [txRecovered, visionRecovered] = await Promise.all([
      prisma.video.updateMany({
        where: { transcriptionStatus: 'processing' },
        data: { transcriptionStatus: 'pending' },
      }),
      prisma.video.updateMany({
        where: { visionStatus: 'processing' },
        data: { visionStatus: 'pending' },
      }),
    ]);

    if (txRecovered.count > 0 || visionRecovered.count > 0) {
      console.log(
        `♻️ Recovered stale processing jobs (transcription: ${txRecovered.count}, vision: ${visionRecovered.count})`
      );
    }
  } catch (err) {
    console.warn('⚠️ Could not recover stale jobs on startup:', err.message);
  }
};

// Extract searchable plain text across all languages from Transcript.transcriptions JSONB
const extractTranscriptText = (transcriptions) => {
  if (!transcriptions || typeof transcriptions !== 'object') return '';
  const parts = [];

  for (const [lang, entry] of Object.entries(transcriptions)) {
    if (!entry) continue;
    if (typeof entry === 'string') {
      parts.push(entry);
    } else if (typeof entry === 'object') {
      if (typeof entry.transcript === 'string') parts.push(entry.transcript);
      if (typeof entry.fullText === 'string') parts.push(entry.fullText);
      if (Array.isArray(entry.utterances)) {
        entry.utterances.forEach((u) => {
          if (u?.transcript) parts.push(u.transcript);
          if (u?.text) parts.push(u.text);
        });
      }
      if (Array.isArray(entry.segments)) {
        entry.segments.forEach((s) => {
          if (s?.text) parts.push(s.text);
        });
      }
    }
  }

  return parts.join(' ');
};

// Find matching snippets with optional start/end timestamps from Transcript.transcriptions JSONB
const findTranscriptMatches = (transcriptions, query) => {
  if (!transcriptions || typeof transcriptions !== 'object' || !query) return [];
  const q = query.toLowerCase();
  const matches = [];

  for (const [language, entry] of Object.entries(transcriptions)) {
    if (!entry || typeof entry !== 'object') continue;

    if (Array.isArray(entry.utterances)) {
      for (const u of entry.utterances) {
        const text = u?.transcript || u?.text || '';
        if (text && text.toLowerCase().includes(q)) {
          matches.push({
            language,
            text,
            start: typeof u.start === 'number' ? u.start : undefined,
            end: typeof u.end === 'number' ? u.end : undefined,
          });
        }
      }
    } else if (Array.isArray(entry.segments)) {
      for (const s of entry.segments) {
        const text = s?.text || '';
        if (text && text.toLowerCase().includes(q)) {
          matches.push({
            language,
            text,
            start: typeof s.start === 'number' ? s.start : undefined,
            end: typeof s.end === 'number' ? s.end : undefined,
          });
        }
      }
    }

    if (matches.length === 0) {
      const fullText = entry.transcript || entry.fullText || '';
      if (typeof fullText === 'string' && fullText.toLowerCase().includes(q)) {
        const idx = fullText.toLowerCase().indexOf(q);
        const startIdx = Math.max(0, idx - 60);
        const endIdx = Math.min(fullText.length, idx + q.length + 100);
        matches.push({
          language,
          text: fullText.slice(startIdx, endIdx).trim(),
        });
      }
    }
  }

  return matches;
};

module.exports = {
  TEMP_ROOT,
  STALE_JOB_MS,
  MAX_STAGE_RETRIES,
  ensureTempDir,
  removeFileQuietly,
  removeDirQuietly,
  checkMediaBinaries,
  claimVideoStage,
  recoverStaleJobs,
  extractTranscriptText,
  findTranscriptMatches,
};
