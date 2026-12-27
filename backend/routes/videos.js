const express = require('express');
const { v2: cloudinary } = require('cloudinary');
const prisma = require('../services/prisma');
const { authenticateToken } = require('../auth');
const { extractTranscriptText, findTranscriptMatches } = require('../services/mediaUtils');

const router = express.Router();

const MAX_TITLE_LENGTH = 150;
const MAX_DESCRIPTION_LENGTH = 2000;

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

const VIDEO_INCLUDE = {
  tags: {
    select: {
      id: true,
      label: true,
      confidence: true,
      type: true,
      timestamp: true,
      createdAt: true,
    },
    orderBy: { confidence: 'desc' },
  },
  transcript: {
    select: {
      id: true,
      transcriptions: true,
      processedLanguages: true,
      processingStatus: true,
      createdAt: true,
      updatedAt: true,
    },
  },
};

router.get('/', authenticateToken, async (req, res) => {
  try {
    const videos = await prisma.video.findMany({
      where: { userId: req.user.userId },
      include: VIDEO_INCLUDE,
      orderBy: { uploadDate: 'desc' },
    });

    res.json({
      success: true,
      videos,
    });
  } catch (error) {
    console.error('Error fetching videos:', error.message);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch videos',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined,
    });
  }
});

router.get('/search', authenticateToken, async (req, res) => {
  try {
    const rawQuery = typeof req.query.query === 'string' ? req.query.query.trim() : '';

    if (!rawQuery) {
      return res.status(400).json({ error: 'Search query is required' });
    }

    const qLower = rawQuery.toLowerCase();

    const videos = await prisma.video.findMany({
      where: { userId: req.user.userId },
      include: VIDEO_INCLUDE,
      orderBy: { uploadDate: 'desc' },
    });

    const matched = videos
      .map((video) => {
        const titleMatch = video.title?.toLowerCase().includes(qLower);
        const descMatch = video.description?.toLowerCase().includes(qLower);
        const tagMatches = (video.tags || []).filter((t) =>
          t.label?.toLowerCase().includes(qLower)
        );
        const transcriptMatches = video.transcript?.transcriptions
          ? findTranscriptMatches(video.transcript.transcriptions, rawQuery)
          : [];
        const plainTextMatch =
          transcriptMatches.length > 0 ||
          extractTranscriptText(video.transcript?.transcriptions)
            .toLowerCase()
            .includes(qLower);

        if (!titleMatch && !descMatch && tagMatches.length === 0 && !plainTextMatch) {
          return null;
        }

        const relevanceScore =
          (titleMatch ? 10 : 0) +
          (descMatch ? 5 : 0) +
          tagMatches.length * 3 +
          transcriptMatches.length * 2 +
          (plainTextMatch && transcriptMatches.length === 0 ? 1 : 0);

        return {
          ...video,
          relevanceScore,
          matches: {
            title: Boolean(titleMatch),
            description: Boolean(descMatch),
            tags: tagMatches,
            transcripts: transcriptMatches,
          },
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.relevanceScore - a.relevanceScore);

    res.json(matched);
  } catch (error) {
    console.error('Error searching videos:', error.message);
    res.status(500).json({ error: 'Failed to search videos' });
  }
});

router.get('/:id', authenticateToken, async (req, res) => {
  try {
    const video = await prisma.video.findFirst({
      where: {
        id: req.params.id,
        userId: req.user.userId,
      },
      include: VIDEO_INCLUDE,
    });

    if (!video) {
      return res.status(404).json({
        success: false,
        error: 'Video not found',
      });
    }

    res.json({
      success: true,
      video,
    });
  } catch (error) {
    console.error('Error fetching video:', error.message);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch video',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined,
    });
  }
});

router.put('/:id', authenticateToken, async (req, res) => {
  try {
    const { title, description } = req.body;

    const existing = await prisma.video.findFirst({
      where: {
        id: req.params.id,
        userId: req.user.userId,
      },
    });

    if (!existing) {
      return res.status(404).json({ error: 'Video not found' });
    }

    const updateData = {};
    if (typeof title === 'string' && title.trim()) {
      updateData.title = title.trim().slice(0, MAX_TITLE_LENGTH);
    }
    if (typeof description === 'string') {
      updateData.description = description.trim().slice(0, MAX_DESCRIPTION_LENGTH);
    }

    if (Object.keys(updateData).length === 0) {
      return res.status(400).json({ error: 'Provide a valid title or description to update' });
    }

    const updatedVideo = await prisma.video.update({
      where: { id: existing.id },
      data: updateData,
      include: VIDEO_INCLUDE,
    });

    res.json(updatedVideo);
  } catch (error) {
    console.error('Error updating video:', error.message);
    res.status(500).json({ error: 'Failed to update video' });
  }
});

router.delete('/:id', authenticateToken, async (req, res) => {
  try {
    const video = await prisma.video.findFirst({
      where: {
        id: req.params.id,
        userId: req.user.userId,
      },
    });

    if (!video) {
      return res.status(404).json({ error: 'Video not found' });
    }

    await prisma.video.delete({
      where: { id: video.id },
    });

    if (video.cloudinaryId) {
      await cloudinary.uploader
        .destroy(video.cloudinaryId, { resource_type: 'video' })
        .catch((cleanupErr) => {
          console.warn(`Failed to delete Cloudinary video ${video.cloudinaryId}:`, cleanupErr.message);
        });
    }

    res.json({ message: 'Video deleted successfully' });
  } catch (error) {
    console.error('Error deleting video:', error.message);
    res.status(500).json({ error: 'Failed to delete video' });
  }
});

module.exports = router;
