import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import {
  Plus,
  Search,
  Video,
  Clock,
  Sparkles,
  Upload,
  Play,
  BookOpen,
  Eye,
  RefreshCw,
  CheckCircle,
  AlertCircle,
} from 'lucide-react';
import { useVideo } from '../contexts/VideoContext';
import { useAuth } from '../contexts/AuthContext';
import { API_BASE_URL } from '../config/api';
import VideoUpload from '../components/VideoUpload';
import VideoCard from '../components/VideoCard';
import UploadingVideoCard from '../components/UploadingVideoCard';
import ProcessingTimeInfo from '../components/ProcessingTimeInfo';
import StoryGenerator from '../components/StoryGenerator';
import StoryModal from '../components/StoryModal';
import LoadingSpinner from '../components/LoadingSpinner';
import AnimatedButton from '../components/AnimatedButton';

interface SearchTranscriptMatch {
  language?: string;
  text: string;
  start?: number;
  end?: number;
}

interface SearchVideoMatch {
  title?: boolean;
  description?: boolean;
  tags?: Array<{ label: string; timestamp?: number }>;
  transcripts?: SearchTranscriptMatch[];
}

interface DashboardStory {
  id: string;
  prompt: string;
  status: string;
  storyType: 'text' | 'video';
  title?: string;
  content?: string;
  description?: string;
  videoUrl?: string;
  generatedVideoUrl?: string;
  isVideoGenerated?: boolean;
  renderError?: string | null;
  renderWarning?: string | null;
  estimatedDuration?: number;
  generatedAt?: string;
  wordCount?: number;
  createdAt: string;
  storyPlan?: {
    title?: string;
    description?: string;
    style?: string;
    aspectRatio?: string;
    totalDuration?: number;
    segments?: Array<{
      id?: string;
      order?: number;
      videoId?: string;
      title?: string;
      startTime?: number;
      endTime?: number;
      duration?: number;
      description?: string;
      reason?: string;
      transition?: string;
    }>;
  };
  storyVideos?: Array<{
    order: number;
    startTime?: number;
    endTime?: number;
    video: {
      title: string;
      thumbnailUrl?: string;
    };
  }>;
}

const Homepage: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { videos, loading, error, fetchVideos, uploadingVideos } = useVideo();

  const [activeTab, setActiveTab] = useState<'videos' | 'stories'>('videos');
  const [visibleVideoCount, setVisibleVideoCount] = useState(6);
  const [showUpload, setShowUpload] = useState(false);
  const [showStoryGenerator, setShowStoryGenerator] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [filteredVideos, setFilteredVideos] = useState(videos);
  const [searchMatches, setSearchMatches] = useState<Record<string, SearchVideoMatch>>({});
  const [isSearching, setIsSearching] = useState(false);

  // Stories tab state
  const [stories, setStories] = useState<DashboardStory[]>([]);
  const [storiesLoading, setStoriesLoading] = useState(false);
  const [selectedStory, setSelectedStory] = useState<DashboardStory | null>(null);
  const [isStoryModalOpen, setIsStoryModalOpen] = useState(false);
  const [retryingStoryId, setRetryingStoryId] = useState<string | null>(null);

  const fetchStories = useCallback(async () => {
    try {
      setStoriesLoading(true);
      const response = await axios.get(`${API_BASE_URL}/api/stories`);
      if (response.data?.success && Array.isArray(response.data.stories)) {
        setStories(response.data.stories);
      } else if (Array.isArray(response.data)) {
        setStories(response.data);
      } else {
        setStories([]);
      }
    } catch (err) {
      console.error('Error fetching stories:', err);
      setStories([]);
    } finally {
      setStoriesLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchVideos();
    fetchStories();
  }, [fetchVideos, fetchStories]);

  useEffect(() => {
    setVisibleVideoCount(6);
  }, [searchQuery]);

  // Lock background page scroll whenever a modal overlay is open
  useEffect(() => {
    const isModalOpen = showStoryGenerator || showUpload || isStoryModalOpen;
    if (!isModalOpen) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [showStoryGenerator, showUpload, isStoryModalOpen]);

  // Owner-scoped backend search for videos
  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      setFilteredVideos(videos);
      setSearchMatches({});
      setIsSearching(false);
      return;
    }

    if (activeTab !== 'videos') return;

    let cancelled = false;
    const timer = setTimeout(async () => {
      setIsSearching(true);
      try {
        const response = await axios.get(`${API_BASE_URL}/api/videos/search`, {
          params: { query: q },
        });
        if (cancelled) return;
        const results = Array.isArray(response.data) ? response.data : [];
        setFilteredVideos(results);
        const matchMap: Record<string, SearchVideoMatch> = {};
        results.forEach((v: any) => {
          if (v.id && v.matches) {
            matchMap[v.id] = v.matches;
          }
        });
        setSearchMatches(matchMap);
      } catch {
        if (cancelled) return;
        const ql = q.toLowerCase();
        setFilteredVideos(
          videos.filter(
            (video) =>
              video.title.toLowerCase().includes(ql) ||
              video.description?.toLowerCase().includes(ql) ||
              video.tags?.some((tag) => tag.label.toLowerCase().includes(ql))
          )
        );
        setSearchMatches({});
      } finally {
        if (!cancelled) setIsSearching(false);
      }
    }, 300);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchQuery, videos, activeTab]);

  const filteredStories = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return stories;
    return stories.filter(
      (s) =>
        s.title?.toLowerCase().includes(q) ||
        s.prompt?.toLowerCase().includes(q) ||
        s.content?.toLowerCase().includes(q) ||
        s.description?.toLowerCase().includes(q)
    );
  }, [stories, searchQuery]);

  const handleDeleteStory = async (storyId: string) => {
    if (!window.confirm('Are you sure you want to delete this story?')) return;
    try {
      await axios.delete(`${API_BASE_URL}/api/stories/${storyId}`);
      setStories((prev) => prev.filter((s) => s.id !== storyId));
    } catch {
      alert('Failed to delete story');
    }
  };

  const handleRetryRender = async (storyId: string) => {
    try {
      setRetryingStoryId(storyId);
      const response = await axios.post(`${API_BASE_URL}/api/stories/${storyId}/retry-render`);
      if (response.data?.story) {
        setStories((prev) =>
          prev.map((s) => (s.id === storyId ? response.data.story : s))
        );
      } else {
        await fetchStories();
      }
      if (!response.data?.success && response.data?.message) {
        alert(response.data.message);
      }
    } catch (err: any) {
      alert(err.response?.data?.error || 'Retry rendering failed');
      await fetchStories();
    } finally {
      setRetryingStoryId(null);
    }
  };

  const getStatusIcon = (status: string) => {
    switch (status) {
      case 'completed':
        return <CheckCircle className="w-4 h-4 text-emerald-400" />;
      case 'planning':
      case 'rendering':
      case 'uploading':
      case 'processing':
        return <RefreshCw className="w-4 h-4 text-amber-400 animate-spin" />;
      case 'failed':
        return <AlertCircle className="w-4 h-4 text-red-400" />;
      default:
        return <Clock className="w-4 h-4 text-white/60" />;
    }
  };

  const formatTimestamp = (seconds?: number) => {
    if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return null;
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const totalVideos = videos.length;
  const processingVideos = videos.filter(
    (video) => video.transcriptionStatus === 'processing' || video.visionStatus === 'processing'
  ).length;
  const readyVideos = videos.filter(
    (video) => video.transcriptionStatus === 'completed' && video.visionStatus === 'completed'
  ).length;

  if (loading && videos.length === 0) {
    return <LoadingSpinner />;
  }

  return (
    <div className="space-y-8">
      {/* Welcome Header */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        className="text-center"
      >
        <h1 className="text-4xl font-bold text-white mb-2">
          Welcome back, {user?.name || user?.username || 'Footage'}!
        </h1>
        <p className="text-white/70 text-lg">
          Manage your video content and create amazing stories
        </p>
      </motion.div>

      {/* Action Buttons */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.1 }}
        className="flex flex-col sm:flex-row gap-4 justify-center"
      >
        <AnimatedButton
          onClick={() => setShowUpload(true)}
          icon={<Upload className="w-5 h-5" />}
          className="flex-1 sm:flex-none"
        >
          Upload Video
        </AnimatedButton>
        <AnimatedButton
          onClick={() => setShowStoryGenerator(true)}
          icon={<Sparkles className="w-5 h-5" />}
          variant="secondary"
          className="flex-1 sm:flex-none"
        >
          Create Story
        </AnimatedButton>
      </motion.div>

      {/* Stats Cards */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.2 }}
        className="grid grid-cols-1 md:grid-cols-3 gap-6"
      >
        <div className="bg-black/20 backdrop-blur-xl border border-white/10 rounded-2xl p-6">
          <div className="flex items-center space-x-3">
            <div className="w-12 h-12 bg-blue-500/20 rounded-lg flex items-center justify-center">
              <Video className="w-6 h-6 text-blue-400" />
            </div>
            <div>
              <p className="text-2xl font-bold text-white">{totalVideos}</p>
              <p className="text-white/70 text-sm">Total Videos</p>
            </div>
          </div>
        </div>

        <div className="bg-black/20 backdrop-blur-xl border border-white/10 rounded-2xl p-6">
          <div className="flex items-center space-x-3">
            <div className="w-12 h-12 bg-yellow-500/20 rounded-lg flex items-center justify-center">
              <Clock className="w-6 h-6 text-yellow-400" />
            </div>
            <div>
              <p className="text-2xl font-bold text-white">{processingVideos}</p>
              <p className="text-white/70 text-sm">Processing</p>
            </div>
          </div>
        </div>

        <div className="bg-black/20 backdrop-blur-xl border border-white/10 rounded-2xl p-6">
          <div className="flex items-center space-x-3">
            <div className="w-12 h-12 bg-green-500/20 rounded-lg flex items-center justify-center">
              <Play className="w-6 h-6 text-green-400" />
            </div>
            <div>
              <p className="text-2xl font-bold text-white">{readyVideos}</p>
              <p className="text-white/70 text-sm">Ready</p>
            </div>
          </div>
        </div>
      </motion.div>

      {/* Videos & Stories Tabs Section */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.3 }}
        className="space-y-6"
      >
        {/* Tab Switcher */}
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="inline-flex items-center p-1 rounded-xl bg-black/25 border border-white/15 backdrop-blur-md">
            <button
              type="button"
              onClick={() => setActiveTab('videos')}
              className={`inline-flex items-center gap-2 px-5 py-2.5 rounded-lg text-sm font-semibold transition-all ${
                activeTab === 'videos'
                  ? 'bg-gradient-to-r from-blue-500 to-purple-500 text-white shadow-lg'
                  : 'text-white/70 hover:text-white hover:bg-white/5'
              }`}
            >
              <Video className="w-4 h-4" />
              <span>Videos</span>
              <span className="text-xs px-1.5 py-0.5 rounded-full bg-white/15">
                {videos.length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveTab('stories');
                fetchStories();
              }}
              className={`inline-flex items-center gap-2 px-5 py-2.5 rounded-lg text-sm font-semibold transition-all ${
                activeTab === 'stories'
                  ? 'bg-gradient-to-r from-blue-500 to-purple-500 text-white shadow-lg'
                  : 'text-white/70 hover:text-white hover:bg-white/5'
              }`}
            >
              <Sparkles className="w-4 h-4" />
              <span>Stories</span>
              <span className="text-xs px-1.5 py-0.5 rounded-full bg-white/15">
                {stories.length}
              </span>
            </button>
          </div>

          {activeTab === 'stories' && (
            <AnimatedButton
              onClick={fetchStories}
              variant="ghost"
              size="sm"
              icon={<RefreshCw className={`w-4 h-4 ${storiesLoading ? 'animate-spin' : ''}`} />}
            >
              Refresh
            </AnimatedButton>
          )}
        </div>

        {/* Search Bar */}
        <div className="relative">
          <Search className="absolute left-4 top-1/2 transform -translate-y-1/2 w-5 h-5 text-white/50" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={
              activeTab === 'videos'
                ? "Search videos with AI... (e.g., 'happy moments', 'outdoor scenes')"
                : 'Search your generated stories...'
            }
            className="w-full pl-12 pr-4 py-4 rounded-xl backdrop-blur-md border transition-all duration-300 bg-white/10 border-white/20 text-white placeholder-white/50 focus:bg-white/20 focus:border-white/40"
          />
        </div>

        {/* Tab Content */}
        {activeTab === 'videos' ? (
          <>
            {error && (
              <div className="text-center py-8">
                <p className="text-red-400">Error loading videos: {error}</p>
              </div>
            )}

            {!loading && filteredVideos.length === 0 && !error && (
              <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                className="text-center py-12"
              >
                <div className="w-24 h-24 bg-white/10 rounded-full flex items-center justify-center mx-auto mb-4">
                  <Video className="w-12 h-12 text-white/50" />
                </div>
                <h3 className="text-xl font-semibold text-white mb-2">
                  {searchQuery ? 'No videos found' : 'No videos yet'}
                </h3>
                <p className="text-white/70 mb-6">
                  {searchQuery
                    ? 'Try adjusting your search terms or upload more videos'
                    : 'Upload your first video to get started with AI-powered video management'}
                </p>
                {!searchQuery && (
                  <AnimatedButton
                    onClick={() => setShowUpload(true)}
                    icon={<Plus className="w-5 h-5" />}
                  >
                    Upload Your First Video
                  </AnimatedButton>
                )}
              </motion.div>
            )}

            {uploadingVideos.size > 0 && (
              <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.4, delay: 0.1 }}
              >
                <ProcessingTimeInfo
                  stage="uploading"
                  fileSize={Array.from(uploadingVideos.values())[0]?.file.size || 0}
                  className="mb-6"
                />
              </motion.div>
            )}

            {uploadingVideos.size > 0 && (
              <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.4, delay: 0.2 }}
                className="space-y-4"
              >
                <h3 className="text-xl font-semibold text-white flex items-center space-x-2">
                  <Upload className="w-5 h-5" />
                  <span>Uploading Videos ({uploadingVideos.size})</span>
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                  {Array.from(uploadingVideos.entries()).map(([uploadId, uploadData]) => (
                    <UploadingVideoCard
                      key={uploadId}
                      title={uploadData.title}
                      progress={uploadData.progress}
                      file={uploadData.file}
                    />
                  ))}
                </div>
              </motion.div>
            )}

            {filteredVideos.length > 0 && (
              <div className="space-y-4">
                <h3 className="text-xl font-semibold text-white flex items-center space-x-2">
                  <Video className="w-5 h-5" />
                  <span>Your Videos</span>
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                  {filteredVideos.slice(0, visibleVideoCount).map((video, index) => {
                    const match = searchMatches[video.id];
                    const txMatches = match?.transcripts?.slice(0, 2) || [];
                    const tagMatches = match?.tags?.slice(0, 2) || [];

                    return (
                      <motion.div
                        key={video.id}
                        initial={{ opacity: 0, y: 20 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ duration: 0.3, delay: Math.min(index * 0.05, 0.3) }}
                        whileHover={{ y: -5 }}
                        className="space-y-2"
                      >
                        <VideoCard video={video} />
                        {searchQuery.trim() && (txMatches.length > 0 || tagMatches.length > 0) && (
                          <div className="bg-black/30 border border-white/10 rounded-xl p-3 space-y-1.5 text-xs">
                            {txMatches.map((tm, i) => {
                              const ts = formatTimestamp(tm.start);
                              return (
                                <button
                                  key={`tx-${i}`}
                                  type="button"
                                  onClick={() =>
                                    navigate(
                                      typeof tm.start === 'number'
                                        ? `/video/${video.id}?t=${Math.floor(tm.start)}`
                                        : `/video/${video.id}`
                                    )
                                  }
                                  className="w-full text-left text-white/80 hover:text-white hover:bg-white/10 rounded px-2 py-1 transition-colors"
                                >
                                  {ts && (
                                    <span className="inline-block mr-2 px-1.5 py-0.5 rounded bg-green-500/20 text-green-300 font-mono">
                                      {ts}
                                    </span>
                                  )}
                                  <span className="line-clamp-2">{tm.text}</span>
                                </button>
                              );
                            })}
                            {tagMatches.map((tg, i) => {
                              const ts = formatTimestamp(tg.timestamp);
                              return (
                                <button
                                  key={`tg-${i}`}
                                  type="button"
                                  onClick={() =>
                                    navigate(
                                      typeof tg.timestamp === 'number'
                                        ? `/video/${video.id}?t=${Math.floor(tg.timestamp)}`
                                        : `/video/${video.id}`
                                    )
                                  }
                                  className="inline-flex items-center mr-1.5 px-2 py-0.5 rounded-full bg-blue-500/20 text-blue-200 hover:bg-blue-500/30 transition-colors"
                                >
                                  #{tg.label}
                                  {ts ? ` @ ${ts}` : ''}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </motion.div>
                    );
                  })}
                </div>
                {isSearching && (
                  <p className="text-center text-sm text-white/60">
                    Searching transcripts, tags, and metadata...
                  </p>
                )}

                {filteredVideos.length > 6 && (
                  <div className="flex items-center justify-center gap-3 pt-2">
                    {visibleVideoCount < filteredVideos.length && (
                      <AnimatedButton
                        onClick={() => setVisibleVideoCount((prev) => prev + 6)}
                        variant="secondary"
                        size="sm"
                      >
                        View More ({filteredVideos.length - visibleVideoCount} remaining)
                      </AnimatedButton>
                    )}
                    {visibleVideoCount > 6 && (
                      <AnimatedButton
                        onClick={() => setVisibleVideoCount(6)}
                        variant="ghost"
                        size="sm"
                      >
                        Show Less
                      </AnimatedButton>
                    )}
                  </div>
                )}
              </div>
            )}
          </>
        ) : (
          <div className="space-y-4">
            <h3 className="text-xl font-semibold text-white flex items-center space-x-2">
              <Sparkles className="w-5 h-5 text-purple-300" />
              <span>Your Stories</span>
            </h3>

            {storiesLoading && stories.length === 0 ? (
              <div className="py-12 flex justify-center">
                <LoadingSpinner />
              </div>
            ) : filteredStories.length === 0 ? (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="bg-black/20 backdrop-blur-xl border border-white/10 rounded-2xl p-12 text-center shadow-2xl"
              >
                <div className="w-16 h-16 bg-white/10 rounded-full flex items-center justify-center mx-auto mb-4">
                  <Sparkles className="w-8 h-8 text-white/70" />
                </div>
                <h4 className="text-lg font-semibold text-white mb-2">
                  {searchQuery ? 'No matching stories' : 'No stories yet'}
                </h4>
                <p className="text-white/70 mb-6">
                  {searchQuery
                    ? 'Try adjusting your search terms'
                    : 'Generate your first AI-powered story from your videos'}
                </p>
                {!searchQuery && (
                  <AnimatedButton
                    onClick={() => setShowStoryGenerator(true)}
                    icon={<Sparkles className="w-4 h-4" />}
                  >
                    Create Story
                  </AnimatedButton>
                )}
              </motion.div>
            ) : (
              <AnimatePresence>
                <div className="grid gap-5">
                  {filteredStories.map((story, index) => (
                    <motion.div
                      key={story.id}
                      initial={{ opacity: 0, y: 16 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -16 }}
                      transition={{ delay: Math.min(index * 0.05, 0.25) }}
                      className="bg-black/25 backdrop-blur-xl border border-white/15 rounded-2xl p-6 shadow-xl hover:bg-black/35 transition-all"
                    >
                      <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 mb-4">
                        <div className="flex-1 space-y-2">
                          <div className="flex flex-wrap items-center gap-2.5 text-sm">
                            {getStatusIcon(story.status)}
                            <span className="font-medium text-white/95 capitalize">
                              {story.status}
                            </span>
                            <span className="text-white/60">{formatDate(story.createdAt)}</span>
                          </div>

                          <p className="text-white font-semibold text-lg">{story.prompt}</p>

                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`px-2.5 py-0.5 rounded-full text-xs font-medium ${
                                story.storyType === 'text'
                                  ? 'bg-blue-500/20 text-blue-200 border border-blue-400/30'
                                  : 'bg-purple-500/20 text-purple-200 border border-purple-400/30'
                              }`}
                            >
                              {story.storyType === 'text' ? 'Text Story' : 'Video Story'}
                            </span>
                            {story.title && (
                              <span className="text-sm text-white/75">• {story.title}</span>
                            )}
                          </div>

                          {story.storyType === 'video' && story.storyPlan && (
                            <p className="text-sm text-white/70">
                              {story.storyPlan.segments?.length || 0} clips • Duration:{' '}
                              {Math.round(story.estimatedDuration || story.storyPlan.totalDuration || 0)}s
                            </p>
                          )}
                          {story.storyType === 'text' && story.wordCount && (
                            <p className="text-sm text-white/70">{story.wordCount} words</p>
                          )}

                          {story.storyType === 'video' && (story.renderError || story.renderWarning) && (
                            <p className="text-xs text-red-200 bg-red-500/15 border border-red-400/30 rounded-lg px-3 py-1.5">
                              Render error: {story.renderError || story.renderWarning}
                            </p>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {story.storyType === 'text' && story.status === 'completed' && story.content && (
                            <AnimatedButton
                              onClick={() => {
                                setSelectedStory(story);
                                setIsStoryModalOpen(true);
                              }}
                              variant="ghost"
                              size="sm"
                              icon={<BookOpen className="w-4 h-4" />}
                            >
                              Read
                            </AnimatedButton>
                          )}

                          {story.storyType === 'video' &&
                            (story.storyPlan || story.videoUrl || story.generatedVideoUrl) && (
                              <AnimatedButton
                                onClick={() => {
                                  setSelectedStory(story);
                                  setIsStoryModalOpen(true);
                                }}
                                variant="ghost"
                                size="sm"
                                icon={
                                  story.isVideoGenerated &&
                                  (story.videoUrl || story.generatedVideoUrl) ? (
                                    <Play className="w-4 h-4" />
                                  ) : (
                                    <Eye className="w-4 h-4" />
                                  )
                                }
                              >
                                {story.isVideoGenerated &&
                                (story.videoUrl || story.generatedVideoUrl)
                                  ? 'Watch Video'
                                  : 'View Plan'}
                              </AnimatedButton>
                            )}

                          {story.storyType === 'video' &&
                            !story.isVideoGenerated &&
                            story.storyPlan && (
                              <AnimatedButton
                                onClick={() => handleRetryRender(story.id)}
                                disabled={retryingStoryId === story.id}
                                variant="secondary"
                                size="sm"
                                icon={
                                  <RefreshCw
                                    className={`w-4 h-4 ${
                                      retryingStoryId === story.id ? 'animate-spin' : ''
                                    }`}
                                  />
                                }
                              >
                                {retryingStoryId === story.id ? 'Rendering...' : 'Retry Rendering'}
                              </AnimatedButton>
                            )}

                          <AnimatedButton
                            onClick={() => handleDeleteStory(story.id)}
                            variant="ghost"
                            size="sm"
                            className="text-red-400 hover:text-red-300"
                          >
                            Delete
                          </AnimatedButton>
                        </div>
                      </div>

                      {story.storyVideos && story.storyVideos.length > 0 && (
                        <div className="flex items-center gap-2 overflow-x-auto pt-1">
                          {story.storyVideos.slice(0, 6).map((clip, clipIndex) => (
                            <div
                              key={clipIndex}
                              className="flex-shrink-0 w-24 h-14 bg-white/10 rounded-lg overflow-hidden border border-white/10"
                              title={clip.video?.title}
                            >
                              {clip.video?.thumbnailUrl ? (
                                <img
                                  src={clip.video.thumbnailUrl}
                                  alt={clip.video.title}
                                  className="w-full h-full object-cover"
                                />
                              ) : (
                                <div className="w-full h-full flex items-center justify-center">
                                  <Play className="w-4 h-4 text-white/50" />
                                </div>
                              )}
                            </div>
                          ))}
                          {story.storyVideos.length > 6 && (
                            <div className="flex-shrink-0 w-16 h-14 bg-white/10 rounded-lg flex items-center justify-center border border-white/10">
                              <span className="text-xs text-white/80">
                                +{story.storyVideos.length - 6}
                              </span>
                            </div>
                          )}
                        </div>
                      )}
                    </motion.div>
                  ))}
                </div>
              </AnimatePresence>
            )}
          </div>
        )}
      </motion.div>

      {/* Upload Modal */}
      {showUpload && (
        <VideoUpload
          onClose={() => setShowUpload(false)}
          onUploadComplete={() => {
            setShowUpload(false);
            fetchVideos();
          }}
        />
      )}

      {/* Story Generator Modal */}
      {showStoryGenerator && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-black/20 backdrop-blur-xl border border-white/10 rounded-2xl p-6 max-w-4xl w-full max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-2xl font-semibold text-white">AI Story Generator</h2>
              <button
                onClick={() => setShowStoryGenerator(false)}
                className="p-2 rounded-lg hover:bg-white/10 transition-colors text-white/70 hover:text-white"
              >
                ×
              </button>
            </div>
            <StoryGenerator
              showStoriesList={false}
              onStoryGenerated={() => {
                setShowStoryGenerator(false);
                setActiveTab('stories');
                fetchStories();
              }}
            />
          </div>
        </div>
      )}

      {/* Story Reader / Video Player Modal */}
      <StoryModal
        isOpen={isStoryModalOpen}
        onClose={() => {
          setIsStoryModalOpen(false);
          setSelectedStory(null);
        }}
        story={selectedStory}
      />
    </div>
  );
};

export default Homepage;
