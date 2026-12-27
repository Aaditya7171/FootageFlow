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

const parseStoryData = (storyData) => {
  if (!storyData) return {};
  try {
    return JSON.parse(storyData) || {};
  } catch {
    return {};
  }
};

const getOwnedStory = (storyId, userId, options = {}) =>
  prisma.story.findFirst({
    where: {
      id: storyId,
      userId,
    },
    ...options,
  });

const createStatusUpdater = (storyId) => async (status) => {
  await prisma.story.update({
    where: { id: storyId },
    data: { status },
  }).catch(() => { });
};

const buildTranscriptsMap = (videos) => {
  const transcriptsByVideoId = {};
  for (const v of videos) {
    if (v.transcript) transcriptsByVideoId[v.id] = v.transcript;
  }
  return transcriptsByVideoId;
};

const serializeStoryRecord = (record) => {
  const parsed = parseStoryData(record.storyData);
  const playableUrl = record.generatedVideoUrl || parsed.generatedVideoUrl || parsed.videoUrl || null;
  const isVideoStory = parsed.storyType === 'video' || (!parsed.content && Boolean(parsed.storyPlan));
  const isVideoGenerated = Boolean(playableUrl);

  return {
    ...parsed,
    id: record.id,
    userId: record.userId,
    prompt: record.prompt,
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

router.post('/generate', authenticateToken, async (req, res) => {
  let initialStoryId = null;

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

    const transcriptsByVideoId = buildTranscriptsMap(orderedVideos);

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
    initialStoryId = initialStory.id;

    const updateStatus = createStatusUpdater(initialStory.id);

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

    if (initialStoryId) {
      await prisma.story.update({
        where: { id: initialStoryId },
        data: { status: 'failed' },
      }).catch(() => { });
    }

    res.status(500).json({
      success: false,
      error: 'Failed to generate story',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined,
    });
  }
});

router.post('/:id/retry-render', authenticateToken, async (req, res) => {
  try {
    const record = await getOwnedStory(req.params.id, req.user.userId, {
      include: STORY_INCLUDE,
    });

    if (!record) {
      return res.status(404).json({ success: false, error: 'Story not found' });
    }

    const parsed = parseStoryData(record.storyData);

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

    const result = await storyGenerationService.renderExistingPlan(storyPlan, videos, {
      storyId: record.id,
      title: parsed.title || storyPlan.title,
      description: parsed.description || storyPlan.description,
      aspectRatio: parsed.options?.aspectRatio || storyPlan.aspectRatio || '16:9',
      onStatus: createStatusUpdater(record.id),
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
      error: process.env.NODE_ENV === 'development'
        ? (error.message || 'Failed to retry rendering')
        : 'Failed to retry rendering',
    });
  }
});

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

router.delete('/:id', authenticateToken, async (req, res) => {
  try {
    const existing = await getOwnedStory(req.params.id, req.user.userId);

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

module.exports = router;