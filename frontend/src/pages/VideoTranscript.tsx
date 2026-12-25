import React, { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { motion } from 'framer-motion';
import { ArrowLeft, Video, Languages, Share2, Clock, Play } from 'lucide-react';
import MultilingualTranscript, {
  formatTranscriptTime,
  type TranscriptionData,
} from '../components/MultilingualTranscript';
import LoadingSpinner from '../components/LoadingSpinner';
import axios from 'axios';
import { API_BASE_URL } from '../config/api';

interface VideoData {
  id: string;
  title: string;
  description?: string;
  url: string;
  thumbnailUrl?: string;
  duration?: number;
  uploadDate: string;
  transcriptionStatus: string;
  transcript?: {
    id: string;
    transcriptions?: Record<string, TranscriptionData>;
    processedLanguages?: string[];
    processingStatus?: string;
  } | null;
}

const VideoTranscript: React.FC = () => {
  const { videoId } = useParams<{ videoId: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const fromVideoDetail = Boolean((location.state as { fromVideoDetail?: boolean } | null)?.fromVideoDetail);

  const [video, setVideo] = useState<VideoData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    if (videoId) {
      fetchVideoData();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoId]);

  const fetchVideoData = async () => {
    try {
      setLoading(true);
      setError(null);

      const token = localStorage.getItem('token');
      const response = await axios.get(`${API_BASE_URL}/api/videos/${videoId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });

      if (response.data.success) {
        setVideo(response.data.video);
      } else {
        setError(response.data.error || 'Failed to fetch video data');
      }
    } catch (err: any) {
      console.error('Error fetching video data:', err);
      setError(err.response?.data?.error || 'Failed to fetch video data');
    } finally {
      setLoading(false);
    }
  };

  const handleSeek = (seconds: number) => {
    const el = videoRef.current;
    if (!el || !Number.isFinite(seconds) || seconds < 0) return;

    const maxDuration = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : seconds;
    const clamped = Math.max(0, Math.min(seconds, maxDuration));
    el.currentTime = clamped;
    setCurrentTime(clamped);
    el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    el.play().catch(() => {});
  };

  const formatDate = (dateString: string): string => {
    const date = new Date(dateString);
    return date.toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
  };

  const handleShare = async () => {
    if (navigator.share) {
      try {
        await navigator.share({
          title: `${video?.title} - Transcript`,
          text: `Check out the transcript for "${video?.title}"`,
          url: window.location.href,
        });
      } catch {
        // User cancelled share
      }
    } else {
      try {
        await navigator.clipboard.writeText(window.location.href);
      } catch (err) {
        console.error('Failed to copy link:', err);
      }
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
        <Video className="w-14 h-14 text-white/50 mx-auto mb-4" />
        <h2 className="text-xl font-semibold text-white mb-2">Video Not Found</h2>
        <p className="text-white/75 mb-6">{error || 'The requested video could not be found.'}</p>
        <button
          type="button"
          onClick={() => navigate(fromVideoDetail && videoId ? `/video/${videoId}` : '/dashboard')}
          className="px-6 py-2.5 bg-gradient-to-r from-blue-500 to-purple-500 text-white rounded-xl font-semibold hover:from-blue-600 hover:to-purple-600 transition-all"
        >
          {fromVideoDetail ? 'Back to Video Details' : 'Back to Dashboard'}
        </button>
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 pb-10 space-y-6">
      {/* Header */}
      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        className="flex flex-col sm:flex-row sm:items-center justify-between gap-4"
      >
        <div className="flex flex-wrap items-center gap-4">
          <button
            type="button"
            onClick={() => navigate(fromVideoDetail ? `/video/${video.id}` : '/dashboard')}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white/10 border border-white/20 text-white text-sm font-medium hover:bg-white/20 transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{fromVideoDetail ? 'Back to Video Details' : 'Back to Dashboard'}</span>
          </button>

          <div>
            <h1 className="text-2xl sm:text-3xl font-bold text-white tracking-tight">
              Full Transcript
            </h1>
            <p className="text-white/75 text-sm mt-0.5">
              Click any timestamp to jump right to that moment
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => navigate(`/video/${video.id}`)}
            className="px-3.5 py-2 rounded-xl bg-white/10 border border-white/20 text-white text-sm font-medium hover:bg-white/20 transition-colors"
          >
            Video Details
          </button>
          <button
            type="button"
            onClick={handleShare}
            className="p-2.5 rounded-xl bg-white/10 border border-white/20 text-white hover:bg-white/20 transition-colors"
            title="Share transcript"
          >
            <Share2 className="w-4 h-4" />
          </button>
        </div>
      </motion.div>

      {/* Video Player + Metadata */}
      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.08 }}
        className="bg-white/5 backdrop-blur-md rounded-2xl p-4 sm:p-6 border border-white/15 grid grid-cols-1 md:grid-cols-5 gap-5 items-center"
      >
        <div className="md:col-span-2 aspect-video bg-black rounded-xl overflow-hidden border border-white/10">
          <video
            ref={videoRef}
            controls
            onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
            className="w-full h-full"
            poster={video.thumbnailUrl}
          >
            <source src={video.url} type="video/mp4" />
            Your browser does not support the video tag.
          </video>
        </div>

        <div className="md:col-span-3 space-y-3">
          <h2 className="text-xl font-semibold text-white break-words">{video.title}</h2>
          {video.description && (
            <p className="text-white/80 text-sm leading-relaxed">{video.description}</p>
          )}
          <div className="flex flex-wrap items-center gap-4 text-sm text-white/75 pt-1">
            {video.duration && (
              <span className="inline-flex items-center gap-1.5">
                <Play className="w-4 h-4 text-emerald-300" />
                {formatTranscriptTime(video.duration)}
              </span>
            )}
            <span className="inline-flex items-center gap-1.5">
              <Clock className="w-4 h-4 text-blue-300" />
              {formatDate(video.uploadDate)}
            </span>
            <span className="inline-flex items-center gap-1.5 capitalize px-2.5 py-0.5 rounded-full text-xs font-medium bg-white/10 border border-white/20 text-white">
              <Languages className="w-3.5 h-3.5" />
              {video.transcriptionStatus}
            </span>
          </div>
        </div>
      </motion.div>

      {/* Transcript Section */}
      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.14 }}
        className="bg-white/5 backdrop-blur-md rounded-2xl p-4 sm:p-6 border border-white/15"
      >
        {video.transcriptionStatus === 'completed' || video.transcript?.transcriptions ? (
          <MultilingualTranscript
            videoId={video.id}
            initialTranscriptions={video.transcript?.transcriptions || null}
            currentTime={currentTime}
            onSeek={handleSeek}
          />
        ) : video.transcriptionStatus === 'processing' ? (
          <div className="text-center py-12">
            <div className="w-14 h-14 bg-blue-500/20 border border-blue-400/30 rounded-full flex items-center justify-center mx-auto mb-4">
              <Languages className="w-7 h-7 text-blue-300 animate-pulse" />
            </div>
            <h3 className="text-xl font-semibold text-white mb-2">Transcription in Progress</h3>
            <p className="text-white/75 mb-6 max-w-md mx-auto">
              We&rsquo;re processing your video transcript. This may take a few minutes.
            </p>
            <button
              type="button"
              onClick={fetchVideoData}
              className="px-5 py-2.5 bg-gradient-to-r from-blue-500 to-purple-500 text-white rounded-xl font-semibold hover:from-blue-600 hover:to-purple-600 transition-all"
            >
              Refresh Status
            </button>
          </div>
        ) : video.transcriptionStatus === 'failed' ? (
          <div className="text-center py-12">
            <div className="w-14 h-14 bg-red-500/20 border border-red-400/30 rounded-full flex items-center justify-center mx-auto mb-4">
              <Languages className="w-7 h-7 text-red-300" />
            </div>
            <h3 className="text-xl font-semibold text-white mb-2">Transcription Failed</h3>
            <p className="text-white/75 mb-6 max-w-md mx-auto">
              There was an error processing the transcription for this video.
            </p>
            <button
              type="button"
              onClick={fetchVideoData}
              className="px-5 py-2.5 bg-red-500/25 border border-red-400/40 text-red-100 rounded-xl font-semibold hover:bg-red-500/35 transition-all"
            >
              Refresh Status
            </button>
          </div>
        ) : (
          <div className="text-center py-12">
            <div className="w-14 h-14 bg-amber-500/20 border border-amber-400/30 rounded-full flex items-center justify-center mx-auto mb-4">
              <Languages className="w-7 h-7 text-amber-300" />
            </div>
            <h3 className="text-xl font-semibold text-white mb-2">Transcription Pending</h3>
            <p className="text-white/75 mb-6 max-w-md mx-auto">
              This video is queued for transcription processing.
            </p>
            <button
              type="button"
              onClick={fetchVideoData}
              className="px-5 py-2.5 bg-amber-500/25 border border-amber-400/40 text-amber-100 rounded-xl font-semibold hover:bg-amber-500/35 transition-all"
            >
              Check Status
            </button>
          </div>
        )}
      </motion.div>
    </div>
  );
};

export default VideoTranscript;
