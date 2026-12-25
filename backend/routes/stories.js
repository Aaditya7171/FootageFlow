const express = require('express');
const prisma = require('../services/prisma');
const { authenticateToken } = require('../auth');
const storyGenerationService = require('../services/storyGenerationService');

const router = express.Router();

const STORY_INCLUDE = {
  storyVideos: {
    orderBy: { order: 'asc' },
    include: {
      video: {
        select: {
          id: true,
          title: true,
          thumbnailUrl: true,
          duration: true,
          url: true,
        },
      },
    },
  },
};

const serializeStoryRecord = (record) => {
  let parsed = {};
  if (record.storyData) {
    try {
      parsed = JSON.parse(record.storyData);
    } catch {
      parsed = {};
    }
  }

  const playableUrl = record.generatedVideoUrl || parsed.generatedVideoUrl || parsed.videoUrl || null;
  const isVideoStory = parsed.storyType === 'video' || (!parsed.content && Boolean(parsed.storyPlan));
  const isVideoGenerated = Boolean(playableUrl);

  return {
    ...parsed,
    id: record.id,
    userId: record.userId,
    prompt: record.prompt,
    // Never report a video story as completed if no playable video exists!
    status: isVideoStory && !isVideoGenerated && record.status === 'completed' ? 'failed' : record.status,
    generatedVideoUrl: playableUrl,
    videoUrl: playableUrl,
    isVideoGenerated,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    storyVideos: record.storyVideos || [],
  };
};

const buildStoryVideoCreates = (storyPlan, validVideoIdSet) => {
  const planClips = Array.isArray(storyPlan?.segments)
    ? storyPlan.segments
    : Array.isArray(storyPlan?.clips)
    ? storyPlan.clips
    : [];

  return planClips
    .filter((clip) => clip && validVideoIdSet.has(clip.videoId))
    .map((clip, idx) => ({
      videoId: clip.videoId,
      order: idx,
      startTime: typeof clip.startTime === 'number' ? clip.startTime : null,
      endTime: typeof clip.endTime === 'number' ? clip.endTime : null,
    }));
};

// Generate a new story (persisted in PostgreSQL with accurate lifecycle status)
router.post('/generate', authenticateToken, async (req, res) => {
  try {
    const {
      prompt,
      storyType = 'text',
      selectedVideoIds,
      targetDuration = 'auto',
      style,
      aspectRatio = '16:9',
      captions = false,
      trimSilence = false,
    } = req.body;
    const userId = req.user.userId;

    if (!prompt || typeof prompt !== 'string' || prompt.trim().length === 0) {
      return res.status(400).json({
        success: false,
        error: 'Story prompt is required',
      });
    }

    if (prompt.length > 500) {
      return res.status(400).json({
        success: false,
        error: 'Prompt is too long (max 500 characters)',
      });
    }

    if (storyType !== 'text' && storyType !== 'video') {
      return res.status(400).json({
        success: false,
        error: 'Invalid story type. Must be "text" or "video"',
      });
    }

    const explicitIds = Array.isArray(selectedVideoIds)
      ? selectedVideoIds.filter((id) => typeof id === 'string' && id.trim())
      : [];

    const videos = await prisma.video.findMany({
      where: {
        userId,
        ...(explicitIds.length > 0 ? { id: { in: explicitIds } } : {}),
      },
      include: {
        tags: true,
        transcript: true,
      },
      orderBy: { uploadDate: 'desc' },
    });

    if (videos.length === 0) {
      return res.status(400).json({
        success: false,
        error:
          explicitIds.length > 0
            ? 'Selected videos not found'
            : 'No videos available for story generation',
      });
    }

    // Preserve explicit selection order when provided
    const orderedVideos =
      explicitIds.length > 0
        ? explicitIds
            .map((id) => videos.find((v) => v.id === id))
            .filter(Boolean)
        : videos;

    const storyOptions = {
      targetDuration,
      style,
      aspectRatio,
      captions: Boolean(captions),
      trimSilence: Boolean(trimSilence),
    };

    const transcriptsByVideoId = {};
    for (const v of orderedVideos) {
      if (v.transcript) transcriptsByVideoId[v.id] = v.transcript;
    }

    // Create initial DB record in 'planning' state so status is accurate throughout
    const initialStory = await prisma.story.create({
      data: {
        userId,
        prompt: prompt.trim(),
        status: 'planning',
        storyData: JSON.stringify({
          storyType,
          selectedVideoIds: orderedVideos.map((v) => v.id),
          options: storyOptions,
        }),
      },
    });

    const updateStatus = async (status) => {
      await prisma.story.update({
        where: { id: initialStory.id },
        data: { status },
      }).catch(() => {});
    };

    let result;
    if (storyType === 'text') {
      result = await storyGenerationService.generateTextStory(
        prompt.trim(),
        orderedVideos,
        transcriptsByVideoId,
        storyOptions
      );
    } else {
      result = await storyGenerationService.generateVideoStory(
        prompt.trim(),
        orderedVideos,
        orderedVideos.map((v) => v.id),
        storyOptions,
        { onStatus: updateStatus }
      );
    }

    const finalPlayableUrl = result.generatedVideoUrl || result.videoUrl || null;
    const finalStatus =
      storyType === 'text'
        ? 'completed'
        : finalPlayableUrl
        ? 'completed'
        : 'failed';

    const storyDataPayload = {
      ...result,
      storyType,
      title: result.title || prompt.slice(0, 60),
      content: result.content || null,
      storyPlan: result.storyPlan || null,
      videoIds: orderedVideos.map((v) => v.id),
      selectedVideoIds: orderedVideos.map((v) => v.id),
      options: storyOptions,
      isVideoGenerated: Boolean(finalPlayableUrl),
      renderError: result.renderError || null,
    };

    const validVideoIdSet = new Set(orderedVideos.map((v) => v.id));
    const storyVideoCreates = buildStoryVideoCreates(result.storyPlan, validVideoIdSet);

    const updated = await prisma.story.update({
      where: { id: initialStory.id },
      data: {
        generatedVideoUrl: finalPlayableUrl,
        storyData: JSON.stringify(storyDataPayload),
        status: finalStatus,
        ...(storyVideoCreates.length > 0
          ? {
              storyVideos: {
                deleteMany: {},
                create: storyVideoCreates,
              },
            }
          : {}),
      },
      include: STORY_INCLUDE,
    });

    const story = serializeStoryRecord(updated);

    res.json({
      success: finalStatus === 'completed',
      story,
      message:
        storyType === 'text'
          ? 'Text story generated successfully!'
          : finalStatus === 'completed'
          ? 'Video story generated and rendered successfully!'
          : `Story plan saved, but rendering failed: ${result.renderError || 'Unknown render error'}`,
    });
  } catch (error) {
    console.error('Error generating story:', error.message);
    res.status(500).json({
      success: false,
      error: 'Failed to generate story',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined,
    });
  }
});

// Retry rendering an existing saved video story plan (NO Gemini call!)
router.post('/:id/retry-render', authenticateToken, async (req, res) => {
  try {
    const record = await prisma.story.findFirst({
      where: {
        id: req.params.id,
        userId: req.user.userId,
      },
      include: STORY_INCLUDE,
    });

    if (!record) {
      return res.status(404).json({ success: false, error: 'Story not found' });
    }

    let parsed = {};
    if (record.storyData) {
      try {
        parsed = JSON.parse(record.storyData);
      } catch {
        parsed = {};
      }
    }

    // Reconstruct plan from storyData OR ordered StoryVideo rows
    let storyPlan = parsed.storyPlan || null;
    if (!storyPlan || !Array.isArray(storyPlan.segments) || storyPlan.segments.length === 0) {
      if (record.storyVideos && record.storyVideos.length > 0) {
        const segments = record.storyVideos.map((sv, idx) => {
          const start = typeof sv.startTime === 'number' ? sv.startTime : 0;
          const end =
            typeof sv.endTime === 'number' && sv.endTime > start
              ? sv.endTime
              : sv.video?.duration || 0;
          return {
            id: `segment_${idx + 1}`,
            videoId: sv.videoId,
            title: `Segment ${idx + 1}: ${sv.video?.title || 'Clip'}`,
            startTime: start,
            endTime: end,
            duration: Math.max(0, end - start),
            description: `Clip from ${sv.video?.title || 'video'}`,
            transition: idx < record.storyVideos.length - 1 ? 'fade' : 'none',
          };
        });
        storyPlan = {
          title: parsed.title || record.prompt,
          description: parsed.description || record.prompt,
          segments,
          clips: segments,
          totalDuration: segments.reduce((sum, s) => sum + s.duration, 0),
        };
      }
    }

    if (!storyPlan || !Array.isArray(storyPlan.segments) || storyPlan.segments.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'No saved editing plan found to retry rendering.',
      });
    }

    const planVideoIds = Array.from(new Set(storyPlan.segments.map((s) => s.videoId).filter(Boolean)));
    const videos = await prisma.video.findMany({
      where: {
        userId: req.user.userId,
        id: { in: planVideoIds },
      },
    });

    if (videos.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'Source videos referenced by this story plan are no longer available.',
      });
    }

    const updateStatus = async (status) => {
      await prisma.story.update({
        where: { id: record.id },
        data: { status },
      }).catch(() => {});
    };

    const result = await storyGenerationService.renderExistingPlan(storyPlan, videos, {
      storyId: record.id,
      title: parsed.title || storyPlan.title,
      description: parsed.description || storyPlan.description,
      aspectRatio: parsed.options?.aspectRatio || storyPlan.aspectRatio || '16:9',
      onStatus: updateStatus,
    });

    const playableUrl = result.generatedVideoUrl || result.videoUrl || null;
    const finalStatus = playableUrl ? 'completed' : 'failed';

    const updated = await prisma.story.update({
      where: { id: record.id },
      data: {
        generatedVideoUrl: playableUrl,
        status: finalStatus,
        storyData: JSON.stringify({
          ...parsed,
          ...result,
          storyType: 'video',
          storyPlan: result.storyPlan || storyPlan,
          isVideoGenerated: Boolean(playableUrl),
          renderError: result.renderError || null,
        }),
      },
      include: STORY_INCLUDE,
    });

    const story = serializeStoryRecord(updated);

    res.json({
      success: finalStatus === 'completed',
      story,
      message:
        finalStatus === 'completed'
          ? 'Video rendered and uploaded successfully!'
          : `Retry rendering failed: ${result.renderError || 'Unknown render error'}`,
    });
  } catch (error) {
    console.error('Error retrying story render:', error.message);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to retry rendering',
    });
  }
});

// Get all user stories from PostgreSQL
router.get('/', authenticateToken, async (req, res) => {
  try {
    const records = await prisma.story.findMany({
      where: { userId: req.user.userId },
      include: STORY_INCLUDE,
      orderBy: { createdAt: 'desc' },
    });

    res.json({
      success: true,
      stories: records.map(serializeStoryRecord),
    });
  } catch (error) {
    console.error('Error fetching stories:', error.message);
    res.status(500).json({ success: false, error: 'Failed to fetch stories' });
  }
});

// Get single story (owner-scoped)
router.get('/:id', authenticateToken, async (req, res) => {
  try {
    const record = await prisma.story.findFirst({
      where: {
        id: req.params.id,
        userId: req.user.userId,
      },
      include: STORY_INCLUDE,
    });

    if (!record) {
      return res.status(404).json({
        success: false,
        error: 'Story not found',
      });
    }

    res.json({
      success: true,
      story: serializeStoryRecord(record),
    });
  } catch (error) {
    console.error('Error fetching story:', error.message);
    res.status(500).json({ success: false, error: 'Failed to fetch story' });
  }
});

// Delete story (owner-scoped)
router.delete('/:id', authenticateToken, async (req, res) => {
  try {
    const existing = await prisma.story.findFirst({
      where: {
        id: req.params.id,
        userId: req.user.userId,
      },
    });

    if (!existing) {
      return res.status(404).json({ error: 'Story not found' });
    }

    await prisma.story.delete({ where: { id: existing.id } });
    res.json({ success: true, message: 'Story deleted successfully' });
  } catch (error) {
    console.error('Error deleting story:', error.message);
    res.status(500).json({ error: 'Failed to delete story' });
  }
});

// Get story generation status (owner-scoped)
router.get('/:id/status', authenticateToken, async (req, res) => {
  try {
    const story = await prisma.story.findFirst({
      where: {
        id: req.params.id,
        userId: req.user.userId,
      },
      select: {
        id: true,
        prompt: true,
        status: true,
        createdAt: true,
        updatedAt: true,
        generatedVideoUrl: true,
        storyVideos: {
          select: {
            order: true,
            startTime: true,
            endTime: true,
            video: {
              select: {
                id: true,
                title: true,
                thumbnailUrl: true,
              },
            },
          },
          orderBy: { order: 'asc' },
        },
      },
    });

    if (!story) {
      return res.status(404).json({ error: 'Story not found' });
    }

    res.json({
      id: story.id,
      prompt: story.prompt,
      status: story.status,
      createdAt: story.createdAt,
      updatedAt: story.updatedAt,
      hasVideo: Boolean(story.generatedVideoUrl),
      clipCount: story.storyVideos.length,
      clips: story.storyVideos,
    });
  } catch (error) {
    console.error('Error fetching story status:', error.message);
    res.status(500).json({ error: 'Failed to fetch story status' });
  }
});

// Regenerate story preserving original prompt, selected videos, storyType, and settings
router.post('/:id/regenerate', authenticateToken, async (req, res) => {
  try {
    const existingStory = await prisma.story.findFirst({
      where: {
        id: req.params.id,
        userId: req.user.userId,
      },
      include: STORY_INCLUDE,
    });

    if (!existingStory) {
      return res.status(404).json({ success: false, error: 'Story not found' });
    }

    let parsed = {};
    if (existingStory.storyData) {
      try {
        parsed = JSON.parse(existingStory.storyData);
      } catch {
        parsed = {};
      }
    }

    const originalType = parsed.storyType === 'text' ? 'text' : 'video';
    const originalIds = Array.isArray(parsed.selectedVideoIds) && parsed.selectedVideoIds.length > 0
      ? parsed.selectedVideoIds
      : Array.isArray(parsed.videoIds) && parsed.videoIds.length > 0
      ? parsed.videoIds
      : Array.from(new Set((existingStory.storyVideos || []).map((sv) => sv.videoId)));
    const originalOptions = parsed.options || {};

    const videos = await prisma.video.findMany({
      where: {
        userId: req.user.userId,
        ...(originalIds.length > 0 ? { id: { in: originalIds } } : {}),
      },
      include: { tags: true, transcript: true },
    });

    if (videos.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'Original source videos are no longer available.',
      });
    }

    const orderedVideos =
      originalIds.length > 0
        ? originalIds.map((id) => videos.find((v) => v.id === id)).filter(Boolean)
        : videos;

    const updateStatus = async (status) => {
      await prisma.story.update({
        where: { id: existingStory.id },
        data: { status },
      }).catch(() => {});
    };

    const transcriptsByVideoId = {};
    for (const v of orderedVideos) {
      if (v.transcript) transcriptsByVideoId[v.id] = v.transcript;
    }

    const result =
      originalType === 'text'
        ? await storyGenerationService.generateTextStory(
            existingStory.prompt,
            orderedVideos,
            transcriptsByVideoId,
            originalOptions
          )
        : await storyGenerationService.generateVideoStory(
            existingStory.prompt,
            orderedVideos,
            orderedVideos.map((v) => v.id),
            originalOptions,
            { onStatus: updateStatus }
          );

    const playableUrl = result.generatedVideoUrl || result.videoUrl || null;
    const finalStatus =
      originalType === 'text'
        ? 'completed'
        : playableUrl
        ? 'completed'
        : 'failed';

    const validVideoIdSet = new Set(orderedVideos.map((v) => v.id));
    const storyVideoCreates = buildStoryVideoCreates(result.storyPlan, validVideoIdSet);

    const updated = await prisma.story.update({
      where: { id: existingStory.id },
      data: {
        generatedVideoUrl: playableUrl,
        status: finalStatus,
        storyData: JSON.stringify({
          ...parsed,
          ...result,
          storyType: originalType,
          selectedVideoIds: orderedVideos.map((v) => v.id),
          videoIds: orderedVideos.map((v) => v.id),
          options: originalOptions,
          isVideoGenerated: Boolean(playableUrl),
          renderError: result.renderError || null,
        }),
        ...(storyVideoCreates.length > 0
          ? {
              storyVideos: {
                deleteMany: {},
                create: storyVideoCreates,
              },
            }
          : {}),
      },
      include: STORY_INCLUDE,
    });

    res.json({
      success: finalStatus === 'completed',
      story: serializeStoryRecord(updated),
      message:
        finalStatus === 'completed'
          ? 'Story regenerated successfully!'
          : `Story regenerated, but rendering failed: ${result.renderError || 'Unknown error'}`,
    });
  } catch (error) {
    console.error('Error regenerating story:', error.message);
    res.status(500).json({ success: false, error: 'Failed to regenerate story' });
  }
});

// Get story suggestions based on user's videos
router.get('/suggestions/prompts', authenticateToken, async (req, res) => {
  try {
    const topTags = await prisma.tag.findMany({
      where: {
        video: {
          userId: req.user.userId,
        },
      },
      select: {
        label: true,
        type: true,
      },
      orderBy: {
        confidence: 'desc',
      },
      take: 10,
    });

    const suggestions = [
      'Merge the first 5 seconds of both selected videos into one 10-second video',
      'Make a story of my Goa trip',
      'Show my trekking moments',
      'Create a day in the life video story',
      'Create a behind-the-scenes documentary',
    ];

    res.json({
      suggestions: suggestions.slice(0, 5),
      basedOnTags: topTags.slice(0, 5),
    });
  } catch (error) {
    console.error('Error generating suggestions:', error.message);
    res.status(500).json({ error: 'Failed to generate suggestions' });
  }
});

module.exports = router;
