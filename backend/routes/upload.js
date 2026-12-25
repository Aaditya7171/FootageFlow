const express = require('express');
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

// Configure Cloudinary
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
  timeout: 300000,
});

// Disk temp storage for videos (avoids buffering 100MB+ files in RAM)
const videoDiskStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    try {
      cb(null, ensureTempDir('uploads'));
    } catch (err) {
      cb(err);
    }
  },
  filename: (req, file, cb) => {
    const safeExt = path.extname(file.originalname || '').replace(/[^a-zA-Z0-9.]/g, '').slice(0, 10) || '.mp4';
    cb(null, `upload_${Date.now()}_${Math.random().toString(36).slice(2, 10)}${safeExt}`);
  },
});

const upload = multer({
  storage: videoDiskStorage,
  limits: {
    fileSize: 100 * 1024 * 1024, // 100MB limit
    files: 1,
  },
  fileFilter: (req, file, cb) => {
    if (file.mimetype && file.mimetype.startsWith('video/')) {
      cb(null, true);
    } else {
      cb(new Error('Only video files are allowed'), false);
    }
  },
});

// Memory storage for small avatar images (5MB max)
const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024,
    files: 1,
  },
  fileFilter: (req, file, cb) => {
    if (file.mimetype && file.mimetype.startsWith('image/')) {
      cb(null, true);
    } else {
      cb(new Error('Only image files are allowed'), false);
    }
  },
});

// Background processing helper using atomic PostgreSQL stage claims
const startBackgroundProcessing = (video) => {
  setImmediate(async () => {
    // 1. Transcription stage (no fake/mock fallback in production)
    const runTranscription = async () => {
      const claimed = await claimVideoStage(video.id, 'transcriptionStatus');
      if (!claimed) return;

      try {
        let txService;
        let txMethod;

        if (process.env.GROQ_API_KEY) {
          txService = require('../services/groqWhisperService');
          txMethod = 'transcribeVideoWithWhisper';
        } else if (process.env.DEEPGRAM_API_KEY) {
          txService = require('../services/deepgramTranscriptionService');
          txMethod = 'transcribeWithAutoDetection';
        } else {
          throw new Error('No transcription provider configured (set GROQ_API_KEY or DEEPGRAM_API_KEY)');
        }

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

        console.log(`✅ Transcription completed for video ${video.id} (${detectedLanguages.join(', ')})`);
      } catch (error) {
        console.error(`❌ Transcription failed for video ${video.id}:`, error.message);
        await prisma.video.update({
          where: { id: video.id },
          data: { transcriptionStatus: 'failed' },
        }).catch(() => {});
      }
    };

    // 2. Vision stage
    const runVision = async () => {
      const claimed = await claimVideoStage(video.id, 'visionStatus');
      if (!claimed) return;

      try {
        await visionService.processVideoVision(video.id, video.url);
      } catch (error) {
        console.error(`❌ Vision analysis failed for video ${video.id}:`, error.message);
        await prisma.video.update({
          where: { id: video.id },
          data: { visionStatus: 'failed' },
        }).catch(() => {});
      }
    };

    await Promise.allSettled([runTranscription(), runVision()]);
  });
};

// Upload video endpoint
router.post('/', authenticateToken, upload.single('video'), async (req, res) => {
  const tempFilePath = req.file?.path;

  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No video file provided' });
    }

    const { title, description } = req.body;

    console.log('Uploading video to Cloudinary from temp file...');

    const uploadResult = await cloudinary.uploader.upload(tempFilePath, {
      resource_type: 'video',
      folder: 'footage-flow',
      public_id: `video_${Date.now()}`,
      eager: [
        { width: 300, height: 200, crop: 'fill', format: 'jpg', resource_type: 'image' },
      ],
      chunk_size: 10000000,
      timeout: 300000,
      use_filename: false,
      unique_filename: true,
    });

    console.log('Video uploaded to Cloudinary:', uploadResult.public_id);

    // Save authoritative video record to PostgreSQL
    const video = await prisma.video.create({
      data: {
        userId: req.user.userId,
        title: (title && title.trim()) || `Video ${new Date().toLocaleDateString()}`,
        description: description || '',
        url: uploadResult.secure_url,
        cloudinaryId: uploadResult.public_id,
        duration: typeof uploadResult.duration === 'number' ? uploadResult.duration : null,
        thumbnailUrl: uploadResult.eager?.[0]?.secure_url || uploadResult.secure_url,
        transcriptionStatus: 'pending',
        visionStatus: 'pending',
      },
    });

    console.log('Video metadata saved to PostgreSQL:', video.id);

    // Start background processing after DB record exists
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

    if (error.message === 'Only video files are allowed') {
      return res.status(400).json({ error: error.message });
    }

    if (error.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ error: 'File size too large. Maximum size is 100MB.' });
    }

    if (error.http_code === 499 || error.name === 'TimeoutError') {
      return res.status(504).json({ error: 'Upload timeout - please try again with a smaller file.' });
    }

    res.status(500).json({
      error: 'Failed to upload video',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined,
    });
  } finally {
    // Always remove temporary upload file on every exit path
    removeFileQuietly(tempFilePath);
  }
});

// Get upload/processing status (owner-scoped)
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

// Upload profile image endpoint
router.post('/image', authenticateToken, imageUpload.single('image'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No image file provided' });
    }

    const uploadResult = await new Promise((resolve, reject) => {
      const uploadStream = cloudinary.uploader.upload_stream(
        {
          resource_type: 'image',
          folder: 'footage-flow/avatars',
          public_id: `avatar_${req.user.userId}_${Date.now()}`,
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

    if (error.message === 'Only image files are allowed') {
      return res.status(400).json({ error: error.message });
    }

    if (error.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ error: 'File size too large. Maximum size is 5MB.' });
    }

    res.status(500).json({
      error: 'Failed to upload image',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined,
    });
  }
});

module.exports = router;
