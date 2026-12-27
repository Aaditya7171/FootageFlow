const { createClient } = require('@deepgram/sdk');
const axios = require('axios');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { ensureTempDir, removeFileQuietly } = require('./mediaUtils');

class DeepgramTranscriptionService {
  constructor() {
    this.deepgram = createClient(process.env.DEEPGRAM_API_KEY);
    this.supportedLanguages = {
      'en-US': { name: 'English (US)', code: 'en-US' },
      'fr': { name: 'French', code: 'fr' },
      'de': { name: 'German', code: 'de' },
      'ja': { name: 'Japanese', code: 'ja' },
      'es': { name: 'Spanish', code: 'es' },
      'ru': { name: 'Russian', code: 'ru' },
      'ko': { name: 'Korean', code: 'ko' },
      'hi': { name: 'Hindi', code: 'hi' }
    };
  }

  async downloadMediaFile(cloudinaryUrl) {
    try {
      const response = await axios({
        method: 'GET',
        url: cloudinaryUrl,
        responseType: 'stream',
        timeout: 300000
      });

      // earlier: temp_${Date.now()}.mp4 without stream error handler -> now: UUID filename + shared temp dir + error handler
      const tempDir = ensureTempDir();
      const tempFilePath = path.join(tempDir, `deepgram_${Date.now()}_${crypto.randomUUID().slice(0, 8)}.mp4`);
      const writer = fs.createWriteStream(tempFilePath);

      return await new Promise((resolve, reject) => {
        response.data.on('error', reject);
        writer.on('error', reject);
        writer.on('finish', () => resolve(tempFilePath));
        response.data.pipe(writer);
      });
    } catch (error) {
      throw new Error(`Failed to download media file: ${error.message}`);
    }
  }

  async transcribeFile(filePath, languageCode = 'en-US') {
    const fileBuffer = await fs.promises.readFile(filePath);
    const { result, error } = await this.deepgram.listen.prerecorded.transcribeFile(
      fileBuffer,
      {
        model: 'nova-2',
        language: languageCode,
        smart_format: true,
        punctuate: true,
        diarize: true,
        timestamps: true,
        paragraphs: true,
        utterances: true,
        detect_language: false
      }
    );

    if (error) {
      throw new Error(`Deepgram transcription error: ${error.message}`);
    }

    return this.formatTranscriptionResult(result, languageCode);
  }

  // earlier: missing method called by routes/transcription.js -> now: downloads once and transcribes each language
  async transcribeMultiLanguage(cloudinaryUrl, languages = ['en-US']) {
    let tempFilePath = null;
    try {
      tempFilePath = await this.downloadMediaFile(cloudinaryUrl);
      const transcriptions = {};

      for (const languageCode of languages) {
        transcriptions[languageCode] = await this.transcribeFile(tempFilePath, languageCode);
      }

      return {
        success: true,
        transcriptions,
        metadata: {
          originalUrl: cloudinaryUrl,
          processedAt: new Date().toISOString(),
          languagesProcessed: Object.keys(transcriptions),
          totalLanguages: Object.keys(transcriptions).length
        }
      };
    } finally {
      removeFileQuietly(tempFilePath);
    }
  }

  formatTranscriptionResult(result, languageCode) {
    const channel = result.results?.channels?.[0];
    if (!channel || !channel.alternatives?.[0]) {
      return {
        language: languageCode,
        languageName: this.supportedLanguages[languageCode]?.name || languageCode,
        transcript: '',
        confidence: 0,
        words: [],
        paragraphs: [],
        utterances: []
      };
    }

    const alternative = channel.alternatives[0];
    const words = alternative.words?.map((word) => ({
      word: word.word,
      start: word.start,
      end: word.end,
      confidence: word.confidence,
      speaker: word.speaker || 0
    })) || [];

    const paragraphs = alternative.paragraphs?.paragraphs?.map((paragraph) => ({
      text: paragraph.text,
      start: paragraph.start,
      end: paragraph.end,
      confidence: paragraph.confidence,
      speaker: paragraph.speaker || 0
    })) || [];

    const utterances = result.results?.utterances?.map((utterance) => ({
      text: utterance.transcript,
      start: utterance.start,
      end: utterance.end,
      confidence: utterance.confidence,
      speaker: utterance.speaker,
      words: utterance.words?.map((word) => ({
        word: word.word,
        start: word.start,
        end: word.end,
        confidence: word.confidence
      })) || []
    })) || [];

    return {
      language: languageCode,
      languageName: this.supportedLanguages[languageCode]?.name || languageCode,
      transcript: alternative.transcript || '',
      confidence: alternative.confidence || 0,
      words,
      paragraphs,
      utterances,
      metadata: {
        duration: result.metadata?.duration || 0,
        channels: result.metadata?.channels || 1,
        created: result.metadata?.created || new Date().toISOString(),
        model_info: result.metadata?.model_info || {}
      }
    };
  }

  async transcribeWithAutoDetection(cloudinaryUrl) {
    let tempFilePath = null;
    try {
      tempFilePath = await this.downloadMediaFile(cloudinaryUrl);
      const result = await this.transcribeFileWithAutoDetection(tempFilePath);
      const detectedLanguage = result.detectedLanguage || 'en-US';

      const transcriptions = {
        [detectedLanguage]: {
          language: detectedLanguage,
          languageName: this.supportedLanguages[detectedLanguage]?.name || detectedLanguage,
          transcript: result.transcript || '',
          confidence: result.confidence || 0,
          words: result.words || [],
          paragraphs: result.paragraphs || [],
          utterances: result.utterances || [],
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
          detectedLanguage
        }
      };
    } finally {
      removeFileQuietly(tempFilePath);
    }
  }

  async transcribeFileWithAutoDetection(filePath) {
    const fileBuffer = await fs.promises.readFile(filePath);
    const attemptOptions = [
      {
        model: 'nova-2',
        language: 'en-IN',
        punctuate: true,
        utterances: true,
        smart_format: true,
        diarize: true,
        multichannel: false,
        alternatives: 1,
        tier: 'enhanced'
      },
      {
        model: 'general',
        language: 'en',
        punctuate: true,
        utterances: true
      },
      {
        punctuate: true
      }
    ];

    let result;
    let error;
    for (const options of attemptOptions) {
      ({ result, error } = await this.deepgram.listen.prerecorded.transcribeFile(fileBuffer, options));
      if (!error) break;
    }

    if (error) {
      throw new Error(`Deepgram API error: ${JSON.stringify(error)}`);
    }

    const channel = result?.results?.channels?.[0];
    const alternative = channel?.alternatives?.[0];
    if (!alternative) {
      throw new Error('No transcription results received from Deepgram');
    }

    const detectedLanguage =
      result.results.language ||
      result.results.metadata?.language ||
      channel.detected_language ||
      'en-IN';

    const words = alternative.words?.map((word) => ({
      word: word.word,
      start: word.start || 0,
      end: word.end || 0,
      confidence: word.confidence || 0,
      speaker: word.speaker || 0
    })) || [];

    const utterances = alternative.utterances?.map((utterance) => ({
      text: utterance.transcript || utterance.text,
      start: utterance.start || 0,
      end: utterance.end || 0,
      confidence: utterance.confidence || 0,
      speaker: utterance.speaker || 0,
      words: utterance.words || []
    })) || [];

    if (utterances.length === 0 && alternative.transcript) {
      utterances.push({
        text: alternative.transcript,
        start: 0,
        end: result.results.summary?.duration || 0,
        confidence: alternative.confidence || 0,
        speaker: 0,
        words
      });
    }

    return {
      language: detectedLanguage,
      languageName: this.supportedLanguages[detectedLanguage]?.name || detectedLanguage,
      transcript: alternative.transcript || '',
      confidence: alternative.confidence || 0,
      detectedLanguage,
      words,
      paragraphs: alternative.paragraphs?.transcript || alternative.transcript || '',
      utterances,
      metadata: {
        duration: result.results.summary?.duration || 0,
        language_confidence: result.results.language_confidence || 0
      }
    };
  }

  getSupportedLanguages() {
    return this.supportedLanguages;
  }

  isLanguageSupported(languageCode) {
    return Boolean(this.supportedLanguages[languageCode]);
  }
}

module.exports = new DeepgramTranscriptionService();
