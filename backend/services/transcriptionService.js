const ffmpeg = require('fluent-ffmpeg');
const OpenAI = require('openai');
const fs = require('fs');
const path = require('path');
const prisma = require('./prisma');
const {
  ensureTempDir,
  removeFileQuietly,
  findTranscriptMatches,
} = require('./mediaUtils');

// Initialize OpenAI (optional)
let openai = null;
if (process.env.OPENAI_API_KEY) {
  openai = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY,
  });
} else {
  console.log('⚠️ OpenAI API key not found. Using Deepgram for transcription instead.');
}

class TranscriptionService {
  constructor() {
    // Set FFmpeg path if needed (for Windows)
    if (process.platform === 'win32') {
      // You might need to install ffmpeg and set the path
      // ffmpeg.setFfmpegPath('path/to/ffmpeg.exe');
    }
  }

  // Extract audio from video
  async extractAudio(videoPath, outputPath) {
    return new Promise((resolve, reject) => {
      ffmpeg(videoPath)
        .output(outputPath)
        .audioCodec('libmp3lame')
        .audioFrequency(16000) // Whisper works best with 16kHz
        .audioChannels(1) // Mono
        .on('end', () => {
          console.log('✅ Audio extraction completed');
          resolve(outputPath);
        })
        .on('error', (err) => {
          console.error('❌ Audio extraction failed:', err);
          reject(err);
        })
        .run();
    });
  }

  // Transcribe audio using OpenAI Whisper
  async transcribeAudio(audioPath) {
    try {
      if (!openai) {
        throw new Error('OpenAI API key not configured. Transcription is disabled.');
      }

      console.log('🎤 Starting transcription with OpenAI Whisper...');

      const transcription = await openai.audio.transcriptions.create({
        file: fs.createReadStream(audioPath),
        model: 'whisper-1',
        response_format: 'verbose_json',
        timestamp_granularities: ['segment']
      });

      console.log('✅ Transcription completed');
      return {
        fullText: transcription.text,
        segments: transcription.segments || []
      };
    } catch (error) {
      console.error('❌ Transcription failed:', error);
      throw error;
    }
  }

  // Process video transcription (persists to Transcript.transcriptions JSONB)
  async processVideoTranscription(videoId, videoUrl) {
    const tempDir = ensureTempDir('transcription');
    const audioPath = path.join(tempDir, `${videoId}_audio.mp3`);

    try {
      await prisma.video.update({
        where: { id: videoId },
        data: { transcriptionStatus: 'processing' },
      });

      await this.extractAudio(videoUrl, audioPath);
      const transcriptionResult = await this.transcribeAudio(audioPath);

      const payload = {
        'en-US': {
          transcript: transcriptionResult.fullText,
          segments: transcriptionResult.segments || [],
          confidence: 0.9,
        },
      };

      await prisma.transcript.upsert({
        where: { videoId },
        update: {
          transcriptions: payload,
          processedLanguages: ['en-US'],
          processingStatus: 'completed',
        },
        create: {
          videoId,
          transcriptions: payload,
          processedLanguages: ['en-US'],
          processingStatus: 'completed',
        },
      });

      await prisma.video.update({
        where: { id: videoId },
        data: { transcriptionStatus: 'completed' },
      });

      return transcriptionResult;
    } catch (error) {
      console.error(`❌ Transcription failed for video ${videoId}:`, error.message);
      await prisma.video.update({
        where: { id: videoId },
        data: { transcriptionStatus: 'failed' },
      }).catch(() => {});
      throw error;
    } finally {
      removeFileQuietly(audioPath);
    }
  }

  // Get transcript for a video
  async getTranscript(videoId) {
    try {
      const transcript = await prisma.transcript.findUnique({
        where: { videoId }
      });

      return transcript;
    } catch (error) {
      console.error('Error getting transcript:', error);
      throw error;
    }
  }

  // Search transcripts (owner-scoped, uses Transcript.transcriptions JSONB)
  async searchTranscripts(query, userId) {
    try {
      const transcripts = await prisma.transcript.findMany({
        where: userId ? { video: { userId } } : undefined,
        include: {
          video: {
            select: {
              id: true,
              userId: true,
              title: true,
              thumbnailUrl: true,
              duration: true,
            },
          },
        },
      });

      const results = [];
      for (const transcript of transcripts) {
        const matches = findTranscriptMatches(transcript.transcriptions, query);
        if (matches.length > 0) {
          results.push({
            videoId: transcript.videoId,
            video: transcript.video,
            matches,
          });
        }
      }

      return results;
    } catch (error) {
      console.error('Error searching transcripts:', error.message);
      throw error;
    }
  }

  // Auto-transcribe after upload (can be called from upload route)
  async autoTranscribeVideo(videoId, videoUrl) {
    try {
      // Run transcription in background
      setImmediate(() => {
        this.processVideoTranscription(videoId, videoUrl)
          .catch(error => {
            console.error(`Background transcription failed for video ${videoId}:`, error);
          });
      });

      return { success: true, message: 'Transcription started in background' };
    } catch (error) {
      console.error('Error starting auto-transcription:', error);
      throw error;
    }
  }
}

module.exports = new TranscriptionService();
