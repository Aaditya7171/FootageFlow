const videoProcessingService = require('./videoProcessingService');

class StoryGenerationService {
  constructor() {
    this.geminiModelName = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
    this.model = null;

    try {
      if (process.env.GEMINI_API_KEY && !process.env.GEMINI_API_KEY.includes('YOUR_API_KEY')) {
        const { GoogleGenerativeAI } = require('@google/generative-ai');
        this.genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
        this.model = this.genAI.getGenerativeModel({ model: this.geminiModelName });
        console.log(`✅ Gemini AI initialized for story generation (model: ${this.geminiModelName})`);
      } else {
        console.log('ℹ️ Gemini AI not configured, using fallback story generation');
      }
    } catch (error) {
      console.warn('⚠️ Gemini AI module unavailable, using fallback story generation:', error.message);
    }
  }

  buildTranscriptMap(videos, transcripts) {
    const map = {};
    for (const video of videos || []) {
      if (video && video.transcript) {
        map[video.id] = video.transcript;
      }
    }
    if (Array.isArray(transcripts)) {
      for (const t of transcripts) {
        if (t && t.videoId) map[t.videoId] = t;
      }
    } else if (transcripts && typeof transcripts === 'object') {
      for (const [videoId, t] of Object.entries(transcripts)) {
        if (t) map[videoId] = t;
      }
    }
    return map;
  }

  parseTargetDuration(targetDuration) {
    if (!targetDuration || targetDuration === 'auto') return { mode: 'auto', seconds: null };
    if (targetDuration === 'full') return { mode: 'full', seconds: null };
    const num = Number(targetDuration);
    if (Number.isFinite(num) && num > 0) return { mode: 'fixed', seconds: num };
    return { mode: 'auto', seconds: null };
  }

  // Detect explicit per-clip duration hints like "first 5 seconds of both videos"
  extractIntroDurationHint(prompt) {
    const text = String(prompt || '');
    const match = text.match(/\b(?:first|intro(?:duction)?(?:\s+of)?)\s+(\d+(?:\.\d+)?)\s*(?:s|sec|secs|second|seconds)\b/i);
    if (match) {
      const sec = Number(match[1]);
      if (Number.isFinite(sec) && sec > 0) return sec;
    }
    return null;
  }

  async generateTextStory(prompt, videos, transcripts, options = {}) {
    try {
      if (this.model) {
        return await this.generateWithGemini(prompt, videos, transcripts, options);
      }
      return await this.generateFallbackTextStory(prompt, videos, transcripts);
    } catch (error) {
      console.error('❌ Gemini text story generation failed, using fallback:', error.message);
      return await this.generateFallbackTextStory(prompt, videos, transcripts);
    }
  }

  async generateVideoStory(prompt, videos, selectedVideoIds = [], options = {}, hooks = {}) {
    const safeSelectedIds = Array.isArray(selectedVideoIds) && selectedVideoIds.length > 0
      ? selectedVideoIds
      : (videos || []).map((v) => v.id);

    const onStatus = typeof hooks.onStatus === 'function' ? hooks.onStatus : () => {};
    await onStatus('planning');

    let planResult;
    try {
      if (this.model) {
        planResult = await this.planVideoStoryWithGemini(prompt, videos, safeSelectedIds, options);
      } else {
        planResult = this.buildFallbackVideoPlan(prompt, videos, safeSelectedIds, options);
      }
    } catch (error) {
      console.warn('⚠️ Gemini planning failed, falling back to deterministic multi-video plan:', error.message);
      planResult = this.buildFallbackVideoPlan(prompt, videos, safeSelectedIds, options);
    }

    // Always render the validated plan (returns honest success/failure without faking completion)
    return await this.renderExistingPlan(planResult.storyPlan, videos, {
      ...options,
      selectedVideoIds: safeSelectedIds,
      title: planResult.title,
      description: planResult.description,
      method: planResult.method,
      onStatus,
    });
  }

  /**
   * Render an already-saved story plan directly with FFmpeg + Cloudinary (NO Gemini call!)
   */
  async renderExistingPlan(storyPlan, videos, options = {}) {
    const onStatus = typeof options.onStatus === 'function' ? options.onStatus : () => {};
    const segments = Array.isArray(storyPlan?.segments)
      ? storyPlan.segments
      : Array.isArray(storyPlan?.clips)
      ? storyPlan.clips
      : [];

    if (segments.length === 0) {
      return {
        success: false,
        storyType: 'video',
        status: 'failed',
        title: options.title || storyPlan?.title || 'Video Story',
        description: options.description || storyPlan?.description || '',
        storyPlan,
        estimatedDuration: storyPlan?.totalDuration || 0,
        generatedAt: new Date().toISOString(),
        isVideoGenerated: false,
        renderError: 'Story plan has no valid clips to render.',
      };
    }

    const storyId = options.storyId || `story_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    let renderedPath = null;

    try {
      await onStatus('rendering');
      const videoResult = await videoProcessingService.generateVideoStory(
        storyPlan,
        videos,
        {
          storyId,
          aspectRatio: options.aspectRatio || storyPlan?.aspectRatio || '16:9',
        }
      );
      renderedPath = videoResult.videoPath;

      await onStatus('uploading');
      const cloudinaryResult = await videoProcessingService.uploadToCloudinary(
        videoResult.videoPath,
        storyId
      );

      videoProcessingService.cleanup([videoResult.videoPath]);
      renderedPath = null;

      return {
        success: true,
        storyType: 'video',
        status: 'completed',
        title: options.title || storyPlan?.title || 'Video Story',
        description: options.description || storyPlan?.description || '',
        videoUrl: cloudinaryResult.url,
        generatedVideoUrl: cloudinaryResult.url,
        cloudinaryPublicId: cloudinaryResult.publicId,
        storyPlan: {
          ...storyPlan,
          totalDuration: cloudinaryResult.duration || videoResult.duration || storyPlan.totalDuration,
          transitionMode: videoResult.transitionMode,
        },
        estimatedDuration: cloudinaryResult.duration || videoResult.duration || storyPlan.totalDuration,
        generatedAt: new Date().toISOString(),
        isVideoGenerated: true,
        renderError: null,
        method: options.method || storyPlan?.method || 'ai',
      };
    } catch (renderError) {
      if (renderedPath) {
        videoProcessingService.cleanup([renderedPath]);
      }
      console.error('❌ Video story render/upload failed:', renderError.message);

      return {
        success: false,
        storyType: 'video',
        status: 'failed',
        title: options.title || storyPlan?.title || 'Video Story',
        description: options.description || storyPlan?.description || '',
        storyPlan,
        estimatedDuration: storyPlan?.totalDuration || 0,
        generatedAt: new Date().toISOString(),
        isVideoGenerated: false,
        renderError: renderError.message || 'Video rendering failed',
        method: options.method || storyPlan?.method || 'ai',
      };
    }
  }

  analyzeVideoContent(videos, transcripts) {
    const transcriptMap = this.buildTranscriptMap(videos, transcripts);
    const sections = [];

    for (const video of videos || []) {
      const duration = typeof video.duration === 'number' && video.duration > 0 ? video.duration : null;
      const lines = [
        `Video ID: ${video.id}`,
        `Title: ${video.title}`,
        `Duration: ${duration ? `${duration.toFixed(1)}s` : 'unknown'}`,
        `Description: ${video.description || 'None'}`,
        `Tags: ${
          video.tags && video.tags.length > 0
            ? video.tags
                .map((t) =>
                  typeof t.timestamp === 'number'
                    ? `${t.label} @ ${this.formatTime(t.timestamp)}`
                    : t.label
                )
                .join(', ')
            : 'None'
        }`,
      ];

      const tx = transcriptMap[video.id];
      if (tx && tx.transcriptions && typeof tx.transcriptions === 'object') {
        const languages = Object.keys(tx.transcriptions);
        const primaryLang = languages.includes('en-US') ? 'en-US' : languages[0];
        const entry = primaryLang ? tx.transcriptions[primaryLang] : null;

        if (entry) {
          if (entry.transcript) {
            lines.push(`Full Transcript (${primaryLang}): ${entry.transcript}`);
          }
          const timedItems = Array.isArray(entry.utterances)
            ? entry.utterances
            : Array.isArray(entry.segments)
            ? entry.segments
            : [];

          if (timedItems.length > 0) {
            lines.push('Timed Transcript:');
            for (const item of timedItems) {
              const text = item.text || item.transcript || '';
              if (!text) continue;
              const start = typeof item.start === 'number' ? item.start : 0;
              const end = typeof item.end === 'number' ? item.end : start;
              lines.push(`  [${this.formatTime(start)} - ${this.formatTime(end)}] ${text}`);
            }
          }
        }
      }

      sections.push(lines.join('\n'));
    }

    return sections.length > 0 ? sections.join('\n\n---\n\n') : 'No video content available.';
  }

  formatTime(seconds) {
    const safe = Math.max(0, Number(seconds) || 0);
    const hours = Math.floor(safe / 3600);
    const minutes = Math.floor((safe % 3600) / 60);
    const secs = Math.floor(safe % 60);
    return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${secs
      .toString()
      .padStart(2, '0')}`;
  }

  async generateWithGemini(prompt, videos, transcripts, options = {}) {
    const videoAnalysis = this.analyzeVideoContent(videos, transcripts);
    const style = options.style || this.detectVideoStyle(prompt);

    const fullPrompt = `
Create an engaging text story based on the user's prompt and the COMPLETE timeline of the selected videos.

User Prompt: "${prompt}"
Preferred Style: ${style}

Selected Video Context:
${videoAnalysis}

Instructions:
1. Ground the story in real dialogue, scenes, timestamps, and tags from ALL selected videos (including late moments beyond 30 seconds).
2. Write 300-600 words in a vivid, coherent narrative style.
3. Preserve chronological or thematic clarity.
`;

    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('Gemini API timeout after 30 seconds')), 30000)
    );

    const result = await Promise.race([this.model.generateContent(fullPrompt), timeoutPromise]);
    const response = await result.response;
    const content = response.text();

    return {
      success: true,
      storyType: 'text',
      status: 'completed',
      title: this.extractTitleFromPrompt(prompt),
      content,
      wordCount: content.trim().split(/\s+/).filter(Boolean).length,
      style,
      generatedAt: new Date().toISOString(),
      model: this.geminiModelName,
    };
  }

  async planVideoStoryWithGemini(prompt, videos, selectedVideoIds, options = {}) {
    const videoAnalysis = this.analyzeVideoContent(videos, null);
    const durationConfig = this.parseTargetDuration(options.targetDuration);
    const aspectRatio = ['16:9', '9:16', '1:1'].includes(options.aspectRatio)
      ? options.aspectRatio
      : '16:9';
    const style = options.style || this.detectVideoStyle(prompt);
    const introHint = this.extractIntroDurationHint(prompt);

    const durationRule =
      durationConfig.mode === 'full'
        ? 'Preserve the FULL length of every selected video in order.'
        : durationConfig.mode === 'fixed'
        ? `Target total duration approximately ${durationConfig.seconds} seconds.`
        : introHint
        ? `Use approximately the first ${introHint} seconds from each selected video.`
        : 'Choose the best natural duration based on the narrative.';

    const fullPrompt = `
You are a video editor. Return ONLY valid JSON (no markdown fences) describing an ordered video story plan using the COMPLETE timeline of ALL selected videos.

User Prompt: "${prompt}"
Style: ${style}
Aspect Ratio: ${aspectRatio}
Duration Requirement: ${durationRule}
CRITICAL: You MUST include at least one clip from EVERY single one of these required Video IDs: ${selectedVideoIds.join(', ')}.

Available Videos:
${videoAnalysis}

JSON schema:
{
  "title": "Short engaging title",
  "description": "One-sentence summary of the edit",
  "style": "${style}",
  "segments": [
    {
      "videoId": "EXACT_VIDEO_ID_FROM_LIST",
      "startTime": 0,
      "endTime": 5,
      "title": "Short segment label",
      "description": "Why this exact moment fits the prompt",
      "transition": "fade"
    }
  ]
}

Rules:
- EVERY required videoId MUST appear in segments at least once.
- Use ONLY exact videoId values listed above.
- startTime and endTime must be finite numbers in seconds with 0 <= startTime < endTime <= video.duration.
- You may include multiple distinct clips from the same videoId if relevant.
- Order segments intentionally for strong storytelling.
`;

    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('Gemini API timeout after 30 seconds')), 30000)
    );

    const result = await Promise.race([this.model.generateContent(fullPrompt), timeoutPromise]);
    const response = await result.response;
    const rawText = response.text();

    const parsed = this.parseVideoStoryPlan(rawText, videos, {
      ...options,
      prompt,
      requiredVideoIds: selectedVideoIds,
    });

    const storyPlan = {
      title: parsed.title || this.extractTitleFromPrompt(prompt),
      description: parsed.description || prompt,
      style: parsed.style || style,
      aspectRatio,
      captions: Boolean(options.captions),
      trimSilence: Boolean(options.trimSilence),
      targetDuration: options.targetDuration || 'auto',
      segments: parsed.segments,
      clips: parsed.segments,
      totalDuration: Number(
        parsed.segments.reduce((sum, seg) => sum + seg.duration, 0).toFixed(2)
      ),
      repairedMissingVideos: parsed.repairedMissingVideos || [],
      model: this.geminiModelName,
      method: 'ai',
    };

    return {
      title: storyPlan.title,
      description: storyPlan.description,
      storyPlan,
      method: 'ai',
    };
  }

  /**
   * Parse, validate, AND repair model-returned story plan so every required selected video is included
   */
  parseVideoStoryPlan(rawPlan, videos, options = {}) {
    const videoById = new Map((videos || []).map((v) => [v.id, v]));
    const requiredVideoIds = Array.isArray(options.requiredVideoIds) && options.requiredVideoIds.length > 0
      ? options.requiredVideoIds.filter((id) => videoById.has(id))
      : (videos || []).map((v) => v.id);

    const introHint = this.extractIntroDurationHint(options.prompt);
    let parsedJson = null;

    if (rawPlan && typeof rawPlan === 'object') {
      parsedJson = rawPlan;
    } else if (typeof rawPlan === 'string') {
      const cleaned = rawPlan.replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
      const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        try {
          parsedJson = JSON.parse(jsonMatch[0]);
        } catch {
          parsedJson = null;
        }
      }
    }

    const rawSegments = Array.isArray(parsedJson?.segments)
      ? parsedJson.segments
      : Array.isArray(parsedJson?.clips)
      ? parsedJson.clips
      : [];

    const validatedSegments = [];
    const seenKeys = new Set();

    for (const seg of rawSegments) {
      if (!seg || typeof seg.videoId !== 'string') continue;
      const video = videoById.get(seg.videoId);
      if (!video) continue;

      const maxDur =
        typeof video.duration === 'number' && Number.isFinite(video.duration) && video.duration > 0
          ? video.duration
          : null;

      let startTime = Number(seg.startTime);
      let endTime = Number(seg.endTime);

      if (!Number.isFinite(startTime) || startTime < 0) startTime = 0;
      if (!Number.isFinite(endTime) || endTime <= startTime) {
        if (introHint && maxDur) {
          endTime = Math.min(startTime + introHint, maxDur);
        } else if (maxDur && maxDur > startTime) {
          endTime = maxDur;
        } else {
          continue;
        }
      }

      if (maxDur !== null) {
        startTime = Math.min(startTime, Math.max(0, maxDur - 0.1));
        endTime = Math.min(endTime, maxDur);
      }
      if (endTime <= startTime) continue;

      const dedupeKey = `${seg.videoId}:${startTime.toFixed(2)}:${endTime.toFixed(2)}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      validatedSegments.push({
        id: `segment_${validatedSegments.length + 1}`,
        videoId: video.id,
        title: seg.title || `Segment ${validatedSegments.length + 1}: ${video.title}`,
        startTime: Number(startTime.toFixed(2)),
        endTime: Number(endTime.toFixed(2)),
        duration: Number((endTime - startTime).toFixed(2)),
        description: seg.description || seg.reason || `Selected clip from ${video.title}`,
        reason: seg.reason || seg.description || '',
        transition: seg.transition || 'fade',
      });
    }

    // Repair: enforce inclusion of every explicitly selected video!
    const includedIds = new Set(validatedSegments.map((s) => s.videoId));
    const repairedMissingVideos = [];

    for (const reqId of requiredVideoIds) {
      if (includedIds.has(reqId)) continue;
      const video = videoById.get(reqId);
      if (!video) continue;

      const maxDur =
        typeof video.duration === 'number' && Number.isFinite(video.duration) && video.duration > 0
          ? video.duration
          : 0;
      const fallbackEnd =
        introHint && maxDur > 0
          ? Math.min(introHint, maxDur)
          : introHint
          ? introHint
          : maxDur > 0
          ? maxDur
          : 0;

      if (fallbackEnd <= 0) continue;

      validatedSegments.push({
        id: `segment_${validatedSegments.length + 1}`,
        videoId: video.id,
        title: `Segment ${validatedSegments.length + 1}: ${video.title}`,
        startTime: 0,
        endTime: Number(fallbackEnd.toFixed(2)),
        duration: Number(fallbackEnd.toFixed(2)),
        description: introHint
          ? `First ${fallbackEnd.toFixed(1)}s from ${video.title}`
          : `Included clip from ${video.title}`,
        reason: 'Automatically added to ensure every selected video is included',
        transition: 'fade',
      });
      includedIds.add(reqId);
      repairedMissingVideos.push(video.id);
    }

    if (validatedSegments.length === 0) {
      const fallback = this.buildFallbackSegments(
        requiredVideoIds.map((id) => videoById.get(id)).filter(Boolean),
        options.prompt
      );
      return {
        title: parsedJson?.title,
        description: parsedJson?.description,
        style: parsedJson?.style,
        segments: fallback,
        repairedMissingVideos: requiredVideoIds,
      };
    }

    // Clean sequential IDs and last transition
    validatedSegments.forEach((seg, idx) => {
      seg.id = `segment_${idx + 1}`;
      seg.transition = idx < validatedSegments.length - 1 ? seg.transition || 'fade' : 'none';
    });

    return {
      title: parsedJson?.title,
      description: parsedJson?.description,
      style: parsedJson?.style,
      segments: validatedSegments,
      repairedMissingVideos,
    };
  }

  buildFallbackSegments(videos, prompt = '') {
    const introHint = this.extractIntroDurationHint(prompt);

    return (videos || []).map((video, index) => {
      const maxDur =
        typeof video.duration === 'number' && Number.isFinite(video.duration) && video.duration > 0
          ? video.duration
          : 0;

      const endTime =
        introHint && maxDur > 0
          ? Math.min(introHint, maxDur)
          : introHint
          ? introHint
          : maxDur;

      const duration = Number(Math.max(0, endTime).toFixed(2));

      return {
        id: `segment_${index + 1}`,
        videoId: video.id,
        title: `Segment ${index + 1}: ${video.title}`,
        startTime: 0,
        endTime: duration,
        duration,
        description: introHint
          ? `First ${duration}s from ${video.title}`
          : `Full clip from ${video.title}`,
        transition: index < videos.length - 1 ? 'fade' : 'none',
      };
    });
  }

  buildFallbackVideoPlan(prompt, videos, selectedVideoIds, options = {}) {
    const selected = (videos || []).filter(
      (v) => !selectedVideoIds || selectedVideoIds.length === 0 || selectedVideoIds.includes(v.id)
    );
    const segments = this.buildFallbackSegments(selected, prompt);
    const totalDuration = Number(
      segments.reduce((total, seg) => total + seg.duration, 0).toFixed(2)
    );

    const storyPlan = {
      title: this.extractTitleFromPrompt(prompt),
      description: `Compilation: ${prompt}`,
      segments,
      clips: segments,
      totalDuration,
      aspectRatio: options.aspectRatio || '16:9',
      captions: Boolean(options.captions),
      trimSilence: Boolean(options.trimSilence),
      targetDuration: options.targetDuration || 'auto',
      style: options.style || this.detectVideoStyle(prompt),
      method: 'fallback',
    };

    return {
      title: storyPlan.title,
      description: storyPlan.description,
      storyPlan,
      method: 'fallback',
    };
  }

  async generateFallbackTextStory(prompt, videos, transcripts) {
    const analysis = this.analyzeVideoContent(videos, transcripts);
    const title = this.extractTitleFromPrompt(prompt);

    const content = `# ${title}

This is a story about ${String(prompt || 'your footage').toLowerCase()}.

Drawn from your selected footage:

${analysis}

And so, this story comes together from the full arc of your selected videos.`.trim();

    return {
      success: true,
      storyType: 'text',
      status: 'completed',
      title,
      content,
      wordCount: content.trim().split(/\s+/).filter(Boolean).length,
      generatedAt: new Date().toISOString(),
      method: 'fallback',
    };
  }

  extractTitleFromPrompt(prompt) {
    const words = String(prompt || '').trim().split(/\s+/).slice(0, 6);
    return words.join(' ').replace(/[^\w\s]/gi, '').trim() || 'My Story';
  }

  detectVideoStyle(prompt) {
    const styles = {
      travel: /travel|trip|vacation|journey|explore/i,
      motivational: /inspire|motivat|growth|success|achieve/i,
      lifestyle: /life|daily|routine|vlog/i,
      adventure: /adventure|trek|climb|outdoor/i,
    };
    for (const [style, regex] of Object.entries(styles)) {
      if (regex.test(String(prompt || ''))) return style;
    }
    return 'general';
  }
}

module.exports = new StoryGenerationService();
