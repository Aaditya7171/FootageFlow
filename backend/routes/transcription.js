const express = require('express');
const router = express.Router();
const prisma = require('../services/prisma');
const deepgramTranscriptionService = require('../services/deepgramTranscriptionService');
const { authenticateToken } = require('../auth');
const { claimVideoStage, findTranscriptMatches } = require('../services/mediaUtils');

const MAX_STATUS_VIDEO_IDS = 100;

const getOwnedVideo = (videoId, userId, options = {}) =>
  prisma.video.findFirst({
    where: {
      id: videoId,
      userId,
    },
    ...options,
  });

const sendServerError = (res, logLabel, error, fallbackMessage) => {
  console.error(`${logLabel}:`, error.message);
  return res.status(500).json({
    success: false,
    error: process.env.NODE_ENV === 'development' ? (error.message || fallbackMessage) : fallbackMessage,
  });
};

// Get transcript for a video (owner-scoped)
router.get('/transcript/:videoId', authenticateToken, async (req, res) => {
  try {
    const video = await getOwnedVideo(req.params.videoId, req.user.userId, {
      include: { transcript: true },
    });

    if (!video) {
      return res.status(404).json({
        success: false,
        error: 'Video not found',
      });
    }

    if (!video.transcript) {
      return res.status(404).json({
        success: false,
        error: 'Transcript not found',
      });
    }

    res.json({
      success: true,
      transcript: video.transcript,
    });
  } catch (error) {
    return sendServerError(res, 'Get transcript route error', error, 'Failed to get transcript');
  }
});

// Search transcripts (owner-scoped in PostgreSQL query, uses Transcript.transcriptions JSONB)
router.get('/search', authenticateToken, async (req, res) => {
  try {
    const { query } = req.query;

    if (!query || typeof query !== 'string' || query.trim().length < 2) {
      return res.status(400).json({
        success: false,
        error: 'Search query must be at least 2 characters long',
      });
    }

    const q = query.trim();
    const transcripts = await prisma.transcript.findMany({
      where: {
        video: { userId: req.user.userId },
      },
      include: {
        video: {
          select: {
            id: true,
            userId: true,
            title: true,
            thumbnailUrl: true,
            duration: true,
          },
        },
      },
    });

    const userResults = transcripts
      .map((t) => {
        const matches = findTranscriptMatches(t.transcriptions, q);
        if (matches.length === 0) return null;
        return {
          videoId: t.videoId,
          video: t.video,
          matches,
        };
      })
      .filter(Boolean);

    res.json({
      success: true,
      results: userResults,
      query: q,
    });
  } catch (error) {
    return sendServerError(res, 'Search transcripts route error', error, 'Search failed');
  }
});

router.post('/status', authenticateToken, async (req, res) => {
  try {
    const { videoIds } = req.body;

    if (!Array.isArray(videoIds)) {
      return res.status(400).json({
        success: false,
        error: 'videoIds must be an array',
      });
    }

    const safeVideoIds = videoIds
      .filter((id) => typeof id === 'string' && id.trim().length > 0)
      .slice(0, MAX_STATUS_VIDEO_IDS);

    if (safeVideoIds.length === 0) {
      return res.json({
        success: true,
        statuses: {},
      });
    }

    const videos = await prisma.video.findMany({
      where: {
        id: { in: safeVideoIds },
        userId: req.user.userId,
      },
      select: {
        id: true,
        transcriptionStatus: true,
        transcript: {
          select: {
            id: true,
            createdAt: true,
            processedLanguages: true,
            processingStatus: true,
          },
        },
      },
    });

    const statusMap = {};
    videos.forEach((video) => {
      statusMap[video.id] = {
        status: video.transcriptionStatus,
        hasTranscript: Boolean(video.transcript),
        transcriptCreatedAt: video.transcript?.createdAt,
        processedLanguages: video.transcript?.processedLanguages || [],
      };
    });

    res.json({
      success: true,
      statuses: statusMap,
    });
  } catch (error) {
    return sendServerError(res, 'Get transcription status route error', error, 'Failed to get transcription status');
  }
});

router.post('/transcribe-multilingual/:videoId', authenticateToken, async (req, res) => {
  const { videoId } = req.params;
  let didStartProcessing = false;

  try {
    const { languages = ['en-US'] } = req.body;

    if (!Array.isArray(languages)) {
      return res.status(400).json({
        success: false,
        error: 'languages must be an array',
      });
    }

    const video = await getOwnedVideo(videoId, req.user.userId);

    if (!video) {
      return res.status(404).json({
        success: false,
        error: 'Video not found or access denied',
      });
    }

    const supportedLanguages = deepgramTranscriptionService.getSupportedLanguages();
    const validLanguages = languages.filter(
      (lang) => typeof lang === 'string' && deepgramTranscriptionService.isLanguageSupported(lang)
    );

    if (validLanguages.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'No valid languages specified',
        supportedLanguages: Object.keys(supportedLanguages),
      });
    }

    const claimed = await claimVideoStage(videoId, 'transcriptionStatus');
    if (!claimed && video.transcriptionStatus === 'processing') {
      return res.status(409).json({
        success: false,
        error: 'Transcription is already in progress for this video',
      });
    }

    await prisma.video.update({
      where: { id: videoId },
      data: { transcriptionStatus: 'processing' },
    });
    didStartProcessing = true;

    const result = await deepgramTranscriptionService.transcribeMultiLanguage(
      video.url,
      validLanguages
    );

    await prisma.transcript.upsert({
      where: { videoId },
      update: {
        transcriptions: result.transcriptions,
        processedLanguages: validLanguages,
        processingStatus: 'completed',
        updatedAt: new Date(),
      },
      create: {
        videoId,
        transcriptions: result.transcriptions,
        processedLanguages: validLanguages,
        processingStatus: 'completed',
      },
    });

    await prisma.video.update({
      where: { id: videoId },
      data: { transcriptionStatus: 'completed' },
    });

    res.json({
      success: true,
      message: 'Multilingual transcription completed',
      videoId,
      processedLanguages: validLanguages,
      transcriptions: result.transcriptions,
      metadata: result.metadata,
    });
  } catch (error) {
    if (didStartProcessing) {
      await prisma.video.updateMany({
        where: { id: videoId, userId: req.user.userId },
        data: { transcriptionStatus: 'failed' },
      }).catch(() => { });
    }

    return sendServerError(res, 'Multilingual transcription route error', error, 'Multilingual transcription failed');
  }
});

router.get('/transcript-multilingual/:videoId', authenticateToken, async (req, res) => {
  try {
    const { videoId } = req.params;
    const { language } = req.query;

    const video = await getOwnedVideo(videoId, req.user.userId, {
      include: {
        transcript: true,
      },
    });

    if (!video) {
      return res.status(404).json({
        success: false,
        error: 'Video not found or access denied',
      });
    }

    const transcript = video.transcript;
    if (!transcript) {
      return res.status(404).json({
        success: false,
        error: 'No transcript found for this video',
      });
    }

    if (language && transcript.transcriptions && transcript.transcriptions[language]) {
      return res.json({
        success: true,
        videoId,
        language,
        transcript: transcript.transcriptions[language],
        availableLanguages: transcript.processedLanguages || [],
      });
    }

    res.json({
      success: true,
      videoId,
      transcriptions: transcript.transcriptions || {},
      processedLanguages: transcript.processedLanguages || [],
      processingStatus: transcript.processingStatus || 'completed',
    });
  } catch (error) {
    return sendServerError(res, 'Get multilingual transcript route error', error, 'Failed to get transcript');
  }
});

router.get('/supported-languages', (req, res) => {
  try {
    const supportedLanguages = deepgramTranscriptionService.getSupportedLanguages();
    res.json({
      success: true,
      supportedLanguages,
    });
  } catch (error) {
    return sendServerError(res, 'Get supported languages route error', error, 'Failed to get supported languages');
  }
});

module.exports = router;
