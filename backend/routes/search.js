const express = require('express');
const router = express.Router();
const transcriptionService = require('../services/transcriptionService');
const visionService = require('../services/visionService');
const { authenticateToken } = require('../auth');
const prisma = require('../services/prisma');
const { extractTranscriptText } = require('../services/mediaUtils');

// Combined search endpoint (owner-scoped)
router.get('/', authenticateToken, async (req, res) => {
  try {
    const { query, type = 'all' } = req.query;

    if (!query || query.trim().length < 2) {
      return res.status(400).json({
        success: false,
        error: 'Search query must be at least 2 characters long',
      });
    }

    const searchQuery = query.trim();
    const results = {
      transcripts: [],
      tags: [],
      videos: [],
    };

    if (type === 'all' || type === 'transcripts') {
      try {
        results.transcripts = await transcriptionService.searchTranscripts(searchQuery, req.user.userId);
      } catch (error) {
        console.error('Transcript search error:', error.message);
      }
    }

    if (type === 'all' || type === 'tags') {
      try {
        results.tags = await visionService.searchByTags(searchQuery, req.user.userId);
      } catch (error) {
        console.error('Tag search error:', error.message);
      }
    }

    if (type === 'all' || type === 'videos') {
      try {
        const videoResults = await prisma.video.findMany({
          where: {
            userId: req.user.userId,
            OR: [
              { title: { contains: searchQuery, mode: 'insensitive' } },
              { description: { contains: searchQuery, mode: 'insensitive' } },
            ],
          },
          select: {
            id: true,
            title: true,
            description: true,
            thumbnailUrl: true,
            duration: true,
            uploadDate: true,
          },
          orderBy: { uploadDate: 'desc' },
        });

        results.videos = videoResults.map((video) => ({
          video,
          matchType: 'title_description',
        }));
      } catch (error) {
        console.error('Video search error:', error.message);
      }
    }

    const combinedResults = new Map();

    results.transcripts.forEach((result) => {
      const videoId = result.videoId;
      if (!combinedResults.has(videoId)) {
        combinedResults.set(videoId, {
          videoId,
          video: result.video,
          matches: {
            transcripts: result.matches,
            tags: [],
            titleDescription: false,
          },
        });
      } else {
        combinedResults.get(videoId).matches.transcripts = result.matches;
      }
    });

    results.tags.forEach((result) => {
      const videoId = result.video.id;
      if (!combinedResults.has(videoId)) {
        combinedResults.set(videoId, {
          videoId,
          video: result.video,
          matches: {
            transcripts: [],
            tags: result.tags,
            titleDescription: false,
          },
        });
      } else {
        combinedResults.get(videoId).matches.tags = result.tags;
      }
    });

    results.videos.forEach((result) => {
      const videoId = result.video.id;
      if (!combinedResults.has(videoId)) {
        combinedResults.set(videoId, {
          videoId,
          video: result.video,
          matches: {
            transcripts: [],
            tags: [],
            titleDescription: true,
          },
        });
      } else {
        combinedResults.get(videoId).matches.titleDescription = true;
      }
    });

    const finalResults = Array.from(combinedResults.values()).sort((a, b) => {
      const aScore =
        (a.matches.transcripts.length > 0 ? 1 : 0) +
        (a.matches.tags.length > 0 ? 1 : 0) +
        (a.matches.titleDescription ? 1 : 0);
      const bScore =
        (b.matches.transcripts.length > 0 ? 1 : 0) +
        (b.matches.tags.length > 0 ? 1 : 0) +
        (b.matches.titleDescription ? 1 : 0);
      return bScore - aScore;
    });

    res.json({
      success: true,
      query: searchQuery,
      results: finalResults,
      totalResults: finalResults.length,
      breakdown: {
        transcriptMatches: results.transcripts.length,
        tagMatches: results.tags.length,
        titleDescriptionMatches: results.videos.length,
      },
    });
  } catch (error) {
    console.error('Combined search route error:', error.message);
    res.status(500).json({
      success: false,
      error: error.message || 'Search failed',
    });
  }
});

// Get search suggestions based on user's tags and Transcript.transcriptions JSONB
router.get('/suggestions', authenticateToken, async (req, res) => {
  try {
    const query = typeof req.query.query === 'string' ? req.query.query.trim() : '';
    const queryLower = query.toLowerCase();

    const popularTags = await prisma.tag.findMany({
      where: {
        video: { userId: req.user.userId },
        ...(query ? { label: { contains: query, mode: 'insensitive' } } : {}),
      },
      select: {
        label: true,
        type: true,
      },
      distinct: ['label'],
      orderBy: { confidence: 'desc' },
      take: 10,
    });

    const transcripts = await prisma.transcript.findMany({
      where: {
        video: { userId: req.user.userId },
      },
      select: {
        transcriptions: true,
      },
      take: 10,
    });

    const words = new Set();
    transcripts.forEach((t) => {
      const text = extractTranscriptText(t.transcriptions).toLowerCase();
      const textWords = text.match(/\b\w{4,}\b/g) || [];
      textWords.forEach((word) => {
        if (!queryLower || word.includes(queryLower)) {
          words.add(word);
        }
      });
    });

    const suggestions = [
      ...popularTags.map((tag) => ({
        text: tag.label,
        type: 'tag',
        category: tag.type,
      })),
      ...Array.from(words)
        .slice(0, 10)
        .map((word) => ({
          text: word,
          type: 'transcript',
          category: 'word',
        })),
    ].slice(0, 15);

    res.json({
      success: true,
      suggestions,
      query,
    });
  } catch (error) {
    console.error('Search suggestions route error:', error.message);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to get suggestions',
    });
  }
});

module.exports = router;
