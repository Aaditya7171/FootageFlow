import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { X, BookOpen, Calendar, User, Video, Download, Clock } from 'lucide-react';

interface StorySegment {
  id?: string;
  videoId?: string;
  title?: string;
  startTime?: number;
  endTime?: number;
  duration?: number;
  description?: string;
  reason?: string;
  transition?: string;
}

interface StoryModalProps {
  isOpen: boolean;
  onClose: () => void;
  story: {
    id: string;
    title?: string;
    description?: string;
    content?: string;
    storyType: 'text' | 'video';
    createdAt: string;
    wordCount?: number;
    generatedAt?: string;
    isVideoGenerated?: boolean;
    videoUrl?: string;
    generatedVideoUrl?: string;
    estimatedDuration?: number;
    renderWarning?: string | null;
    renderError?: string | null;
    storyPlan?: {
      description?: string;
      style?: string;
      aspectRatio?: string;
      totalDuration?: number;
      segments?: StorySegment[];
    };
  } | null;
}

const formatTimestamp = (seconds?: number) => {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return '0:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, '0')}`;
};

const formatDate = (dateString: string) => {
  try {
    return new Date(dateString).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return 'Unknown date';
  }
};

const StoryModal: React.FC<StoryModalProps> = ({ isOpen, onClose, story }) => {
  const playableUrl = story?.videoUrl || story?.generatedVideoUrl;
  const segments = story?.storyPlan?.segments || [];

  return (
    <AnimatePresence>
      {isOpen && story && (
        <motion.div
          role="dialog"
          aria-modal="true"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm"
          onClick={onClose}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 20 }}
            className="relative w-full max-w-4xl max-h-[90vh] bg-white rounded-2xl shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="relative bg-gradient-to-r from-blue-600 to-purple-600 px-6 py-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center space-x-3">
                  <div className="p-2 bg-white/20 rounded-lg backdrop-blur-sm">
                    {story.storyType === 'video' ? (
                      <Video className="w-5 h-5 text-white" />
                    ) : (
                      <BookOpen className="w-5 h-5 text-white" />
                    )}
                  </div>
                  <div>
                    <h2 className="text-xl font-bold text-white">
                      {story.title || 'Your Story'}
                    </h2>
                    <div className="flex items-center space-x-4 text-white/80 text-sm">
                      <div className="flex items-center space-x-1">
                        <Calendar className="w-4 h-4" />
                        <span>{formatDate(story.createdAt)}</span>
                      </div>
                      {story.wordCount && (
                        <div className="flex items-center space-x-1">
                          <User className="w-4 h-4" />
                          <span>{story.wordCount} words</span>
                        </div>
                      )}
                      {story.storyType === 'video' && (
                        <div className="flex items-center space-x-1">
                          <Clock className="w-4 h-4" />
                          <span>
                            {Math.round(story.estimatedDuration || story.storyPlan?.totalDuration || 0)}s
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  aria-label="Close story modal"
                  onClick={onClose}
                  className="p-2 hover:bg-white/20 rounded-lg transition-colors"
                >
                  <X className="w-5 h-5 text-white" />
                </button>
              </div>
            </div>

            <div className="p-6 overflow-y-auto max-h-[calc(90vh-140px)] space-y-6">
              {story.storyType === 'video' ? (
                <>
                  {playableUrl && (
                    <div className="space-y-3">
                      <video
                        controls
                        className="w-full rounded-xl bg-black aspect-video"
                        src={playableUrl}
                      >
                        Your browser does not support the video tag.
                      </video>
                      <a
                        href={playableUrl}
                        download
                        className="inline-flex items-center space-x-2 px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors"
                      >
                        <Download className="w-4 h-4" />
                        <span>Download Video</span>
                      </a>
                    </div>
                  )}

                  {(story.renderError || story.renderWarning) && (
                    <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 text-sm">
                      Video render failed: {story.renderError || story.renderWarning}. Your editable story plan is preserved below. Use &ldquo;Retry Rendering&rdquo; to try again without re-running AI planning.
                    </div>
                  )}

                  <div className="space-y-2">
                    <p className="text-gray-700">
                      {story.storyPlan?.description || story.description || 'AI-generated video story plan.'}
                    </p>
                    <div className="flex flex-wrap gap-2 text-xs text-gray-600">
                      {story.storyPlan?.style && (
                        <span className="px-2.5 py-1 rounded-full bg-gray-100">
                          Style: {story.storyPlan.style}
                        </span>
                      )}
                      {story.storyPlan?.aspectRatio && (
                        <span className="px-2.5 py-1 rounded-full bg-gray-100">
                          Aspect: {story.storyPlan.aspectRatio}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="space-y-3">
                    <h3 className="text-base font-semibold text-gray-900">
                      Ordered Clips ({segments.length})
                    </h3>
                    {segments.length === 0 ? (
                      <p className="text-sm text-gray-500">No clips in this story plan.</p>
                    ) : (
                      <div className="space-y-2">
                        {segments.map((seg, idx) => (
                          <div
                            key={seg.id || `${seg.videoId}-${idx}`}
                            className="p-3 rounded-xl border border-gray-200 bg-gray-50 flex items-start justify-between gap-4"
                          >
                            <div className="space-y-1">
                              <p className="font-medium text-gray-900 text-sm">
                                {idx + 1}. {seg.title || 'Clip'}
                              </p>
                              <p className="text-gray-600 text-sm">
                                {seg.description || seg.reason || ''}
                              </p>
                            </div>
                            <span className="text-xs font-mono px-2 py-1 rounded bg-blue-100 text-blue-800 whitespace-nowrap">
                              {formatTimestamp(seg.startTime)} - {formatTimestamp(seg.endTime)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <div className="prose prose-lg max-w-none">
                  <div
                    className="text-gray-800 leading-relaxed whitespace-pre-wrap font-serif text-lg"
                    style={{
                      lineHeight: '1.8',
                      fontFamily: 'Georgia, "Times New Roman", serif',
                    }}
                  >
                    {story.content || 'No content available.'}
                  </div>
                </div>
              )}
            </div>

            <div className="border-t border-gray-200 px-6 py-4 bg-gray-50">
              <div className="flex items-center justify-between">
                <div className="text-sm text-gray-600">
                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-blue-100 text-blue-800">
                    {story.storyType === 'text' ? 'Text Story' : 'Video Story'}
                  </span>
                </div>
                <div className="flex space-x-3">
                  {story.storyType === 'text' && story.content && (
                    <button
                      type="button"
                      onClick={() => navigator.clipboard.writeText(story.content || '').catch(() => {})}
                      className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors"
                    >
                      Copy Text
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors"
                  >
                    Close
                  </button>
                </div>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

export default StoryModal;
