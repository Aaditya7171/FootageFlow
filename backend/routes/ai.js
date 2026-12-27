const express = require('express');
const prisma = require('../services/prisma');
const { authenticateToken } = require('../auth');
const { extractTranscriptText, findTranscriptMatches } = require('../services/mediaUtils');

const router = express.Router();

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

module.exports = router;
