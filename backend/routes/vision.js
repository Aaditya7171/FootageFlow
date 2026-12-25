const express = require('express');
const router = express.Router();
const prisma = require('../services/prisma');
const visionService = require('../services/visionService');
const { authenticateToken } = require('../auth');
const { claimVideoStage } = require('../services/mediaUtils');

// Analyze a specific video (owner-scoped + atomic claim)
router.post('/analyze/:videoId', authenticateToken, async (req, res) => {
  try {
    const { videoId } = req.params;
    const { frameInterval = 5 } = req.body;

    const video = await prisma.video.findFirst({
      where: {
        id: videoId,
        userId: req.user.userId,
      },
    });

    if (!video) {
      return res.status(404).json({
        success: false,
        error: 'Video not found',
      });
    }

    const claimed = await claimVideoStage(videoId, 'visionStatus');
    if (!claimed && video.visionStatus === 'processing') {
      return res.status(409).json({
        success: false,
        error: 'Vision analysis already in progress',
      });
    }

    const result = await visionService.processVideoVision(videoId, video.url, frameInterval);

    res.json({
      success: true,
      message: 'Vision analysis completed',
      tags: result,
    });
  } catch (error) {
    console.error('Vision analysis route error:', error.message);
    res.status(500).json({
      success: false,
      error: error.message || 'Vision analysis failed',
    });
  }
});

// Get tags for a video (owner-scoped)
router.get('/tags/:videoId', authenticateToken, async (req, res) => {
  try {
    const { videoId } = req.params;

    const video = await prisma.video.findFirst({
      where: {
        id: videoId,
        userId: req.user.userId,
      },
    });

    if (!video) {
      return res.status(404).json({
        success: false,
        error: 'Video not found',
      });
    }

    const tags = await visionService.getVideoTags(videoId);

    res.json({
      success: true,
      tags,
    });
  } catch (error) {
    console.error('Get tags route error:', error.message);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to get tags',
    });
  }
});

// Search videos by tags (owner-scoped in DB query)
router.get('/search', authenticateToken, async (req, res) => {
  try {
    const { query } = req.query;

    if (!query || query.trim().length < 2) {
      return res.status(400).json({
        success: false,
        error: 'Search query must be at least 2 characters long',
      });
    }

    const results = await visionService.searchByTags(query.trim(), req.user.userId);

    res.json({
      success: true,
      results,
      query: query.trim(),
    });
  } catch (error) {
    console.error('Search by tags route error:', error.message);
    res.status(500).json({
      success: false,
      error: error.message || 'Search failed',
    });
  }
});

// Get vision analysis status for multiple videos (owner-scoped)
router.post('/status', authenticateToken, async (req, res) => {
  try {
    const { videoIds } = req.body;

    if (!Array.isArray(videoIds)) {
      return res.status(400).json({
        success: false,
        error: 'videoIds must be an array',
      });
    }

    const videos = await prisma.video.findMany({
      where: {
        id: { in: videoIds },
        userId: req.user.userId,
      },
      select: {
        id: true,
        visionStatus: true,
        tags: {
          select: {
            id: true,
            createdAt: true,
          },
          take: 1,
        },
      },
    });

    const statusMap = {};
    videos.forEach((video) => {
      statusMap[video.id] = {
        status: video.visionStatus,
        hasTags: video.tags.length > 0,
        tagsCreatedAt: video.tags[0]?.createdAt,
      };
    });

    res.json({
      success: true,
      statuses: statusMap,
    });
  } catch (error) {
    console.error('Get vision status route error:', error.message);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to get vision status',
    });
  }
});

// Get all unique tags for user's videos
router.get('/all-tags', authenticateToken, async (req, res) => {
  try {
    const tags = await prisma.tag.findMany({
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
      distinct: ['label'],
      orderBy: {
        confidence: 'desc',
      },
      take: 100,
    });

    const tagsByType = {};
    tags.forEach((tag) => {
      if (!tagsByType[tag.type]) {
        tagsByType[tag.type] = [];
      }
      tagsByType[tag.type].push({
        label: tag.label,
        confidence: tag.confidence,
      });
    });

    res.json({
      success: true,
      tags: tagsByType,
      totalTags: tags.length,
    });
  } catch (error) {
    console.error('Get all tags route error:', error.message);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to get tags',
    });
  }
});

module.exports = router;
