const express = require('express');
const { authenticateToken } = require('../auth');
const prisma = require('../services/prisma');
const authService = require('../services/authService');
const emailService = require('../services/emailService');

const router = express.Router();

router.post('/', authenticateToken, async (req, res) => {
  try {
    const { rating, message } = req.body;
    const numericRating = Math.round(Number(rating));
    if (!Number.isFinite(numericRating) || numericRating < 1 || numericRating > 10) {
      return res.status(400).json({
        success: false,
        error: 'Rating must be between 1 and 10'
      });
    }

    const user = await authService.getUserById(req.user.userId);
    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'User not found'
      });
    }

    const safeMessage = typeof message === 'string' ? message.trim().slice(0, 1000) : '';
    const displayName = user.name || user.username || 'Anonymous';

    let feedbackRecord = null;
    try {
      feedbackRecord = await prisma.feedback.create({
        data: {
          userId: user.id,
          name: displayName,
          email: user.email,
          rating: numericRating,
          message: safeMessage || null,
        }
      });
    } catch (dbError) {
      console.error('Failed to persist feedback in DB:', dbError.message);
      throw new Error('Could not save feedback right now. Please try again.');
    }

    let emailDelivered = false;
    try {
      const mailResult = await emailService.sendRatingEmail(
        user.email,
        displayName,
        numericRating,
        safeMessage
      );
      emailDelivered = Boolean(mailResult?.success);
    } catch (mailError) {
      console.warn('Feedback email delivery failed (saved to DB):', mailError.message);
    }

    console.log(
      `⭐ Feedback saved (${feedbackRecord.id}) from ${user.email} (${numericRating}/10, emailDelivered=${emailDelivered})`
    );

    res.status(201).json({
      success: true,
      id: feedbackRecord.id,
      emailDelivered,
      message: 'Thank you for your feedback!'
    });
  } catch (error) {
    console.error('Rating submission failed:', error.message);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to submit feedback'
    });
  }
});

module.exports = router;
