const axios = require('axios');
const prisma = require('./prisma');

class SimpleVisionService {
  constructor() {
    // earlier: checked unused CLARIFAI_API_KEY -> now: Gemini only
    this.geminiApiKey = process.env.GEMINI_API_KEY;
    this.geminiModel = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
    this.geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${this.geminiModel}:generateContent`;

    if (!this.geminiApiKey) {
      console.log('GEMINI_API_KEY not found. Vision analysis features will be limited.');
    }
  }

  async generateSmartTags(videoUrl, videoTitle = '') {
    const cleanTitle = (videoTitle || '').trim();
    let tags = [];

    if (this.geminiApiKey) {
      try {
        const response = await axios.post(
          `${this.geminiUrl}?key=${this.geminiApiKey}`,
          {
            contents: [{
              parts: [{
                text: `Generate relevant visual/content tags for this video context. Title: ${cleanTitle || 'Untitled video'}.
Return ONLY a JSON array of objects with: label, confidence (0-1), type (object/scene/activity/emotion/text).`,
              }],
            }],
            generationConfig: {
              temperature: 0.3,
              topK: 32,
              topP: 1,
              maxOutputTokens: 1024,
            },
          },
          { headers: { 'Content-Type': 'application/json' }, timeout: 20000 }
        );

        const responseText = response.data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
        const jsonMatch = responseText.match(/\[[\s\S]*\]/);
        if (jsonMatch) {
          const parsedTags = JSON.parse(jsonMatch[0]);
          tags = parsedTags
            .filter((t) => t && typeof t.label === 'string' && t.label.trim())
            .map((tag, index) => ({
              label: tag.label.trim().toLowerCase(),
              confidence: typeof tag.confidence === 'number' ? Math.max(0, Math.min(1, tag.confidence)) : 0.7,
              timestamp: typeof tag.timestamp === 'number' ? tag.timestamp : index * 5,
              type: tag.type || 'general',
            }));
        }
      } catch (error) {
        console.warn('Gemini tag generation failed:', error.message);
      }
    }

    return tags;
  }

  deduplicateTags(tags) {
    const uniqueTags = [];
    const seen = new Set();

    for (const tag of tags) {
      const key = `${tag.label.toLowerCase()}-${tag.type}`;
      if (!seen.has(key) && tag.confidence > 0.3) {
        seen.add(key);
        uniqueTags.push(tag);
      }
    }

    return uniqueTags.sort((a, b) => b.confidence - a.confidence);
  }

  async processVideoVision(videoId, videoUrl) {
    try {
      const video = await prisma.video.update({
        where: { id: videoId },
        data: { visionStatus: 'processing' },
      });

      const allTags = await this.generateSmartTags(videoUrl, video.title);
      const uniqueTags = this.deduplicateTags(allTags);

      if (uniqueTags.length > 0) {
        await prisma.tag.deleteMany({ where: { videoId } });
        await prisma.tag.createMany({
          data: uniqueTags.map((tag) => ({
            videoId,
            label: tag.label,
            confidence: tag.confidence,
            timestamp: tag.timestamp,
            type: tag.type,
          })),
        });
      }

      await prisma.video.update({
        where: { id: videoId },
        data: { visionStatus: uniqueTags.length > 0 ? 'completed' : 'failed' },
      });

      return uniqueTags;
    } catch (error) {
      console.error(`Vision analysis error for video ${videoId}:`, error.message);
      await prisma.video.update({
        where: { id: videoId },
        data: { visionStatus: 'failed' },
      }).catch(() => {});
      throw error;
    }
  }
}

module.exports = new SimpleVisionService();
