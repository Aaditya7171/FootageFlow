import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { motion } from 'framer-motion';
import {
  Play,
  Tag as TagIcon,
  Clock,
  Download,
  Share,
  Trash2,
  Copy,
  CheckCircle,
  ArrowRight,
  Languages,
  AlertCircle,
  Loader2,
  ArrowLeft,
} from 'lucide-react';
import { useVideo } from '../contexts/VideoContext';
import LoadingSpinner from '../components/LoadingSpinner';
import {
  LANGUAGE_NAMES,
  extractTranscriptSegments,
  formatTranscriptTime,
  type TranscriptionData,
} from '../components/MultilingualTranscript';
import type { Video, Tag } from '../contexts/VideoContext';

const formatDate = (dateString: string): string => {
  const date = new Date(dateString);
  return date.toLocaleDateString('en-US', {
    weekday: 'short',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
};

const formatDuration = (seconds?: number): string => {
  if (!seconds) return '--:--';
  return formatTranscriptTime(seconds);
};

const groupTagsByType = (tags: Tag[] | undefined) => {
  if (!tags || !Array.isArray(tags)) return {};
  return tags.reduce((acc, tag) => {
    if (!acc[tag.type]) {
      acc[tag.type] = [];
    }
    acc[tag.type].push(tag);
    return acc;
  }, {} as Record<string, Tag[]>);
};

const statusBadgeClass = (status: string) => {
  if (status === 'completed') return 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/35';
  if (status === 'processing') return 'bg-amber-500/20 text-amber-200 border border-amber-400/35';
  if (status === 'failed') return 'bg-red-500/20 text-red-200 border border-red-400/35';
  return 'bg-white/10 text-white/80 border border-white/20';
};

const VideoDetail: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { getVideo, deleteVideo } = useVideo();

  const [video, setVideo] = useState<Video | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>('');
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [selectedLanguage, setSelectedLanguage] = useState<string>('');
  const [copySuccess, setCopySuccess] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hasSeekedRef = useRef(false);
  const copyTimeoutRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimeoutRef.current !== null) {
        window.clearTimeout(copyTimeoutRef.current);
      }
    };
  }, []);

  const seekVideoTo = (seconds: number, autoplay = true) => {
    const el = videoRef.current;
    if (!el || !Number.isFinite(seconds) || seconds < 0) return;

    const maxDuration = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : seconds;
    const clamped = Math.max(0, Math.min(seconds, maxDuration));
    el.currentTime = clamped;
    setCurrentTime(clamped);

    if (autoplay) {
      el.play().catch(() => {});
    }
  };

  const seekToQueryParam = () => {
    const tParam = searchParams.get('t');
    const el = videoRef.current;
    if (!tParam || !el || hasSeekedRef.current) return;

    const requested = Number(tParam);
    if (!Number.isFinite(requested) || requested < 0) return;

    seekVideoTo(requested, false);
    hasSeekedRef.current = true;
  };

  useEffect(() => {
    hasSeekedRef.current = false;
  }, [id, searchParams]);

  useEffect(() => {
    const fetchVideo = async () => {
      if (!id) return;

      try {
        setLoading(true);
        const videoData = await getVideo(id);

        const safeVideo: Video = {
          ...videoData,
          tags: videoData.tags || [],
          transcript: videoData.transcript || undefined,
          visionAnalysis: videoData.visionAnalysis || undefined,
        };

        setVideo(safeVideo);
      } catch (err: unknown) {
        console.error('Error fetching video:', err);
        setError(err instanceof Error ? err.message : 'Failed to load video');
      } finally {
        setLoading(false);
      }
    };

    fetchVideo();
  }, [id, getVideo]);

  const transcriptions: Record<string, TranscriptionData> = useMemo(() => {
    const raw = video?.transcript?.transcriptions;
    return raw && typeof raw === 'object' ? raw : {};
  }, [video?.transcript?.transcriptions]);

  const availableLanguages = useMemo(() => Object.keys(transcriptions), [transcriptions]);

  useEffect(() => {
    if (availableLanguages.length > 0 && !availableLanguages.includes(selectedLanguage)) {
      setSelectedLanguage(availableLanguages[0]);
    }
  }, [availableLanguages, selectedLanguage]);

  const currentTranscription = selectedLanguage ? transcriptions[selectedLanguage] : undefined;
  const allSegments = useMemo(
    () => extractTranscriptSegments(currentTranscription),
    [currentTranscription]
  );
  const previewSegments = useMemo(() => allSegments.slice(0, 5), [allSegments]);
  const fullTranscriptText =
    currentTranscription?.transcript ||
    currentTranscription?.fullText ||
    allSegments.map((s) => s.text).join(' ');

  const handleCopyTranscript = async () => {
    if (!fullTranscriptText) return;
    try {
      await navigator.clipboard.writeText(fullTranscriptText);
      setCopySuccess(true);
      if (copyTimeoutRef.current !== null) {
        window.clearTimeout(copyTimeoutRef.current);
      }
      copyTimeoutRef.current = window.setTimeout(() => setCopySuccess(false), 2000);
    } catch (err) {
      console.error('Failed to copy transcript:', err);
    }
  };

  const handleShare = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
    } catch (err) {
      console.error('Failed to share link:', err);
    }
  };

  const handleDelete = async () => {
    if (!video || !window.confirm('Are you sure you want to delete this video?')) return;

    try {
      await deleteVideo(video.id);
      navigate('/dashboard');
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      alert('Failed to delete video: ' + message);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <LoadingSpinner size="lg" />
      </div>
    );
  }

  if (error || !video) {
    return (
      <div className="bg-white/5 backdrop-blur-md border border-white/15 rounded-2xl text-center py-12 px-6 max-w-lg mx-auto">
        <p className="text-red-200 mb-5">{error || 'Video not found'}</p>
        <button
          type="button"
          onClick={() => navigate('/dashboard')}
          className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-blue-500 to-purple-500 text-white font-semibold hover:from-blue-600 hover:to-purple-600 transition-all"
        >
          Back to Dashboard
        </button>
      </div>
    );
  }

  const groupedTags = groupTagsByType(video.tags);
  const hasTranscript = availableLanguages.length > 0 && Boolean(fullTranscriptText || previewSegments.length);

  return (
    <div className="space-y-6 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pb-10">
      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        className="flex flex-col sm:flex-row sm:items-center justify-between gap-4"
      >
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => navigate('/dashboard')}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white/10 border border-white/20 text-white text-sm font-medium hover:bg-white/20 transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Dashboard</span>
          </button>
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold text-white tracking-tight">
              Video Details
            </h1>
            <p className="text-white/75 text-sm mt-0.5">
              Playback, transcript preview, and AI insights
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleShare}
            className="p-2.5 rounded-xl bg-white/10 border border-white/15 text-white/90 hover:bg-white/20 hover:text-white transition-colors"
            title="Copy link"
          >
            <Share className="w-4 h-4" />
          </button>
          <a
            href={video.url}
            download
            className="p-2.5 rounded-xl bg-white/10 border border-white/15 text-white/90 hover:bg-white/20 hover:text-white transition-colors"
            title="Download video"
          >
            <Download className="w-4 h-4" />
          </a>
          <button
            type="button"
            onClick={handleDelete}
            className="p-2.5 rounded-xl bg-red-500/15 border border-red-400/30 text-red-200 hover:bg-red-500/30 transition-colors"
            title="Delete video"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      </motion.div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <motion.div
          initial={{ opacity: 0, x: -16 }}
          animate={{ opacity: 1, x: 0 }}
          className="lg:col-span-2 space-y-6"
        >
          <div className="bg-white/5 backdrop-blur-md border border-white/15 rounded-2xl p-4 sm:p-6 space-y-4">
            <div className="aspect-video bg-black rounded-xl overflow-hidden border border-white/10">
              <video
                ref={videoRef}
                controls
                onLoadedMetadata={seekToQueryParam}
                onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
                className="w-full h-full"
                poster={video.thumbnailUrl}
              >
                <source src={video.url} type="video/mp4" />
                Your browser does not support the video tag.
              </video>
            </div>

            <div className="space-y-3">
              <div>
                <h2 className="text-xl sm:text-2xl font-semibold text-white break-words">
                  {video.title}
                </h2>
                {video.description && (
                  <p className="text-white/80 mt-1.5 leading-relaxed">{video.description}</p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-5 text-sm text-white/75">
                <div className="flex items-center gap-1.5">
                  <Clock className="w-4 h-4 text-blue-300" />
                  <span>{formatDate(video.uploadDate)}</span>
                </div>
                {video.duration && (
                  <div className="flex items-center gap-1.5">
                    <Play className="w-4 h-4 text-emerald-300" />
                    <span>{formatDuration(video.duration)}</span>
                  </div>
                )}
              </div>
            </div>
          </div>

          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.1 }}
            className="bg-white/5 backdrop-blur-md border border-white/15 rounded-2xl p-4 sm:p-6 space-y-4"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Languages className="w-5 h-5 text-blue-300" />
                <h3 className="text-lg font-semibold text-white">Transcript Preview</h3>
              </div>

              {hasTranscript && (
                <div className="flex items-center gap-2">
                  {availableLanguages.length > 1 && (
                    <select
                      value={selectedLanguage}
                      onChange={(e) => setSelectedLanguage(e.target.value)}
                      aria-label="Select transcript language"
                      className="px-2.5 py-1.5 rounded-lg bg-white/10 border border-white/25 text-white text-xs font-medium outline-none focus:border-blue-400"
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
                    onClick={handleCopyTranscript}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-500/25 border border-blue-400/40 text-blue-100 hover:bg-blue-500/35 transition-colors text-xs font-medium"
                  >
                    {copySuccess ? (
                      <>
                        <CheckCircle className="w-3.5 h-3.5 text-emerald-300" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>

            {hasTranscript ? (
              <div className="relative">
                <div className="space-y-2.5">
                  {previewSegments.length > 0 ? (
                    previewSegments.map((seg, idx) => {
                      const isActive = currentTime >= seg.start && currentTime <= seg.end;
                      return (
                        <div
                          key={`${seg.start}-${idx}`}
                          className={`flex items-start gap-3 p-3 rounded-xl border transition-colors ${
                            isActive
                              ? 'border-blue-400/80 bg-blue-500/20'
                              : 'border-white/10 bg-white/[0.03] hover:bg-white/[0.06]'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => seekVideoTo(seg.start)}
                            className="shrink-0 px-2 py-0.5 rounded-md bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/35 font-mono text-xs font-medium transition-colors mt-0.5"
                            title={`Jump to ${formatTranscriptTime(seg.start)}`}
                          >
                            {formatTranscriptTime(seg.start)}
                          </button>
                          <p className="text-white/90 text-sm leading-relaxed">{seg.text}</p>
                        </div>
                      );
                    })
                  ) : (
                    <p className="text-white/90 text-sm leading-relaxed line-clamp-5 p-3 rounded-xl bg-white/[0.03] border border-white/10">
                      {fullTranscriptText}
                    </p>
                  )}
                </div>

                {(allSegments.length > previewSegments.length ||
                  (previewSegments.length === 0 && fullTranscriptText.length > 260)) && (
                  <div className="pointer-events-none h-10 -mt-10 relative bg-gradient-to-t from-slate-950/75 to-transparent rounded-b-xl" />
                )}

                <div className="pt-4 flex items-center justify-between gap-3">
                  <span className="text-xs text-white/65">
                    {allSegments.length > 0
                      ? `Showing ${previewSegments.length} of ${allSegments.length} segments`
                      : 'Full transcript available'}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      navigate(`/video/${video.id}/transcript`, {
                        state: { fromVideoDetail: true },
                      })
                    }
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-gradient-to-r from-blue-500 to-purple-500 text-white text-sm font-semibold hover:from-blue-600 hover:to-purple-600 transition-all shadow-lg shadow-blue-900/30"
                  >
                    <span>View Full Transcript</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ) : video.transcriptionStatus === 'processing' ? (
              <div className="flex items-center gap-3 p-4 rounded-xl bg-amber-500/15 border border-amber-400/30 text-amber-100 text-sm">
                <Loader2 className="w-5 h-5 animate-spin shrink-0" />
                <span>Transcript is currently processing. Check back shortly.</span>
              </div>
            ) : video.transcriptionStatus === 'failed' ? (
              <div className="flex items-start justify-between gap-3 p-4 rounded-xl bg-red-500/15 border border-red-400/30 text-red-100 text-sm">
                <div className="flex items-center gap-2.5">
                  <AlertCircle className="w-5 h-5 shrink-0" />
                  <span>Transcription failed for this video.</span>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    navigate(`/video/${video.id}/transcript`, {
                      state: { fromVideoDetail: true },
                    })
                  }
                  className="shrink-0 text-xs underline hover:text-white"
                >
                  Open page
                </button>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-3 p-4 rounded-xl bg-white/[0.04] border border-white/10 text-white/75 text-sm">
                <span>Transcript is not available yet for this video.</span>
                <button
                  type="button"
                  onClick={() =>
                    navigate(`/video/${video.id}/transcript`, {
                      state: { fromVideoDetail: true },
                    })
                  }
                  className="shrink-0 inline-flex items-center gap-1.5 text-blue-300 hover:text-blue-200 font-medium"
                >
                  <span>Transcript Page</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </motion.div>
        </motion.div>

        <motion.div
          initial={{ opacity: 0, x: 16 }}
          animate={{ opacity: 1, x: 0 }}
          className="space-y-6"
        >
          <div className="bg-white/5 backdrop-blur-md border border-white/15 rounded-2xl p-5">
            <h3 className="font-semibold text-white mb-4">Processing Status</h3>
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-sm text-white/80">Transcription</span>
                <span className={`text-xs px-2.5 py-1 rounded-full capitalize font-medium ${statusBadgeClass(video.transcriptionStatus)}`}>
                  {video.transcriptionStatus}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-sm text-white/80">Vision Analysis</span>
                <span className={`text-xs px-2.5 py-1 rounded-full capitalize font-medium ${statusBadgeClass(video.visionStatus)}`}>
                  {video.visionStatus}
                </span>
              </div>
            </div>
          </div>

          {video.tags.length > 0 && (
            <div className="bg-white/5 backdrop-blur-md border border-white/15 rounded-2xl p-5">
              <h3 className="font-semibold text-white mb-4 flex items-center gap-2">
                <TagIcon className="w-4 h-4 text-blue-300" />
                <span>AI Tags ({video.tags.length})</span>
              </h3>

              <div className="space-y-4">
                {Object.entries(groupedTags).map(([type, tags]) => (
                  <div key={type}>
                    <h4 className="text-xs uppercase tracking-wider font-medium text-white/60 mb-2">
                      {type}s
                    </h4>
                    <div className="flex flex-wrap gap-2">
                      {(tags as Tag[]).map((tag: Tag) => {
                        const hasTimestamp =
                          typeof tag.timestamp === 'number' && Number.isFinite(tag.timestamp);

                        return hasTimestamp ? (
                          <button
                            key={tag.id}
                            type="button"
                            onClick={() => seekVideoTo(tag.timestamp!)}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-blue-500/20 border border-blue-400/35 text-blue-100 hover:bg-blue-500/35 text-xs rounded-full transition-colors cursor-pointer"
                            title={`Jump to ${formatTranscriptTime(tag.timestamp!)}`}
                          >
                            <span>{tag.label}</span>
                            <span className="font-mono text-[11px] text-emerald-200">
                              {formatTranscriptTime(tag.timestamp!)}
                            </span>
                          </button>
                        ) : (
                          <span
                            key={tag.id}
                            className="inline-flex items-center gap-1 px-2.5 py-1 bg-white/10 border border-white/15 text-white/90 text-xs rounded-full"
                          >
                            {tag.label}
                            {tag.confidence !== undefined && (
                              <span className="text-white/60">
                                {Math.round(tag.confidence * 100)}%
                              </span>
                            )}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="bg-white/5 backdrop-blur-md border border-white/15 rounded-2xl p-5">
            <h3 className="font-semibold text-white mb-4">Video Information</h3>
            <div className="space-y-2.5 text-sm">
              <div className="flex justify-between gap-2">
                <span className="text-white/70">Upload Date</span>
                <span className="text-white text-right">{formatDate(video.uploadDate)}</span>
              </div>
              {video.duration && (
                <div className="flex justify-between gap-2">
                  <span className="text-white/70">Duration</span>
                  <span className="text-white font-mono">{formatDuration(video.duration)}</span>
                </div>
              )}
              <div className="flex justify-between gap-2">
                <span className="text-white/70">Status</span>
                <span className="text-white font-medium">
                  {video.transcriptionStatus === 'completed' && video.visionStatus === 'completed'
                    ? 'Ready'
                    : video.transcriptionStatus === 'failed' || video.visionStatus === 'failed'
                    ? 'Needs attention'
                    : 'Processing'}
                </span>
              </div>
            </div>
          </div>
        </motion.div>
      </div>
    </div>
  );
};

export default VideoDetail;
