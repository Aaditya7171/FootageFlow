import React, { createContext, useContext, useState, useCallback, useEffect, useRef, ReactNode } from 'react';
import axios from 'axios';

export interface Tag {
  id: string;
  label: string;
  confidence?: number;
  type: string;
  timestamp?: number;
}

export interface Transcript {
  id: string;
  fullText?: string;
  segments?: any[];
  transcriptions?: Record<string, any>;
  processedLanguages?: string[];
  processingStatus?: string;
  language?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface Video {
  id: string;
  title: string;
  description?: string;
  url: string;
  thumbnailUrl?: string;
  duration?: number;
  uploadDate: string;
  transcriptionStatus: string;
  visionStatus: string;
  transcript?: Transcript;
  transcriptTimestamps?: any;
  tags: Tag[];
  visionAnalysis?: any;
}

interface VideoContextType {
  videos: Video[];
  loading: boolean;
  error: string | null;
  uploadProgress: number;
  uploadingVideos: Map<string, { progress: number; title: string; file: File }>;
  fetchVideos: () => Promise<void>;
  uploadVideo: (file: File, title?: string, description?: string) => Promise<Video>;
  deleteVideo: (id: string) => Promise<void>;
  updateVideo: (id: string, updates: Partial<Video>) => Promise<Video>;
  searchVideos: (query: string) => Promise<Video[]>;
  getVideo: (id: string) => Promise<Video>;
}

const VideoContext = createContext<VideoContextType | undefined>(undefined);

const getErrorMessage = (err: unknown, fallback: string): string => {
  if (axios.isAxiosError(err)) {
    return err.response?.data?.error || err.message || fallback;
  }
  return err instanceof Error ? err.message : fallback;
};

export const VideoProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [videos, setVideos] = useState<Video[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadingVideos, setUploadingVideos] = useState<Map<string, { progress: number; title: string; file: File }>>(new Map());
  const refreshTimeoutRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (refreshTimeoutRef.current !== null) {
        window.clearTimeout(refreshTimeoutRef.current);
      }
    };
  }, []);

  const fetchVideos = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const response = await axios.get('/api/videos');

      if (response.data.success) {
        setVideos(response.data.videos || []);
      } else {
        throw new Error(response.data.error || 'Failed to fetch videos');
      }
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'Failed to fetch videos'));
      console.error('Error fetching videos:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const interval = window.setInterval(() => {
      const hasProcessingVideos = videos.some(video =>
        video.transcriptionStatus === 'processing' ||
        video.visionStatus === 'processing'
      );

      if (hasProcessingVideos && uploadingVideos.size === 0) {
        fetchVideos();
      }
    }, 120000);

    return () => window.clearInterval(interval);
  }, [videos, uploadingVideos.size, fetchVideos]);

  const uploadVideo = useCallback(async (file: File, title?: string, description?: string): Promise<Video> => {
    const uploadId = `upload_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;
    const videoTitle = title || `Video ${new Date().toLocaleDateString()}`;
    let cloudProgressTimer: ReturnType<typeof setInterval> | null = null;

    const updateProgress = (pct: number) => {
      const clamped = Math.max(0, Math.min(100, Math.round(pct)));
      setUploadProgress(clamped);
      setUploadingVideos((prev) => {
        const newMap = new Map(prev);
        const uploadData = newMap.get(uploadId);
        if (uploadData) {
          newMap.set(uploadId, { ...uploadData, progress: clamped });
        }
        return newMap;
      });
    };

    try {
      setLoading(true);
      setError(null);
      setUploadProgress(0);

      setUploadingVideos(prev => {
        const newMap = new Map(prev);
        newMap.set(uploadId, {
          progress: 0,
          title: videoTitle,
          file
        });
        return newMap;
      });

      const formData = new FormData();
      formData.append('video', file);
      if (title) formData.append('title', title);
      if (description) formData.append('description', description);

      const response = await axios.post('/api/upload', formData, {
        headers: {
          'Content-Type': 'multipart/form-data',
        },
        timeout: 600000,
        onUploadProgress: (progressEvent) => {
          if (progressEvent.total) {
            const rawPercent = (progressEvent.loaded * 100) / progressEvent.total;
            const mappedPercent = Math.round(rawPercent * 0.5);
            updateProgress(Math.min(mappedPercent, 50));

            if (rawPercent >= 100 && !cloudProgressTimer) {
              let simulated = 50;
              cloudProgressTimer = setInterval(() => {
                simulated = Math.min(95, simulated + (simulated < 75 ? 4 : simulated < 88 ? 2 : 1));
                updateProgress(simulated);
                if (simulated >= 95 && cloudProgressTimer) {
                  clearInterval(cloudProgressTimer);
                  cloudProgressTimer = null;
                }
              }, 600);
            }
          }
        },
      });

      if (cloudProgressTimer) {
        clearInterval(cloudProgressTimer);
        cloudProgressTimer = null;
      }

      const newVideo = response.data.video;

      setUploadingVideos(prev => {
        const newMap = new Map(prev);
        newMap.delete(uploadId);
        return newMap;
      });

      setVideos(prev => [newVideo, ...prev]);
      setUploadProgress(100);

      if (refreshTimeoutRef.current !== null) {
        window.clearTimeout(refreshTimeoutRef.current);
      }
      refreshTimeoutRef.current = window.setTimeout(() => {
        fetchVideos();
      }, 1000);

      return newVideo;
    } catch (err: unknown) {
      if (cloudProgressTimer) {
        clearInterval(cloudProgressTimer);
        cloudProgressTimer = null;
      }
      const errorMessage = axios.isAxiosError(err)
        ? err.response?.data?.error || 'Failed to upload video'
        : 'Failed to upload video';
      setError(errorMessage);
      setUploadProgress(0);

      setUploadingVideos(prev => {
        const newMap = new Map(prev);
        newMap.delete(uploadId);
        return newMap;
      });

      throw new Error(errorMessage);
    } finally {
      if (cloudProgressTimer) {
        clearInterval(cloudProgressTimer);
      }
      setLoading(false);
    }
  }, [fetchVideos]);

  const deleteVideo = useCallback(async (id: string) => {
    try {
      setLoading(true);
      setError(null);
      await axios.delete(`/api/videos/${id}`);
      setVideos(prev => prev.filter(video => video.id !== id));
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'Failed to delete video'));
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  const updateVideo = useCallback(async (id: string, updates: Partial<Video>): Promise<Video> => {
    try {
      setLoading(true);
      setError(null);
      const response = await axios.put(`/api/videos/${id}`, updates);
      const updatedVideo = response.data;

      setVideos(prev => prev.map(video =>
        video.id === id ? updatedVideo : video
      ));

      return updatedVideo;
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'Failed to update video'));
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  const searchVideos = useCallback(async (query: string): Promise<Video[]> => {
    try {
      setLoading(true);
      setError(null);
      const response = await axios.get(`/api/videos/search?query=${encodeURIComponent(query)}`);
      return response.data;
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'Failed to search videos'));
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  const getVideo = useCallback(async (id: string): Promise<Video> => {
    try {
      setLoading(true);
      setError(null);
      const response = await axios.get(`/api/videos/${id}`);

      if (response.data.success) {
        return response.data.video;
      } else {
        throw new Error(response.data.error || 'Failed to fetch video');
      }
    } catch (err: unknown) {
      console.error('Error fetching video:', err);
      setError(getErrorMessage(err, 'Failed to fetch video'));
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  const value: VideoContextType = {
    videos,
    loading,
    error,
    uploadProgress,
    uploadingVideos,
    fetchVideos,
    uploadVideo,
    deleteVideo,
    updateVideo,
    searchVideos,
    getVideo,
  };

  return (
    <VideoContext.Provider value={value}>
      {children}
    </VideoContext.Provider>
  );
};

export const useVideo = (): VideoContextType => {
  const context = useContext(VideoContext);
  if (context === undefined) {
    throw new Error('useVideo must be used within a VideoProvider');
  }
  return context;
};
