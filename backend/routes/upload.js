const express = require('express');
const crypto = require('crypto');
const multer = require('multer');
const path = require('path');
const { v2: cloudinary } = require('cloudinary');
const prisma = require('../services/prisma');
const { authenticateToken } = require('../auth');
const visionService = require('../services/simpleVisionService');
const {
  ensureTempDir,
  removeFileQuietly,
  claimVideoStage,
} = require('../services/mediaUtils');

const router = express.Router();

const MAX_VIDEO_SIZE_BYTES = 100 * 1024 * 1024; // 100MB
const MAX_IMAGE_SIZE_BYTES = 5 * 1024 * 1024; // 5MB
const MAX_TITLE_LENGTH = 150;
const MAX_DESCRIPTION_LENGTH = 2000;

const ALLOWED_VIDEO_MIMES = new Set([
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/x-matroska',
  'video/x-msvideo',
  'video/mpeg',
  'video/ogg',
  'video/3gpp',
]);

const ALLOWED_VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.avi', '.mpeg', '.mpg', '.ogv', '.3gp']);

const ALLOWED_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
]);

const ALLOWED_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
  timeout: 300000,
});

const getSafeExtension = (originalName, allowedExts, fallbackExt) => {
  const ext = path.extname(originalName || '').toLowerCase();
  return allowedExts.has(ext) ? ext : fallbackExt;
};

const getTranscriptionProvider = () => {
  if (process.env.GROQ_API_KEY) {
    return {
      service: require('../services/groqWhisperService'),
      method: 'transcribeVideoWithWhisper',
    };
  }
  if (process.env.DEEPGRAM_API_KEY) {
    return {
      service: require('../services/deepgramTranscriptionService'),
      method: 'transcribeWithAutoDetection',
    };
  }
  throw new Error('No transcription provider configured (set GROQ_API_KEY or DEEPGRAM_API_KEY)');
};

const handleUpload = (middleware, maxSizeLabel) => (req, res, next) => {
  middleware(req, res, (err) => {
    if (!err) return next();

    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: `File size too large. Maximum size is ${maxSizeLabel}.` });
      }
      return res.status(400).json({ error: err.message || 'Invalid file upload' });
    }

    return res.status(400).json({ error: err.message || 'Invalid file upload' });
  });
};

const videoDiskStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    try {
      cb(null, ensureTempDir('uploads'));
    } catch (err) {
      cb(err);
    }
  },
  filename: (req, file, cb) => {
    const safeExt = getSafeExtension(file.originalname, ALLOWED_VIDEO_EXTS, '.mp4');
    cb(null, `upload_${Date.now()}_${crypto.randomUUID().slice(0, 8)}${safeExt}`);
  },
});

const upload = multer({
  storage: videoDiskStorage,
  limits: {
    fileSize: MAX_VIDEO_SIZE_BYTES,
    files: 1,
  },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const validMime = ALLOWED_VIDEO_MIMES.has(file.mimetype);
    const validExt = !ext || ALLOWED_VIDEO_EXTS.has(ext);
    if (validMime && validExt) {
      cb(null, true);
    } else {
      cb(new Error('Only supported video files (MP4, MOV, WebM, MKV, AVI, MPEG, OGG, 3GP) are allowed'), false);
    }
  },
});

const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_IMAGE_SIZE_BYTES,
    files: 1,
  },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const validMime = ALLOWED_IMAGE_MIMES.has(file.mimetype);
    const validExt = !ext || ALLOWED_IMAGE_EXTS.has(ext);
    if (validMime && validExt) {
      cb(null, true);
    } else {
      cb(new Error('Only JPG, PNG, WebP, or GIF image files are allowed'), false);
    }
  },
});

const startBackgroundProcessing = (video) => {
  setImmediate(async () => {
    const runTranscription = async () => {
      const claimed = await claimVideoStage(video.id, 'transcriptionStatus');
      if (!claimed) return;

      try {
        const { service: txService, method: txMethod } = getTranscriptionProvider();

        const result = await txService[txMethod](video.url, ['en-US']);
        const transcriptions = result?.transcriptions || result || {};
        const detectedLanguages = Object.keys(transcriptions);

        await prisma.transcript.upsert({
          where: { videoId: video.id },
          update: {
            transcriptions,
            processedLanguages: detectedLanguages,
            processingStatus: 'completed',
          },
          create: {
            videoId: video.id,
            transcriptions,
            processedLanguages: detectedLanguages,
            processingStatus: 'completed',
          },
        });

        await prisma.video.update({
          where: { id: video.id },
          data: { transcriptionStatus: 'completed' },
        });

        console.log(`Transcription completed for video ${video.id} (${detectedLanguages.join(', ')})`);
      } catch (error) {
        console.error(`Transcription failed for video ${video.id}:`, error.message);
        await prisma.video.update({
          where: { id: video.id },
          data: { transcriptionStatus: 'failed' },
        }).catch(() => { });
      }
    };

    const runVision = async () => {
      const claimed = await claimVideoStage(video.id, 'visionStatus');
      if (!claimed) return;

      try {
        await visionService.processVideoVision(video.id, video.url);
      } catch (error) {
        console.error(`Vision analysis failed for video ${video.id}:`, error.message);
        await prisma.video.update({
          where: { id: video.id },
          data: { visionStatus: 'failed' },
        }).catch(() => { });
      }
    };

    await Promise.allSettled([runTranscription(), runVision()]);
  });
};

router.post('/', authenticateToken, handleUpload(upload.single('video'), '100MB'), async (req, res) => {
  const tempFilePath = req.file?.path;
  let uploadedPublicId = null;

  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No video file provided' });
    }

    const safeTitle = typeof req.body.title === 'string' && req.body.title.trim()
      ? req.body.title.trim().slice(0, MAX_TITLE_LENGTH)
      : `Video ${new Date().toLocaleDateString()}`;
    const safeDescription = typeof req.body.description === 'string'
      ? req.body.description.trim().slice(0, MAX_DESCRIPTION_LENGTH)
      : '';

    console.log('Uploading video to Cloudinary from temp file...');

    const uploadResult = await cloudinary.uploader.upload(tempFilePath, {
      resource_type: 'video',
      folder: 'footage-flow',
      public_id: `video_${req.user.userId}_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`,
      eager: [
        { width: 300, height: 200, crop: 'fill', format: 'jpg', resource_type: 'image' },
      ],
      chunk_size: 10000000,
      timeout: 300000,
      use_filename: false,
      unique_filename: true,
    });
    uploadedPublicId = uploadResult.public_id;

    console.log('Video uploaded to Cloudinary:', uploadedPublicId);

    const video = await prisma.video.create({
      data: {
        userId: req.user.userId,
        title: safeTitle,
        description: safeDescription,
        url: uploadResult.secure_url,
        cloudinaryId: uploadedPublicId,
        duration: typeof uploadResult.duration === 'number' ? uploadResult.duration : null,
        thumbnailUrl: uploadResult.eager?.[0]?.secure_url || null,
        transcriptionStatus: 'pending',
        visionStatus: 'pending',
      },
    });
    uploadedPublicId = null;

    console.log('Video metadata saved to PostgreSQL:', video.id);

    startBackgroundProcessing(video);

    res.status(201).json({
      message: 'Video uploaded successfully',
      video: {
        id: video.id,
        title: video.title,
        description: video.description,
        url: video.url,
        thumbnailUrl: video.thumbnailUrl,
        duration: video.duration,
        uploadDate: video.uploadDate,
        transcriptionStatus: video.transcriptionStatus,
        visionStatus: video.visionStatus,
      },
    });
  } catch (error) {
    console.error('Upload error:', error.message);

    if (uploadedPublicId) {
      await cloudinary.uploader.destroy(uploadedPublicId, { resource_type: 'video' }).catch((cleanupErr) => {
        console.warn('Failed to clean up orphaned Cloudinary video:', cleanupErr.message);
      });
    }

    if (error.http_code === 499 || error.name === 'TimeoutError') {
      return res.status(504).json({ error: 'Upload timeout - please try again with a smaller file.' });
    }

    res.status(500).json({
      error: 'Failed to upload video',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined,
    });
  } finally {
    removeFileQuietly(tempFilePath);
  }
});

router.get('/status/:videoId', authenticateToken, async (req, res) => {
  try {
    const video = await prisma.video.findFirst({
      where: {
        id: req.params.videoId,
        userId: req.user.userId,
      },
      select: {
        id: true,
        title: true,
        transcriptionStatus: true,
        visionStatus: true,
        uploadDate: true,
      },
    });

    if (!video) {
      return res.status(404).json({ error: 'Video not found' });
    }

    res.json(video);
  } catch (error) {
    console.error('Error fetching upload status:', error.message);
    res.status(500).json({ error: 'Failed to fetch upload status' });
  }
});

router.post('/image', authenticateToken, handleUpload(imageUpload.single('image'), '5MB'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No image file provided' });
    }

    const uploadResult = await new Promise((resolve, reject) => {
      const uploadStream = cloudinary.uploader.upload_stream(
        {
          resource_type: 'image',
          folder: 'footage-flow/avatars',
          public_id: `avatar_${req.user.userId}_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`,
          transformation: [
            { width: 400, height: 400, crop: 'fill', gravity: 'face' },
            { quality: 'auto', fetch_format: 'auto' },
          ],
        },
        (error, result) => {
          if (error) {
            reject(new Error(`Upload failed: ${error.message || 'Unknown error'}`));
          } else {
            resolve(result);
          }
        }
      );

      uploadStream.end(req.file.buffer);
    });

    res.status(201).json({
      message: 'Image uploaded successfully',
      imageUrl: uploadResult.secure_url,
    });
  } catch (error) {
    console.error('Image upload error:', error.message);

    res.status(500).json({
      error: 'Failed to upload image',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined,
    });
  }
});

module.exports = router;
