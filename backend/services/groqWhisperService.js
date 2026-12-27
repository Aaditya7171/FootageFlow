const axios = require('axios');
const crypto = require('crypto');
const FormData = require('form-data');
const fs = require('fs');
const path = require('path');
const { ensureTempDir, removeFileQuietly } = require('./mediaUtils');

class GroqWhisperService {
  constructor() {
    this.apiKey = process.env.GROQ_API_KEY;
    this.baseUrl = 'https://api.groq.com/openai/v1/audio/transcriptions';

    if (!this.apiKey) {
      console.log('Groq API key not found. Whisper transcription will be disabled.');
    } else {
      console.log('Groq Whisper service initialized');
    }
  }

  async downloadMediaFile(cloudinaryUrl) {
    const response = await axios({
      method: 'GET',
      url: cloudinaryUrl,
      responseType: 'stream',
      timeout: 300000
    });

    // earlier: temp_${Date.now()}.mp4 without timeout or stream error handler -> now: UUID filename + shared temp dir + timeout + error handler
    const tempDir = ensureTempDir();
    const tempFilePath = path.join(tempDir, `whisper_${Date.now()}_${crypto.randomUUID().slice(0, 8)}.mp4`);
    const writer = fs.createWriteStream(tempFilePath);

    return new Promise((resolve, reject) => {
      response.data.on('error', reject);
      writer.on('error', reject);
      writer.on('finish', () => resolve(tempFilePath));
      response.data.pipe(writer);
    });
  }

  async transcribeFile(filePath) {
    if (!this.apiKey) {
      throw new Error('Groq API key not configured');
    }

    const formData = new FormData();
    formData.append('file', fs.createReadStream(filePath));
    formData.append('model', 'whisper-large-v3-turbo');
    formData.append('response_format', 'verbose_json');
    formData.append('timestamp_granularities[]', 'segment');

    const response = await axios.post(this.baseUrl, formData, {
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        ...formData.getHeaders()
      },
      timeout: 300000
    });

    const result = response.data;
    return {
      success: true,
      text: result.text || '',
      segments: result.segments || [],
      language: result.language || 'en',
      duration: result.duration || 0
    };
  }

  async transcribeVideoWithWhisper(cloudinaryUrl) {
    let tempFilePath = null;

    try {
      tempFilePath = await this.downloadMediaFile(cloudinaryUrl);
      const result = await this.transcribeFile(tempFilePath);

      const utterances = result.segments.map((segment) => ({
        text: segment.text.trim(),
        start: segment.start,
        end: segment.end,
        confidence: 1.0,
        speaker: 0
      }));

      const words = [];
      result.segments.forEach((segment) => {
        const segmentWords = segment.text.trim().split(/\s+/).filter(Boolean);
        if (segmentWords.length === 0) return;
        const segmentDuration = segment.end - segment.start;
        const wordDuration = segmentDuration / segmentWords.length;

        segmentWords.forEach((word, index) => {
          words.push({
            word,
            start: segment.start + index * wordDuration,
            end: segment.start + (index + 1) * wordDuration,
            confidence: 1.0,
            speaker: 0
          });
        });
      });

      const detectedLanguage = result.language || 'en';
      const transcriptions = {
        [detectedLanguage]: {
          language: detectedLanguage,
          languageName: this.getLanguageName(detectedLanguage),
          transcript: result.text,
          confidence: 1.0,
          words,
          paragraphs: result.text,
          utterances,
          segments: result.segments,
          detectedLanguage: true
        }
      };

      return {
        success: true,
        transcriptions,
        metadata: {
          originalUrl: cloudinaryUrl,
          processedAt: new Date().toISOString(),
          languagesProcessed: Object.keys(transcriptions),
          totalLanguages: Object.keys(transcriptions).length,
          detectedLanguage,
          duration: result.duration
        }
      };
    } finally {
      removeFileQuietly(tempFilePath);
    }
  }

  getLanguageName(languageCode) {
    const languageNames = {
      en: 'English',
      hi: 'Hindi',
      es: 'Spanish',
      fr: 'French',
      de: 'German',
      it: 'Italian',
      pt: 'Portuguese',
      ru: 'Russian',
      ja: 'Japanese',
      ko: 'Korean',
      zh: 'Chinese',
      ar: 'Arabic'
    };

    return languageNames[languageCode] || languageCode.toUpperCase();
  }
}

module.exports = new GroqWhisperService();
