import React, { useState, useEffect, useMemo, useRef } from 'react';
import { motion } from 'framer-motion';
import {
  Languages,
  Clock,
  User,
  Download,
  Copy,
  CheckCircle,
  AlertCircle,
  Loader2,
  Search,
  X,
} from 'lucide-react';
import axios from 'axios';
import { API_BASE_URL } from '../config/api';

export interface Word {
  word: string;
  start: number;
  end: number;
  confidence?: number;
  speaker?: number;
}

export interface Utterance {
  text?: string;
  transcript?: string;
  start: number;
  end: number;
  confidence?: number;
  speaker?: number | string;
  words?: Word[];
}

export interface TranscriptionData {
  language?: string;
  languageName?: string;
  transcript?: string;
  fullText?: string;
  confidence?: number;
  words?: Word[];
  paragraphs?: any[];
  utterances?: Utterance[];
  segments?: Utterance[];
  metadata?: any;
  error?: string;
}

export interface TranscriptSegment {
  text: string;
  start: number;
  end: number;
  speaker?: number | string;
}

export interface TranscriptParagraph {
  text: string;
  start: number;
  end: number;
  speaker?: number | string;
  segments: TranscriptSegment[];
}

export const LANGUAGE_NAMES: Record<string, string> = {
  'en-US': 'English (US)',
  en: 'English',
  fr: 'French',
  de: 'German',
  ja: 'Japanese',
  es: 'Spanish',
  ru: 'Russian',
  ko: 'Korean',
  hi: 'Hindi',
};

export const formatTranscriptTime = (seconds: number): string => {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  if (hrs > 0) {
    return `${hrs}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  return `${mins}:${secs.toString().padStart(2, '0')}`;
};

export const extractTranscriptSegments = (data?: TranscriptionData): TranscriptSegment[] => {
  if (!data) return [];

  const rawList =
    Array.isArray(data.utterances) && data.utterances.length > 0
      ? data.utterances
      : Array.isArray(data.segments) && data.segments.length > 0
      ? data.segments
      : [];

  return rawList
    .map((item) => ({
      text: (item.text || item.transcript || '').trim(),
      start: typeof item.start === 'number' && Number.isFinite(item.start) ? item.start : 0,
      end:
        typeof item.end === 'number' && Number.isFinite(item.end)
          ? item.end
          : typeof item.start === 'number'
          ? item.start
          : 0,
      speaker: item.speaker,
    }))
    .filter((s) => s.text.length > 0);
};

export const groupSegmentsIntoParagraphs = (
  segments: TranscriptSegment[],
  maxChars = 280,
  maxPauseSeconds = 2.5
): TranscriptParagraph[] => {
  if (segments.length === 0) return [];

  const paragraphs: TranscriptParagraph[] = [];
  let current: TranscriptParagraph | null = null;

  for (const seg of segments) {
    const gap = current ? seg.start - current.end : 0;
    const sameSpeaker = current ? seg.speaker === current.speaker : true;
    const combinedLen = current ? current.text.length + 1 + seg.text.length : seg.text.length;
    const currentIsShort = current ? current.text.length < 90 : false;
    const endsSentence = current ? /[.!?]["']?$/.test(current.text) : false;

    const shouldStartNew =
      !current ||
      !sameSpeaker ||
      gap > maxPauseSeconds ||
      (combinedLen > maxChars && !currentIsShort) ||
      (endsSentence && current.text.length >= maxChars * 0.7);

    if (shouldStartNew) {
      current = {
        text: seg.text,
        start: seg.start,
        end: Math.max(seg.start, seg.end),
        speaker: seg.speaker,
        segments: [seg],
      };
      paragraphs.push(current);
    } else if (current) {
      current.text = `${current.text} ${seg.text}`;
      current.end = Math.max(current.end, seg.end);
      current.segments.push(seg);
    }
  }

  return paragraphs;
};

interface MultilingualTranscriptProps {
  videoId: string;
  initialTranscriptions?: Record<string, TranscriptionData> | null;
  currentTime?: number;
  onSeek?: (seconds: number) => void;
  onTranscriptionComplete?: (transcriptions: Record<string, TranscriptionData>) => void;
}

const escapeRegExp = (str: string) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const renderHighlightedText = (text: string, query: string) => {
  const trimmed = query.trim();
  if (!trimmed) return text;
  const regex = new RegExp(`(${escapeRegExp(trimmed)})`, 'gi');
  const parts = text.split(regex);
  return parts.map((part, idx) =>
    part.toLowerCase() === trimmed.toLowerCase() ? (
      <mark
        key={idx}
        className="bg-amber-300/90 text-gray-950 rounded px-0.5 font-medium"
      >
        {part}
      </mark>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    )
  );
};

const MultilingualTranscript: React.FC<MultilingualTranscriptProps> = ({
  videoId,
  initialTranscriptions,
  currentTime,
  onSeek,
  onTranscriptionComplete,
}) => {
  const hasInitialData =
    initialTranscriptions && Object.keys(initialTranscriptions).length > 0;

  const [transcriptions, setTranscriptions] = useState<Record<string, TranscriptionData>>(
    hasInitialData ? initialTranscriptions : {}
  );
  const [loading, setLoading] = useState(!hasInitialData);
  const [error, setError] = useState<string | null>(null);
  const [selectedLanguage, setSelectedLanguage] = useState<string>(
    hasInitialData ? Object.keys(initialTranscriptions)[0] : 'en-US'
  );
  const [showTimestamps, setShowTimestamps] = useState(true);
  const [showSpeakers, setShowSpeakers] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [copySuccess, setCopySuccess] = useState(false);
  const copyTimeoutRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimeoutRef.current !== null) {
        window.clearTimeout(copyTimeoutRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (initialTranscriptions && Object.keys(initialTranscriptions).length > 0) {
      setTranscriptions(initialTranscriptions);
      const langs = Object.keys(initialTranscriptions);
      setSelectedLanguage((prev) => (langs.includes(prev) ? prev : langs[0]));
      setLoading(false);
      setError(null);
      if (onTranscriptionComplete) {
        onTranscriptionComplete(initialTranscriptions);
      }
      return;
    }

    const controller = new AbortController();

    const loadTranscriptions = async () => {
      try {
        setLoading(true);
        setError(null);

        const token = localStorage.getItem('token');
        const response = await axios.get(
          `${API_BASE_URL}/api/transcription/transcript-multilingual/${videoId}`,
          {
            headers: { Authorization: `Bearer ${token}` },
            signal: controller.signal,
          }
        );

        if (response.data.success) {
          const fetched = response.data.transcriptions || {};
          setTranscriptions(fetched);

          const availableLanguages = Object.keys(fetched);
          if (availableLanguages.length > 0) {
            setSelectedLanguage(availableLanguages[0]);
          }

          if (onTranscriptionComplete) {
            onTranscriptionComplete(fetched);
          }
        } else {
          setError(response.data.error || 'Failed to fetch transcriptions');
        }
      } catch (err: unknown) {
        if (axios.isCancel(err)) return;
        if (axios.isAxiosError(err) && err.response?.status === 404) {
          setError('No transcript is available for this video yet.');
        } else if (axios.isAxiosError(err)) {
          setError(err.response?.data?.error || 'Failed to fetch transcriptions');
        } else {
          setError('Failed to fetch transcriptions');
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    };

    loadTranscriptions();

    return () => {
      controller.abort();
    };
  }, [videoId, initialTranscriptions, onTranscriptionComplete]);

  const availableLanguages = useMemo(() => Object.keys(transcriptions), [transcriptions]);
  const currentTranscription = transcriptions[selectedLanguage];

  const segments = useMemo(
    () => extractTranscriptSegments(currentTranscription),
    [currentTranscription]
  );

  const paragraphs = useMemo(
    () => groupSegmentsIntoParagraphs(segments),
    [segments]
  );

  const hasMultipleSpeakers = useMemo(() => {
    const speakers = new Set(
      segments
        .map((s) => s.speaker)
        .filter((sp) => sp !== undefined && sp !== null && sp !== '')
    );
    return speakers.size > 1;
  }, [segments]);

  const filteredParagraphs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return paragraphs;
    return paragraphs.filter((p) => p.text.toLowerCase().includes(q));
  }, [paragraphs, searchQuery]);

  const matchCount = useMemo(() => {
    const q = searchQuery.trim();
    if (!q) return 0;
    const regex = new RegExp(escapeRegExp(q), 'gi');
    const sourceText =
      paragraphs.length > 0
        ? paragraphs.map((p) => p.text).join('\n')
        : currentTranscription?.transcript || currentTranscription?.fullText || '';
    return (sourceText.match(regex) || []).length;
  }, [paragraphs, currentTranscription, searchQuery]);

  const fullText =
    currentTranscription?.transcript ||
    currentTranscription?.fullText ||
    segments.map((s) => s.text).join(' ');

  const copyToClipboard = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopySuccess(true);
      if (copyTimeoutRef.current !== null) {
        window.clearTimeout(copyTimeoutRef.current);
      }
      copyTimeoutRef.current = window.setTimeout(() => setCopySuccess(false), 2000);
    } catch (err) {
      console.error('Failed to copy text:', err);
    }
  };

  const formatSubtitleTime = (seconds: number, separator: ',' | '.'): string => {
    const safe = Math.max(0, seconds || 0);
    const hrs = Math.floor(safe / 3600);
    const mins = Math.floor((safe % 3600) / 60);
    const secs = Math.floor(safe % 60);
    const ms = Math.floor((safe - Math.floor(safe)) * 1000);
    return `${hrs.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${secs
      .toString()
      .padStart(2, '0')}${separator}${ms.toString().padStart(3, '0')}`;
  };

  const triggerDownload = (content: string, filename: string, mimeType: string) => {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const downloadTranscript = (language: string, format: 'txt' | 'srt' | 'vtt' = 'txt') => {
    const transcription = transcriptions[language];
    if (!transcription) return;

    const exportSegments = extractTranscriptSegments(transcription);

    if (format === 'srt' && exportSegments.length > 0) {
      const srt = exportSegments
        .map(
          (u, idx) =>
            `${idx + 1}\n${formatSubtitleTime(u.start, ',')} --> ${formatSubtitleTime(u.end, ',')}\n${u.text}`
        )
        .join('\n\n');
      triggerDownload(srt, `transcript_${language}_${videoId}.srt`, 'application/x-subrip');
      return;
    }

    if (format === 'vtt' && exportSegments.length > 0) {
      const vtt =
        'WEBVTT\n\n' +
        exportSegments
          .map(
            (u) =>
              `${formatSubtitleTime(u.start, '.')} --> ${formatSubtitleTime(u.end, '.')}\n${u.text}`
          )
          .join('\n\n');
      triggerDownload(vtt, `transcript_${language}_${videoId}.vtt`, 'text/vtt');
      return;
    }

    const targetText =
      transcription.transcript ||
      transcription.fullText ||
      exportSegments.map((s) => s.text).join(' ');

    triggerDownload(targetText, `transcript_${language}_${videoId}.txt`, 'text/plain');
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center p-8 text-white/90">
        <Loader2 className="w-6 h-6 animate-spin text-blue-400" />
        <span className="ml-3">Loading transcript...</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center p-8 text-center">
        <AlertCircle className="w-8 h-8 text-red-400 mb-2" />
        <span className="text-red-200">{error}</span>
      </div>
    );
  }

  if (availableLanguages.length === 0) {
    return (
      <div className="text-center p-8">
        <Languages className="w-10 h-10 text-white/60 mx-auto mb-3" />
        <p className="text-white/80">No transcriptions available yet.</p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div className="flex items-center space-x-3">
          <h3 className="text-xl font-semibold text-white flex items-center">
            <Languages className="w-5 h-5 mr-2.5 text-blue-300" />
            Transcript
          </h3>
          {currentTranscription?.confidence !== undefined && (
            <span className="text-xs px-2.5 py-1 rounded-full bg-white/10 text-white/80 border border-white/15">
              {Math.round(currentTranscription.confidence * 100)}% confidence
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {availableLanguages.length > 1 && (
            <select
              value={selectedLanguage}
              onChange={(e) => setSelectedLanguage(e.target.value)}
              aria-label="Select transcript language"
              className="px-3 py-2 rounded-lg bg-white/10 border border-white/25 text-white text-sm font-medium focus:bg-white/20 focus:border-white/50 outline-none"
            >
              {availableLanguages.map((lang) => (
                <option key={lang} value={lang} className="bg-slate-900 text-white">
                  {LANGUAGE_NAMES[lang] || transcriptions[lang]?.languageName || lang}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={() => copyToClipboard(fullText)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-blue-500/25 border border-blue-400/40 text-blue-100 hover:bg-blue-500/35 transition-colors text-xs font-medium"
            title="Copy transcript"
          >
            {copySuccess ? (
              <>
                <CheckCircle className="w-4 h-4 text-green-300" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy className="w-4 h-4" />
                <span>Copy</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => downloadTranscript(selectedLanguage, 'txt')}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-500/25 border border-emerald-400/40 text-emerald-100 hover:bg-emerald-500/35 transition-colors text-xs font-medium"
            title="Download TXT transcript"
          >
            <Download className="w-4 h-4" />
            <span>TXT</span>
          </button>

          {segments.length > 0 && (
            <>
              <button
                type="button"
                onClick={() => downloadTranscript(selectedLanguage, 'srt')}
                className="px-3 py-2 rounded-lg bg-purple-500/25 border border-purple-400/40 text-purple-100 hover:bg-purple-500/35 transition-colors text-xs font-medium"
                title="Export SRT subtitles"
              >
                SRT
              </button>
              <button
                type="button"
                onClick={() => downloadTranscript(selectedLanguage, 'vtt')}
                className="px-3 py-2 rounded-lg bg-indigo-500/25 border border-indigo-400/40 text-indigo-100 hover:bg-indigo-500/35 transition-colors text-xs font-medium"
                title="Export VTT subtitles"
              >
                VTT
              </button>
            </>
          )}
        </div>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-white/60 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search in transcript..."
            className="w-full pl-9 pr-20 py-2 rounded-lg bg-white/10 border border-white/20 text-white placeholder-white/55 text-sm focus:bg-white/15 focus:border-blue-400/60 outline-none transition-colors"
          />
          {searchQuery && (
            <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1.5">
              <span className="text-xs text-white/75 font-medium">
                {matchCount}
              </span>
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="p-0.5 rounded hover:bg-white/15 text-white/70 hover:text-white"
                aria-label="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-5 text-sm text-white/85">
          {segments.length > 0 && (
            <label className="flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={showTimestamps}
                onChange={(e) => setShowTimestamps(e.target.checked)}
                className="rounded border-white/30 bg-white/10 accent-blue-500"
              />
              <span>Timestamps</span>
            </label>
          )}

          {hasMultipleSpeakers && (
            <label className="flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={showSpeakers}
                onChange={(e) => setShowSpeakers(e.target.checked)}
                className="rounded border-white/30 bg-white/10 accent-blue-500"
              />
              <span>Speakers</span>
            </label>
          )}
        </div>
      </div>

      {currentTranscription && (
        <motion.div
          key={selectedLanguage}
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          className="space-y-3"
        >
          {paragraphs.length > 0 ? (
            filteredParagraphs.length > 0 ? (
              <div className="space-y-3">
                {filteredParagraphs.map((paragraph, index) => {
                  const isActive =
                    typeof currentTime === 'number' &&
                    currentTime >= paragraph.start &&
                    currentTime <= paragraph.end;

                  return (
                    <div
                      key={`${paragraph.start}-${index}`}
                      className={`rounded-xl border p-4 transition-colors ${
                        isActive
                          ? 'border-blue-400/80 bg-blue-500/20 shadow-md shadow-blue-950/30'
                          : 'border-white/12 bg-white/[0.04] hover:bg-white/[0.07]'
                      }`}
                    >
                      {(showTimestamps || (hasMultipleSpeakers && showSpeakers)) && (
                        <div className="flex flex-wrap items-center gap-3 mb-2">
                          {showTimestamps && (
                            <button
                              type="button"
                              onClick={() => onSeek?.(paragraph.start)}
                              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md font-mono text-xs font-medium transition-colors ${
                                onSeek
                                  ? 'bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/35 cursor-pointer'
                                  : 'bg-white/10 text-emerald-200 cursor-default'
                              }`}
                              title={onSeek ? `Jump to ${formatTranscriptTime(paragraph.start)}` : undefined}
                            >
                              <Clock className="w-3 h-3" />
                              <span>{formatTranscriptTime(paragraph.start)}</span>
                              {paragraph.end > paragraph.start && (
                                <span className="text-emerald-200/70">
                                  - {formatTranscriptTime(paragraph.end)}
                                </span>
                              )}
                            </button>
                          )}

                          {hasMultipleSpeakers && showSpeakers && paragraph.speaker !== undefined && (
                            <span className="inline-flex items-center gap-1 text-xs font-medium text-blue-200">
                              <User className="w-3.5 h-3.5" />
                              Speaker {paragraph.speaker}
                            </span>
                          )}
                        </div>
                      )}

                      <p className="text-white/95 leading-relaxed text-[15px]">
                        {renderHighlightedText(paragraph.text, searchQuery)}
                      </p>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="text-center py-8 rounded-xl border border-white/10 bg-white/[0.03]">
                <p className="text-white/75 text-sm">
                  No matches found for &ldquo;{searchQuery}&rdquo;.
                </p>
              </div>
            )
          ) : (
            <div className="rounded-xl border border-white/12 bg-white/[0.04] p-5 text-white/95 leading-relaxed whitespace-pre-wrap text-[15px]">
              {renderHighlightedText(fullText || 'No transcript text available.', searchQuery)}
            </div>
          )}

          {currentTranscription.error && (
            <div className="p-3 bg-red-500/20 border border-red-400/40 rounded-lg">
              <p className="text-red-200 text-sm">
                Transcription failed: {currentTranscription.error}
              </p>
            </div>
          )}
        </motion.div>
      )}
    </div>
  );
};

export default MultilingualTranscript;
