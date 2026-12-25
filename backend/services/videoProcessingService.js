const { spawn } = require('child_process');
const ffmpeg = require('fluent-ffmpeg');
const ffmpegPath = require('@ffmpeg-installer/ffmpeg').path;
const fs = require('fs');
const os = require('os');
const path = require('path');
const axios = require('axios');

ffmpeg.setFfmpegPath(ffmpegPath);

const ASPECT_DIMENSIONS = {
  '16:9': { width: 1280, height: 720 },
  '9:16': { width: 720, height: 1280 },
  '1:1': { width: 720, height: 720 },
};

const TARGET_FPS = 30;
const TARGET_AUDIO_RATE = 48000;
const TARGET_AUDIO_BITRATE = '128k';
const MAX_THREADS = '2'; // Keep memory/CPU friendly for Render free tier

class VideoProcessingService {
  constructor() {
    this.tempDir = path.join(os.tmpdir(), 'footageflow', 'story-render');
    this.outputDir = path.join(os.tmpdir(), 'footageflow', 'story-output');

    [this.tempDir, this.outputDir].forEach((dir) => {
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
    });

    console.log('🎬 Video processing service initialized (ffmpeg:', ffmpegPath, ')');
  }

  getDimensions(aspectRatio = '16:9') {
    return ASPECT_DIMENSIONS[aspectRatio] || ASPECT_DIMENSIONS['16:9'];
  }

  /**
   * Run FFmpeg directly and capture full stderr for accurate diagnostics
   */
  runFfmpeg(args, label = 'ffmpeg') {
    return new Promise((resolve, reject) => {
      const stderrChunks = [];
      const proc = spawn(ffmpegPath, ['-y', '-hide_banner', ...args], {
        stdio: ['ignore', 'ignore', 'pipe'],
      });

      proc.stderr.on('data', (chunk) => {
        stderrChunks.push(chunk.toString());
        // Keep last ~16KB of stderr to avoid unbounded memory
        if (stderrChunks.length > 64) stderrChunks.shift();
      });

      proc.on('error', (err) => {
        reject(new Error(`${label} failed to spawn: ${err.message}`));
      });

      proc.on('close', (code) => {
        const stderr = stderrChunks.join('');
        if (code === 0) {
          resolve({ stderr });
        } else {
          const tail = stderr
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean)
            .slice(-12)
            .join(' | ');
          reject(new Error(`${label} exited with code ${code}: ${tail || 'unknown FFmpeg error'}`));
        }
      });
    });
  }

  /**
   * Probe media metadata (duration, hasAudio, width, height) using FFmpeg -i
   * Works even when ffprobe binary is not installed!
   */
  probeMedia(filePath) {
    return new Promise((resolve) => {
      const stderrChunks = [];
      const proc = spawn(ffmpegPath, ['-hide_banner', '-i', filePath], {
        stdio: ['ignore', 'ignore', 'pipe'],
      });

      proc.stderr.on('data', (chunk) => {
        stderrChunks.push(chunk.toString());
      });

      proc.on('error', () => {
        resolve({ duration: 0, hasAudio: false, hasVideo: true, width: 0, height: 0 });
      });

      proc.on('close', () => {
        const stderr = stderrChunks.join('');

        let duration = 0;
        const durMatch = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
        if (durMatch) {
          duration =
            Number(durMatch[1]) * 3600 +
            Number(durMatch[2]) * 60 +
            Number(durMatch[3]);
        }

        const hasAudio = /Stream #\d+:\d+.*Audio:/i.test(stderr);
        const hasVideo = /Stream #\d+:\d+.*Video:/i.test(stderr);

        let width = 0;
        let height = 0;
        const resMatch = stderr.match(/Video:.*?(\d{2,5})x(\d{2,5})/i);
        if (resMatch) {
          width = Number(resMatch[1]);
          height = Number(resMatch[2]);
        }

        resolve({ duration, hasAudio, hasVideo, width, height });
      });
    });
  }

  /**
   * Download video from URL to temp directory
   */
  async downloadVideo(videoUrl, filename) {
    const filePath = path.join(this.tempDir, filename);
    const response = await axios({
      method: 'GET',
      url: videoUrl,
      responseType: 'stream',
      timeout: 120000,
    });

    await new Promise((resolve, reject) => {
      const writer = fs.createWriteStream(filePath);
      response.data.pipe(writer);
      writer.on('finish', resolve);
      writer.on('error', reject);
      response.data.on('error', reject);
    });

    return filePath;
  }

  /**
   * Extract AND normalize a single clip to uniform H.264/AAC MP4.
   * Generates a silent stereo track if the input has no audio stream.
   */
  async extractAndNormalizeClip(inputPath, outputPath, startTime, duration, options = {}) {
    const { width, height } = this.getDimensions(options.aspectRatio || '16:9');
    const info = await this.probeMedia(inputPath);

    if (!info.hasVideo) {
      throw new Error(`Input file has no video stream: ${path.basename(inputPath)}`);
    }

    const safeStart = Math.max(0, Number.isFinite(Number(startTime)) ? Number(startTime) : 0);
    let safeDuration = Number.isFinite(Number(duration)) && Number(duration) > 0
      ? Number(duration)
      : info.duration > safeStart
      ? info.duration - safeStart
      : info.duration;

    if (info.duration > 0) {
      if (safeStart >= info.duration) {
        throw new Error(
          `Requested start time (${safeStart.toFixed(2)}s) exceeds video duration (${info.duration.toFixed(2)}s)`
        );
      }
      safeDuration = Math.min(safeDuration, info.duration - safeStart);
    }

    if (!Number.isFinite(safeDuration) || safeDuration <= 0.05) {
      throw new Error(`Invalid clip duration (${safeDuration}) for ${path.basename(inputPath)}`);
    }

    const videoFilter = [
      `scale=${width}:${height}:force_original_aspect_ratio=decrease`,
      `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black`,
      `setsar=1`,
      `fps=${TARGET_FPS}`,
      `format=yuv420p`,
    ].join(',');

    const args = [];
    // Seek before input for fast, low-memory decoding
    if (safeStart > 0) {
      args.push('-ss', safeStart.toFixed(3));
    }
    args.push('-t', safeDuration.toFixed(3), '-i', inputPath);

    if (info.hasAudio) {
      args.push(
        '-vf', videoFilter,
        '-af', `aresample=${TARGET_AUDIO_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo`,
        '-map', '0:v:0',
        '-map', '0:a:0'
      );
    } else {
      // Generate matching silent stereo audio track for silent videos
      args.push(
        '-f', 'lavfi',
        '-t', safeDuration.toFixed(3),
        '-i', `anullsrc=channel_layout=stereo:sample_rate=${TARGET_AUDIO_RATE}`,
        '-vf', videoFilter,
        '-map', '0:v:0',
        '-map', '1:a:0',
        '-shortest'
      );
    }

    args.push(
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '24',
      '-pix_fmt', 'yuv420p',
      '-r', String(TARGET_FPS),
      '-threads', MAX_THREADS,
      '-c:a', 'aac',
      '-b:a', TARGET_AUDIO_BITRATE,
      '-ar', String(TARGET_AUDIO_RATE),
      '-ac', '2',
      '-movflags', '+faststart',
      outputPath
    );

    await this.runFfmpeg(args, `extractClip(${path.basename(outputPath)})`);

    const clipInfo = await this.probeMedia(outputPath);
    return {
      path: outputPath,
      duration: clipInfo.duration > 0 ? clipInfo.duration : safeDuration,
      hasAudio: clipInfo.hasAudio,
      width: clipInfo.width || width,
      height: clipInfo.height || height,
    };
  }

  /**
   * Straight-cut concatenation using FFmpeg concat demuxer (fast, low RAM).
   * Safe because all clips were normalized to identical codecs/res/fps/audio.
   */
  async concatenateClipsStraightCut(clipPaths, outputPath) {
    const listPath = path.join(
      this.tempDir,
      `concat_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.txt`
    );

    try {
      const listContent = clipPaths
        .map((p) => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`)
        .join('\n');
      fs.writeFileSync(listPath, listContent, 'utf8');

      await this.runFfmpeg(
        [
          '-f', 'concat',
          '-safe', '0',
          '-i', listPath,
          '-c:v', 'libx264',
          '-preset', 'veryfast',
          '-crf', '24',
          '-pix_fmt', 'yuv420p',
          '-r', String(TARGET_FPS),
          '-threads', MAX_THREADS,
          '-c:a', 'aac',
          '-b:a', TARGET_AUDIO_BITRATE,
          '-ar', String(TARGET_AUDIO_RATE),
          '-ac', '2',
          '-movflags', '+faststart',
          outputPath,
        ],
        'concatenateClipsStraightCut'
      );

      return outputPath;
    } finally {
      this.cleanup([listPath]);
    }
  }

  /**
   * Concatenate clips with dynamic fade-in/fade-out transitions.
   * Uses each clip's actual duration (never hardcoded 29.5s!).
   */
  async concatenateWithDynamicFades(clipInfos, outputPath) {
    const args = [];
    clipInfos.forEach((info) => {
      args.push('-i', info.path);
    });

    const filterParts = [];
    const concatInputs = [];

    for (let i = 0; i < clipInfos.length; i++) {
      const dur = Math.max(0.2, Number(clipInfos[i].duration) || 1);
      const fadeDur = Math.min(0.4, Math.max(0.1, dur * 0.2));
      const fadeOutStart = Math.max(0, dur - fadeDur);

      const vFilters = [];
      if (i > 0) {
        vFilters.push(`fade=t=in:st=0:d=${fadeDur.toFixed(3)}`);
      }
      if (i < clipInfos.length - 1) {
        vFilters.push(`fade=t=out:st=${fadeOutStart.toFixed(3)}:d=${fadeDur.toFixed(3)}`);
      }

      if (vFilters.length > 0) {
        filterParts.push(`[${i}:v]${vFilters.join(',')}[v${i}]`);
      } else {
        filterParts.push(`[${i}:v]null[v${i}]`);
      }

      concatInputs.push(`[v${i}][${i}:a]`);
    }

    filterParts.push(`${concatInputs.join('')}concat=n=${clipInfos.length}:v=1:a=1[outv][outa]`);

    args.push(
      '-filter_complex', filterParts.join(';'),
      '-map', '[outv]',
      '-map', '[outa]',
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '24',
      '-pix_fmt', 'yuv420p',
      '-r', String(TARGET_FPS),
      '-threads', MAX_THREADS,
      '-c:a', 'aac',
      '-b:a', TARGET_AUDIO_BITRATE,
      '-ar', String(TARGET_AUDIO_RATE),
      '-ac', '2',
      '-movflags', '+faststart',
      outputPath
    );

    await this.runFfmpeg(args, 'concatenateWithDynamicFades');
    return outputPath;
  }

  /**
   * Generate a playable H.264/AAC MP4 story from ordered segments.
   * Supports local file paths OR remote URLs for testing & production.
   */
  async generateVideoStory(storyPlan, videos, options = {}) {
    const storyId = options.storyId || `story_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const aspectRatio = options.aspectRatio || storyPlan?.aspectRatio || '16:9';
    const segments = Array.isArray(storyPlan?.segments)
      ? storyPlan.segments
      : Array.isArray(storyPlan?.clips)
      ? storyPlan.clips
      : [];

    if (segments.length === 0) {
      throw new Error('Story plan contains no video segments to render');
    }

    const tempFilesToClean = [];
    const clipInfos = [];

    try {
      const videoById = new Map((videos || []).map((v) => [v.id, v]));

      // Download/normalize one source video at a time to stay within Render RAM
      const downloadedCache = new Map();

      for (let i = 0; i < segments.length; i++) {
        const segment = segments[i];
        const video = videoById.get(segment.videoId);

        if (!video) {
          throw new Error(`Video not found for segment ${i + 1} (videoId: ${segment.videoId})`);
        }

        let sourcePath = downloadedCache.get(video.id);
        if (!sourcePath) {
          if (video.url && /^https?:\/\//i.test(video.url)) {
            const filename = `src_${storyId}_${video.id.replace(/[^a-zA-Z0-9_-]/g, '')}.mp4`;
            sourcePath = await this.downloadVideo(video.url, filename);
            tempFilesToClean.push(sourcePath);
          } else if (video.url && fs.existsSync(video.url)) {
            // Allow local file paths in automated fixture tests
            sourcePath = video.url;
          } else {
            throw new Error(`Invalid video source URL for "${video.title || video.id}"`);
          }
          downloadedCache.set(video.id, sourcePath);
        }

        const startTime = Number(segment.startTime) || 0;
        const duration =
          Number.isFinite(Number(segment.duration)) && Number(segment.duration) > 0
            ? Number(segment.duration)
            : Number.isFinite(Number(segment.endTime)) && Number(segment.endTime) > startTime
            ? Number(segment.endTime) - startTime
            : Number(video.duration) || 0;

        const clipPath = path.join(this.tempDir, `clip_${storyId}_${i}.mp4`);
        tempFilesToClean.push(clipPath);

        const clipInfo = await this.extractAndNormalizeClip(
          sourcePath,
          clipPath,
          startTime,
          duration,
          { aspectRatio }
        );
        clipInfos.push(clipInfo);
      }

      if (clipInfos.length === 0) {
        throw new Error('No valid video clips were generated from the story plan');
      }

      const finalVideoPath = path.join(this.outputDir, `${storyId}.mp4`);
      let transitionMode = 'single';

      if (clipInfos.length === 1) {
        fs.copyFileSync(clipInfos[0].path, finalVideoPath);
      } else if (options.disableTransitions) {
        await this.concatenateClipsStraightCut(
          clipInfos.map((c) => c.path),
          finalVideoPath
        );
        transitionMode = 'straight-cut';
      } else {
        // Try dynamic fade transitions first; automatically fall back to straight-cut concat
        try {
          await this.concatenateWithDynamicFades(clipInfos, finalVideoPath);
          transitionMode = 'fade';
        } catch (transitionError) {
          console.warn(
            '⚠️ Dynamic fade transitions failed, retrying with straight-cut concatenation:',
            transitionError.message
          );
          await this.concatenateClipsStraightCut(
            clipInfos.map((c) => c.path),
            finalVideoPath
          );
          transitionMode = 'straight-cut-fallback';
        }
      }

      // Probe final rendered output to verify playability
      const finalInfo = await this.probeMedia(finalVideoPath);
      if (!finalInfo.hasVideo || finalInfo.duration <= 0) {
        this.cleanup([finalVideoPath]);
        throw new Error('Rendered video failed verification (missing video stream or zero duration)');
      }

      return {
        success: true,
        videoPath: finalVideoPath,
        filename: `${storyId}.mp4`,
        duration: Number(finalInfo.duration.toFixed(2)),
        width: finalInfo.width,
        height: finalInfo.height,
        hasAudio: finalInfo.hasAudio,
        segments: clipInfos.length,
        transitionMode,
      };
    } finally {
      this.cleanup(tempFilesToClean);
    }
  }

  /**
   * Upload generated MP4 to Cloudinary
   */
  async uploadToCloudinary(videoPath, storyId) {
    const cloudinary = require('cloudinary').v2;

    if (
      !process.env.CLOUDINARY_CLOUD_NAME ||
      !process.env.CLOUDINARY_API_KEY ||
      !process.env.CLOUDINARY_API_SECRET
    ) {
      throw new Error('Cloudinary credentials are not configured on the server');
    }

    cloudinary.config({
      cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
      api_key: process.env.CLOUDINARY_API_KEY,
      api_secret: process.env.CLOUDINARY_API_SECRET,
    });

    const result = await cloudinary.uploader.upload(videoPath, {
      resource_type: 'video',
      folder: 'footage-flow/generated-stories',
      public_id: storyId,
      overwrite: true,
      timeout: 300000,
    });

    return {
      url: result.secure_url,
      publicId: result.public_id,
      duration: result.duration,
    };
  }

  cleanup(filePaths) {
    (filePaths || []).forEach((filePath) => {
      if (!filePath) return;
      try {
        if (fs.existsSync(filePath)) {
          fs.unlinkSync(filePath);
        }
      } catch (err) {
        console.warn(`⚠️ Failed to clean temp file ${filePath}:`, err.message);
      }
    });
  }
}

module.exports = new VideoProcessingService();
