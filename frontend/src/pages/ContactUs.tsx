import React, { useState } from 'react';
import { motion } from 'framer-motion';
import {
  Mail,
  Star,
  Send,
  CheckCircle,
  AlertCircle,
  MessageSquare,
  ExternalLink,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import AnimatedButton from '../components/AnimatedButton';
import axios from 'axios';
import { API_BASE_URL } from '../config/api';

const RATING_LABELS: Record<number, string> = {
  1: 'Poor',
  2: 'Needs work',
  3: 'Below average',
  4: 'Fair',
  5: 'Okay',
  6: 'Good',
  7: 'Very good',
  8: 'Great',
  9: 'Awesome',
  10: 'Love it!',
};

const ContactUs: React.FC = () => {
  const { user } = useAuth();
  const [rating, setRating] = useState(0);
  const [hoveredRating, setHoveredRating] = useState(0);
  const [message, setMessage] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitMessage, setSubmitMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const activeRating = hoveredRating || rating;

  const handleSubmitFeedback = async (e: React.FormEvent) => {
    e.preventDefault();

    if (rating === 0) {
      setSubmitMessage({ type: 'error', text: 'Please select a rating before submitting.' });
      return;
    }

    setIsSubmitting(true);
    setSubmitMessage(null);

    try {
      const response = await axios.post(`${API_BASE_URL}/api/auth/submit-rating`, {
        rating,
        message: message.trim().slice(0, 1000),
      });

      if (response.data?.success) {
        setSubmitMessage({
          type: 'success',
          text: 'Thank you for your feedback! It has been saved.',
        });
        setRating(0);
        setMessage('');
      } else {
        throw new Error(response.data?.error || 'Failed to send feedback');
      }
    } catch (error: any) {
      setSubmitMessage({
        type: 'error',
        text: error?.response?.data?.error || 'Failed to send feedback. Please try again.',
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const getStarColor = (starNumber: number, current: number) => {
    if (starNumber > current) {
      return 'bg-white/10 border-white/15 text-white/50 hover:bg-white/15 hover:text-white/80';
    }
    if (current <= 4) {
      return 'bg-gradient-to-br from-rose-500 to-amber-500 border-rose-400/60 text-white shadow-md shadow-rose-900/30';
    }
    if (current <= 7) {
      return 'bg-gradient-to-br from-amber-500 to-yellow-400 border-amber-300/60 text-slate-950 shadow-md shadow-amber-900/30';
    }
    return 'bg-gradient-to-br from-emerald-500 to-teal-400 border-emerald-300/60 text-white shadow-md shadow-emerald-900/30';
  };

  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 py-4 space-y-5">
      {/* Header */}
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        className="text-center space-y-1.5"
      >
        <h1 className="text-2xl sm:text-3xl font-bold text-white tracking-tight">
          Contact &amp; Feedback
        </h1>
        <p className="text-white/70 text-sm sm:text-base">
          Share your thoughts, rate your experience, or report an issue.
        </p>
      </motion.div>

      {/* Elevated Feedback Form Card */}
      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.05 }}
        className="relative overflow-hidden bg-black/30 backdrop-blur-xl border border-white/15 rounded-2xl p-5 sm:p-8 shadow-2xl"
      >
        {/* Subtle top accent bar */}
        <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-blue-500 via-purple-500 to-emerald-400" />

        <div className="flex items-center gap-3.5 mb-6">
          <div className="w-11 h-11 bg-gradient-to-br from-blue-500 to-purple-600 rounded-xl flex items-center justify-center shadow-lg shadow-blue-900/40 shrink-0">
            <MessageSquare className="w-5 h-5 text-white" />
          </div>
          <div>
            <h2 className="text-xl font-semibold text-white">Send Feedback</h2>
            <p className="text-white/65 text-xs sm:text-sm">
              Every message is stored directly so we can keep improving FootageFlow.
            </p>
          </div>
        </div>

        {/* Status Banner */}
        {submitMessage && (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            className={`mb-5 p-3.5 rounded-xl border flex items-center gap-2.5 text-sm ${
              submitMessage.type === 'success'
                ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-100'
                : 'bg-red-500/20 border-red-400/40 text-red-100'
            }`}
          >
            {submitMessage.type === 'success' ? (
              <CheckCircle className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{submitMessage.text}</span>
          </motion.div>
        )}

        <form onSubmit={handleSubmitFeedback} className="space-y-6">
          {/* Account Info */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-medium uppercase tracking-wider text-white/60 mb-1.5">
                Name
              </label>
              <input
                type="text"
                value={user?.name || user?.username || 'Anonymous'}
                disabled
                className="w-full px-3.5 py-2.5 rounded-xl border bg-white/[0.04] border-white/10 text-white/80 text-sm cursor-not-allowed"
              />
            </div>
            <div>
              <label className="block text-xs font-medium uppercase tracking-wider text-white/60 mb-1.5">
                Email
              </label>
              <input
                type="email"
                value={user?.email || 'Not logged in'}
                disabled
                className="w-full px-3.5 py-2.5 rounded-xl border bg-white/[0.04] border-white/10 text-white/80 text-sm cursor-not-allowed"
              />
            </div>
          </div>

          {/* 1-10 Rating */}
          <div>
            <div className="flex items-center justify-between mb-2.5">
              <label className="text-xs font-medium uppercase tracking-wider text-white/75">
                Rating <span className="text-red-400">*</span>
              </label>
              <span className="text-xs font-semibold text-white/90">
                {activeRating > 0
                  ? `${activeRating}/10 — ${RATING_LABELS[activeRating] || ''}`
                  : 'Tap a star to rate'}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((star) => {
                const isActive = star <= activeRating;
                return (
                  <motion.button
                    key={star}
                    type="button"
                    onClick={() => setRating(star)}
                    onMouseEnter={() => setHoveredRating(star)}
                    onMouseLeave={() => setHoveredRating(0)}
                    aria-label={`Rate ${star} out of 10`}
                    className={`w-9 h-9 rounded-xl border flex items-center justify-center transition-all duration-150 ${getStarColor(
                      star,
                      activeRating
                    )}`}
                    whileHover={{ scale: 1.08 }}
                    whileTap={{ scale: 0.94 }}
                  >
                    <Star className="w-4 h-4" fill={isActive ? 'currentColor' : 'none'} />
                  </motion.button>
                );
              })}
            </div>
          </div>

          {/* Message */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-medium uppercase tracking-wider text-white/75">
                Message <span className="text-white/45 normal-case">(Optional)</span>
              </label>
              <span className="text-xs text-white/50">{message.length}/1000</span>
            </div>
            <textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              rows={5}
              maxLength={1000}
              className="w-full px-4 py-3 rounded-xl border transition-all duration-200 bg-white/[0.06] border-white/15 text-white text-sm placeholder-white/45 focus:bg-white/10 focus:border-blue-400/60 outline-none resize-none leading-relaxed"
              placeholder="Tell us what you liked, what could be better, or any bugs you ran into..."
            />
          </div>

          {/* Submit */}
          <AnimatedButton
            type="submit"
            loading={isSubmitting}
            disabled={rating === 0 || isSubmitting}
            icon={<Send className="w-4 h-4" />}
            className="w-full py-3"
          >
            {isSubmitting ? 'Saving feedback...' : 'Send Feedback'}
          </AnimatedButton>
        </form>
      </motion.div>

      {/* Compact Direct Email Strip */}
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.1 }}
        className="bg-black/25 backdrop-blur-xl border border-white/12 rounded-2xl px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
      >
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 bg-blue-500/20 border border-blue-400/30 rounded-lg flex items-center justify-center shrink-0">
            <Mail className="w-4 h-4 text-blue-300" />
          </div>
          <div>
            <p className="text-xs text-white/60">Prefer email?</p>
            <p className="text-sm font-mono text-blue-200">footageflow01@gmail.com</p>
          </div>
        </div>
        <a
          href="mailto:footageflow01@gmail.com?subject=FootageFlow%20Feedback"
          className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-white/10 border border-white/15 text-white text-xs font-medium hover:bg-white/20 transition-colors"
        >
          <span>Open Email Client</span>
          <ExternalLink className="w-3.5 h-3.5" />
        </a>
      </motion.div>
    </div>
  );
};

export default ContactUs;
