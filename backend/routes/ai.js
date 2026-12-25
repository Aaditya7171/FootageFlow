const express = require('express');
const prisma = require('../services/prisma');
const { authenticateToken } = require('../auth');
const transcriptionService = require('../services/simpleTranscriptionService');
const visionService = require('../services/simpleVisionService');
const {
  claimVideoStage,
  extractTranscriptText,
  findTranscriptMatches,
} = require('../services/mediaUtils');

const router = express.Router();

// Start transcription for a video (owner-scoped + atomic claim)
router.post('/transcribe/:videoId', authenticateToken, async (req, res) => {
  try {
    const { videoId } = req.params;

    const video = await prisma.video.findFirst({
      where: {
        id: videoId,
        userId: req.user.userId,
      },
    });

    if (!video) {
      return res.status(404).json({ error: 'Video not found' });
    }

    if (video.transcriptionStatus === 'completed') {
      return res.status(400).json({ error: 'Video already transcribed' });
    }

    const claimed = await claimVideoStage(videoId, 'transcriptionStatus');
    if (!claimed) {
      return res.status(409).json({ error: 'Transcription already in progress' });
    }

    transcriptionService.processVideoTranscription(videoId, video.url)
      .catch(async (error) => {
        console.error('Transcription process failed:', error.message);
        await prisma.video.update({
          where: { id: videoId },
          data: { transcriptionStatus: 'failed' },
        }).catch(() => {});
      });

    res.json({
      message: 'Transcription started',
      videoId,
      status: 'processing',
    });
  } catch (error) {
    console.error('Error starting transcription:', error.message);
    res.status(500).json({ error: 'Failed to start transcription' });
  }
});

// Start vision analysis for a video (owner-scoped + atomic claim)
router.post('/analyze/:videoId', authenticateToken, async (req, res) => {
  try {
    const { videoId } = req.params;

    const video = await prisma.video.findFirst({
      where: {
        id: videoId,
        userId: req.user.userId,
      },
    });

    if (!video) {
      return res.status(404).json({ error: 'Video not found' });
    }

    if (video.visionStatus === 'completed') {
      return res.status(400).json({ error: 'Video already analyzed' });
    }

    const claimed = await claimVideoStage(videoId, 'visionStatus');
    if (!claimed) {
      return res.status(409).json({ error: 'Vision analysis already in progress' });
    }

    visionService.processVideoVision(videoId, video.url)
      .catch(async (error) => {
        console.error('Vision analysis process failed:', error.message);
        await prisma.video.update({
          where: { id: videoId },
          data: { visionStatus: 'failed' },
        }).catch(() => {});
      });

    res.json({
      message: 'Vision analysis started',
      videoId,
      status: 'processing',
    });
  } catch (error) {
    console.error('Error starting vision analysis:', error.message);
    res.status(500).json({ error: 'Failed to start vision analysis' });
  }
});

// Process both transcription and vision analysis (owner-scoped + atomic claims)
router.post('/process/:videoId', authenticateToken, async (req, res) => {
  try {
    const { videoId } = req.params;

    const video = await prisma.video.findFirst({
      where: {
        id: videoId,
        userId: req.user.userId,
      },
    });

    if (!video) {
      return res.status(404).json({ error: 'Video not found' });
    }

    let startedTranscription = false;
    let startedVision = false;

    if (video.transcriptionStatus !== 'completed') {
      startedTranscription = await claimVideoStage(videoId, 'transcriptionStatus');
      if (startedTranscription) {
        transcriptionService.processVideoTranscription(videoId, video.url)
          .catch(async (error) => {
            console.error('Transcription failed:', error.message);
            await prisma.video.update({
              where: { id: videoId },
              data: { transcriptionStatus: 'failed' },
            }).catch(() => {});
          });
      }
    }

    if (video.visionStatus !== 'completed') {
      startedVision = await claimVideoStage(videoId, 'visionStatus');
      if (startedVision) {
        visionService.processVideoVision(videoId, video.url)
          .catch(async (error) => {
            console.error('Vision analysis failed:', error.message);
            await prisma.video.update({
              where: { id: videoId },
              data: { visionStatus: 'failed' },
            }).catch(() => {});
          });
      }
    }

    if (!startedTranscription && !startedVision) {
      return res.status(400).json({ error: 'Video processing already completed or in progress' });
    }

    res.json({
      message: 'Video processing started',
      videoId,
      processing: {
        transcription: startedTranscription,
        vision: startedVision,
      },
    });
  } catch (error) {
    console.error('Error starting video processing:', error.message);
    res.status(500).json({ error: 'Failed to start video processing' });
  }
});

// Get processing status (owner-scoped)
router.get('/status/:videoId', authenticateToken, async (req, res) => {
  try {
    const { videoId } = req.params;

    const video = await prisma.video.findFirst({
      where: {
        id: videoId,
        userId: req.user.userId,
      },
      select: {
        id: true,
        title: true,
        transcriptionStatus: true,
        visionStatus: true,
        transcript: {
          select: {
            id: true,
            processedLanguages: true,
            processingStatus: true,
            updatedAt: true,
          },
        },
        tags: {
          select: {
            id: true,
            label: true,
            confidence: true,
            type: true,
            timestamp: true,
          },
        },
      },
    });

    if (!video) {
      return res.status(404).json({ error: 'Video not found' });
    }

    res.json({
      videoId: video.id,
      title: video.title,
      transcription: {
        status: video.transcriptionStatus,
        hasTranscript: Boolean(video.transcript),
        processedLanguages: video.transcript?.processedLanguages || [],
      },
      vision: {
        status: video.visionStatus,
        tagCount: video.tags.length,
      },
      tags: video.tags,
      isProcessing: video.transcriptionStatus === 'processing' || video.visionStatus === 'processing',
      isCompleted: video.transcriptionStatus === 'completed' && video.visionStatus === 'completed',
    });
  } catch (error) {
    console.error('Error fetching processing status:', error.message);
    res.status(500).json({ error: 'Failed to fetch processing status' });
  }
});

// Enhanced search (fixed: no string filter on transcript relation!)
router.get('/search', authenticateToken, async (req, res) => {
  try {
    const { query, type } = req.query;

    if (!query || typeof query !== 'string' || !query.trim()) {
      return res.status(400).json({ error: 'Search query is required' });
    }

    const q = query.trim();
    const queryLower = q.toLowerCase();

    const videos = await prisma.video.findMany({
      where: { userId: req.user.userId },
      include: {
        tags: {
          select: {
            id: true,
            label: true,
            confidence: true,
            type: true,
            timestamp: true,
          },
          orderBy: { confidence: 'desc' },
        },
        transcript: {
          select: {
            id: true,
            transcriptions: true,
            processedLanguages: true,
            processingStatus: true,
          },
        },
      },
      orderBy: { uploadDate: 'desc' },
    });

    const scoredVideos = videos
      .map((video) => {
        let relevanceScore = 0;

        const filteredTags = (video.tags || []).filter((tag) => {
          const typeOk = !type || type === 'all' || tag.type === type;
          return typeOk && tag.label?.toLowerCase().includes(queryLower);
        });

        const titleMatch = (!type || type === 'all') && video.title?.toLowerCase().includes(queryLower);
        const descMatch = (!type || type === 'all') && video.description?.toLowerCase().includes(queryLower);

        const transcriptMatches =
          (!type || type === 'all') && video.transcript?.transcriptions
            ? findTranscriptMatches(video.transcript.transcriptions, q)
            : [];
        const hasTranscriptText =
          (!type || type === 'all') &&
          (transcriptMatches.length > 0 ||
            extractTranscriptText(video.transcript?.transcriptions).toLowerCase().includes(queryLower));

        if (!titleMatch && !descMatch && filteredTags.length === 0 && !hasTranscriptText) {
          return null;
        }

        if (titleMatch) relevanceScore += 10;
        if (descMatch) relevanceScore += 5;
        if (hasTranscriptText) relevanceScore += 3 + transcriptMatches.length;
        filteredTags.forEach((tag) => {
          relevanceScore += (tag.confidence || 0.5) * 2;
        });

        return { ...video, relevanceScore, transcriptMatches };
      })
      .filter(Boolean)
      .sort((a, b) => b.relevanceScore - a.relevanceScore);

    res.json({
      query: q,
      type: type || 'all',
      results: scoredVideos,
      count: scoredVideos.length,
    });
  } catch (error) {
    console.error('Error performing AI search:', error.message);
    res.status(500).json({ error: 'Failed to perform search' });
  }
});

// Get tag statistics (owner-scoped)
router.get('/tags/stats', authenticateToken, async (req, res) => {
  try {
    const tagStats = await prisma.tag.groupBy({
      by: ['type'],
      where: {
        video: {
          userId: req.user.userId,
        },
      },
      _count: {
        type: true,
      },
    });

    const topTags = await prisma.tag.findMany({
      where: {
        video: {
          userId: req.user.userId,
        },
      },
      select: {
        label: true,
        type: true,
        confidence: true,
      },
      orderBy: {
        confidence: 'desc',
      },
      take: 20,
    });

    res.json({
      byType: tagStats,
      topTags,
    });
  } catch (error) {
    console.error('Error fetching tag statistics:', error.message);
    res.status(500).json({ error: 'Failed to fetch tag statistics' });
  }
});

module.exports = router;
