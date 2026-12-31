import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  Play,
  Clock,
  Tag,
  Eye,
  MoreVertical,
  Trash2,
  CheckCircle,
  Loader2,
  AlertCircle,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useVideo } from '../contexts/VideoContext';
import type { Video } from '../contexts/VideoContext';

interface VideoCardProps {
  video: Video;
}

const formatDuration = (seconds?: number): string => {
  if (!seconds) return '--:--';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, '0')}`;
};

const formatDate = (dateString: string): string => {
  const date = new Date(dateString);
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
};

const getStatusText = (transcriptionStatus: string, visionStatus: string): string => {
  if (transcriptionStatus === 'completed' && visionStatus === 'completed') {
    return 'Ready';
  }
  if (transcriptionStatus === 'processing' || visionStatus === 'processing') {
    return 'Processing';
  }
  if (transcriptionStatus === 'failed' || visionStatus === 'failed') {
    return 'Failed';
  }
  return 'Pending';
};

const getStatusColor = (statusLabel: string): string => {
  switch (statusLabel) {
    case 'Ready':
      return 'bg-emerald-500/25 text-emerald-200 border border-emerald-400/40';
    case 'Processing':
      return 'bg-amber-500/25 text-amber-200 border border-amber-400/40';
    case 'Failed':
      return 'bg-red-500/25 text-red-200 border border-red-400/40';
    default:
      return 'bg-black/60 text-white/85 border border-white/20';
  }
};

const VideoCard: React.FC<VideoCardProps> = ({ video }) => {
  const navigate = useNavigate();
  const { deleteVideo } = useVideo();
  const [showMenu, setShowMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!showMenu) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setShowMenu(false);
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setShowMenu(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [showMenu]);

  const handleCardClick = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('.menu-button')) {
      return;
    }
    navigate(`/video/${video.id}`);
  };

  const handleDelete = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (window.confirm('Are you sure you want to delete this video?')) {
      try {
        await deleteVideo(video.id);
      } catch {
        alert('Failed to delete video. Please try again.');
      }
    }
    setShowMenu(false);
  };

  const getTranscriptionStatusIcon = () => {
    switch (video.transcriptionStatus) {
      case 'completed':
        return <CheckCircle className="w-4 h-4 text-emerald-400" />;
      case 'processing':
        return <Loader2 className="w-4 h-4 text-blue-400 animate-spin" />;
      case 'failed':
        return <AlertCircle className="w-4 h-4 text-red-400" />;
      default:
        return <Clock className="w-4 h-4 text-amber-400" />;
    }
  };

  const getTranscriptionStatusText = () => {
    switch (video.transcriptionStatus) {
      case 'completed':
        return 'Transcription ready';
      case 'processing':
        return 'Transcribing...';
      case 'failed':
        return 'Transcription failed';
      default:
        return 'Pending transcription';
    }
  };

  const statusLabel = getStatusText(video.transcriptionStatus, video.visionStatus);

  return (
    <motion.div
      className="bg-black/25 backdrop-blur-xl border border-white/15 rounded-2xl p-4 shadow-xl hover:bg-black/35 hover:border-white/25 transition-all duration-300 cursor-pointer group h-full flex flex-col"
      whileHover={{ y: -6 }}
      whileTap={{ scale: 0.99 }}
      onClick={handleCardClick}
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25 }}
    >
      <div className="relative aspect-video bg-white/5 rounded-xl overflow-hidden mb-4 border border-white/10">
        {video.thumbnailUrl ? (
          <img
            src={video.thumbnailUrl}
            alt={video.title}
            className="w-full h-full object-cover"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center">
            <Play className="w-10 h-10 text-white/40" />
          </div>
        )}

        <div className="absolute inset-0 bg-black/0 group-hover:bg-black/35 transition-all duration-300 flex items-center justify-center">
          <div className="w-14 h-14 bg-white/90 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 transition-all duration-300 shadow-lg">
            <Play className="w-6 h-6 text-slate-900 ml-0.5" />
          </div>
        </div>

        <div ref={menuRef} className="absolute top-2.5 right-2.5 menu-button">
          <div className="relative">
            <button
              type="button"
              aria-expanded={showMenu}
              onClick={(e) => {
                e.stopPropagation();
                setShowMenu(!showMenu);
              }}
              className="p-1.5 bg-black/60 text-white rounded-full opacity-0 group-hover:opacity-100 transition-opacity duration-200 hover:bg-black/80"
              aria-label="Video actions"
            >
              <MoreVertical className="w-4 h-4" />
            </button>

            {showMenu && (
              <div className="absolute top-full right-0 mt-1.5 bg-slate-900/95 backdrop-blur-md rounded-xl shadow-xl border border-white/15 py-1 z-20 min-w-[130px]">
                <button
                  type="button"
                  onClick={handleDelete}
                  className="w-full px-3 py-2 text-left text-sm text-red-300 hover:bg-red-500/20 flex items-center space-x-2"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>Delete</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {video.duration && (
          <div className="absolute bottom-2 right-2 bg-black/75 text-white font-mono text-xs px-2 py-0.5 rounded-md border border-white/10">
            {formatDuration(video.duration)}
          </div>
        )}

        <div
          className={`absolute top-2.5 left-2.5 px-2.5 py-0.5 rounded-full text-xs font-medium backdrop-blur-md ${getStatusColor(
            statusLabel
          )}`}
        >
          {statusLabel}
        </div>
      </div>

      <div className="space-y-3 flex-1 flex flex-col">
        <h3 className="font-semibold text-white line-clamp-2 leading-snug">
          {video.title}
        </h3>

        {video.description && (
          <p className="text-sm text-white/70 line-clamp-2">{video.description}</p>
        )}

        {video.tags && video.tags.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {video.tags.slice(0, 3).map((tag) => (
              <span
                key={tag.id}
                className="inline-flex items-center px-2 py-0.5 bg-blue-500/20 border border-blue-400/30 text-blue-200 text-xs rounded-full"
              >
                <Tag className="w-3 h-3 mr-1" />
                {tag.label}
              </span>
            ))}
            {video.tags.length > 3 && (
              <span className="text-xs text-white/60 px-1.5 py-0.5">
                +{video.tags.length - 3} more
              </span>
            )}
          </div>
        )}

        <div className="flex items-center space-x-2 text-xs text-white/75 pt-1 mt-auto">
          {getTranscriptionStatusIcon()}
          <span>{getTranscriptionStatusText()}</span>
        </div>

        <div className="flex items-center justify-between text-xs text-white/65 pt-3 border-t border-white/10">
          <div className="flex items-center space-x-1.5">
            <Clock className="w-3.5 h-3.5" />
            <span>{formatDate(video.uploadDate)}</span>
          </div>

          <div className="flex items-center space-x-3">
            {video.transcript && (
              <div className="flex items-center space-x-1 text-white/75" title="Transcribed">
                <Eye className="w-3.5 h-3.5" />
                <span>Transcript</span>
              </div>
            )}
            {video.tags && video.tags.length > 0 && (
              <div className="flex items-center space-x-1 text-white/75" title="AI Tagged">
                <Tag className="w-3.5 h-3.5" />
                <span>{video.tags.length}</span>
              </div>
            )}
          </div>
        </div>
      </div>
    </motion.div>
  );
};

export default VideoCard;
