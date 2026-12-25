const express = require('express');
const passport = require('passport');
const { generateToken, authenticateToken } = require('../auth');
const prisma = require('../services/prisma');
const authService = require('../services/authService');
const firebaseAdmin = require('../services/firebaseAdmin');
const emailService = require('../services/emailService');

const router = express.Router();

const getFrontendUrl = () => {
  return (process.env.FRONTEND_URL || 'http://localhost:5173').split(',')[0].trim().replace(/\/+$/, '');
};

// Map Firebase sign_in_provider to app provider name
const mapFirebaseProvider = (signInProvider) => {
  if (signInProvider === 'google.com') return 'firebase-google';
  if (signInProvider === 'password') return 'firebase-email';
  return signInProvider ? `firebase-${signInProvider.replace(/[^a-z0-9]/gi, '')}` : 'firebase';
};

// Legacy Passport Google OAuth login
router.get('/google', passport.authenticate('google', {
  scope: ['profile', 'email']
}));

// Legacy Passport Google OAuth callback
router.get('/google/callback', (req, res, next) => {
  const frontendUrl = getFrontendUrl();
  passport.authenticate('google', {
    failureRedirect: `${frontendUrl}/login?error=auth_failed`,
    session: false
  })(req, res, next);
}, (req, res) => {
  const frontendUrl = getFrontendUrl();
  try {
    const token = generateToken(req.user, '1h');
    const needsPasswordSetup = req.user.needsPasswordSetup ? '&needsPasswordSetup=true' : '';
    res.redirect(`${frontendUrl}/auth/callback?token=${encodeURIComponent(token)}${needsPasswordSetup}`);
  } catch (error) {
    console.error('Error in auth callback:', error.message);
    res.redirect(`${frontendUrl}/login?error=token_generation_failed`);
  }
});

// Firebase Authentication (handles both Google and Email/Password sign-in tokens)
router.post('/firebase/google', async (req, res) => {
  try {
    const { idToken } = req.body;

    if (!idToken) {
      return res.status(400).json({
        success: false,
        error: 'Firebase ID token is required'
      });
    }

    const firebaseUser = await firebaseAdmin.verifyIdToken(idToken);

    if (!firebaseUser.email) {
      return res.status(400).json({
        success: false,
        error: 'Authenticated Firebase account must have an email address'
      });
    }

    const normalizedEmail = firebaseUser.email.toLowerCase();
    const incomingProvider = mapFirebaseProvider(firebaseUser.provider);
    const isGoogleSignIn = incomingProvider === 'firebase-google';

    let user = await authService.getUserByEmail(normalizedEmail);
    let isNewUser = false;

    if (user) {
      // Prevent unsafe email-only linking across different providers when email is unverified
      const isDifferentProvider = user.provider !== incomingProvider;
      if (isDifferentProvider && !firebaseUser.emailVerified) {
        return res.status(403).json({
          success: false,
          error: 'Please verify your email address before linking this sign-in method to your existing account.',
          code: 'EMAIL_NOT_VERIFIED'
        });
      }

      // Preserve existing user ID and avoid clobbering existing provider/password flags
      const updateData = {
        name: firebaseUser.name || user.name,
        avatar: firebaseUser.picture || user.avatar,
        lastLogin: new Date()
      };
      if (firebaseUser.emailVerified && !user.isEmailVerified) {
        updateData.isEmailVerified = true;
      }

      user = await authService.updateUser(user.id, updateData);
    } else {
      isNewUser = true;
      user = await authService.createUser({
        email: normalizedEmail,
        name: firebaseUser.name || normalizedEmail.split('@')[0],
        avatar: firebaseUser.picture || null,
        provider: incomingProvider,
        isEmailVerified: firebaseUser.emailVerified,
        needsPasswordSetup: isGoogleSignIn ? false : false,
        lastLogin: new Date()
      });
    }

    const token = generateToken(user);

    res.json({
      success: true,
      isNewUser,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        username: user.username,
        avatar: user.avatar,
        provider: user.provider,
        isEmailVerified: user.isEmailVerified,
        needsPasswordSetup: Boolean(user.needsPasswordSetup)
      },
      token,
      needsPasswordSetup: Boolean(user.needsPasswordSetup)
    });
  } catch (error) {
    console.error('❌ Firebase authentication failed:', error.message);

    if (error.message.includes('Firebase authentication not configured')) {
      return res.status(503).json({
        success: false,
        error: 'Firebase authentication not configured. Please check server configuration.',
        code: 'FIREBASE_NOT_CONFIGURED'
      });
    }

    if (error.message.includes('Invalid Firebase token')) {
      return res.status(401).json({
        success: false,
        error: 'Invalid or expired authentication token. Please try signing in again.',
        code: 'INVALID_TOKEN'
      });
    }

    res.status(500).json({
      success: false,
      error: 'Authentication failed',
      code: 'AUTH_FAILED'
    });
  }
});

// Firebase Email/Password Registration
router.post('/firebase/register', async (req, res) => {
  try {
    const { idToken, username } = req.body;

    if (!idToken) {
      return res.status(400).json({
        success: false,
        error: 'Firebase ID token is required'
      });
    }

    const firebaseUser = await firebaseAdmin.verifyIdToken(idToken);

    if (!firebaseUser.email) {
      return res.status(400).json({
        success: false,
        error: 'Authenticated Firebase account must have an email address'
      });
    }

    const normalizedEmail = firebaseUser.email.toLowerCase();
    const existingByEmail = await authService.getUserByEmail(normalizedEmail);
    if (existingByEmail) {
      return res.status(409).json({
        success: false,
        error: 'User already exists with this email'
      });
    }

    const trimmedUsername = typeof username === 'string' ? username.trim().toLowerCase() : '';
    if (trimmedUsername) {
      if (trimmedUsername.length < 3) {
        return res.status(400).json({
          success: false,
          error: 'Username must be at least 3 characters long'
        });
      }
      const existingByUsername = await authService.findUserByUsername(trimmedUsername);
      if (existingByUsername) {
        return res.status(409).json({
          success: false,
          error: 'Username is already taken'
        });
      }
    }

    const user = await authService.createUser({
      email: normalizedEmail,
      name: firebaseUser.name || trimmedUsername || normalizedEmail.split('@')[0],
      username: trimmedUsername || undefined,
      provider: mapFirebaseProvider(firebaseUser.provider),
      isEmailVerified: firebaseUser.emailVerified,
      needsPasswordSetup: false,
      lastLogin: new Date()
    });

    const token = generateToken(user);

    res.status(201).json({
      success: true,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        username: user.username,
        avatar: user.avatar,
        provider: user.provider,
        isEmailVerified: user.isEmailVerified,
        needsPasswordSetup: false
      },
      token,
      needsPasswordSetup: false
    });
  } catch (error) {
    console.error('❌ Firebase email/password registration failed:', error.message);

    if (error.message.includes('Firebase authentication not configured')) {
      return res.status(503).json({
        success: false,
        error: 'Firebase authentication not configured. Please check server configuration.',
        code: 'FIREBASE_NOT_CONFIGURED'
      });
    }

    if (error.message.includes('Invalid Firebase token')) {
      return res.status(401).json({
        success: false,
        error: 'Invalid or expired authentication token. Please try again.',
        code: 'INVALID_TOKEN'
      });
    }

    res.status(400).json({
      success: false,
      error: error.message || 'Registration failed'
    });
  }
});

// Logout
router.post('/logout', (req, res) => {
  if (typeof req.logout === 'function') {
    req.logout((err) => {
      if (err) {
        return res.status(500).json({ error: 'Logout failed' });
      }
      return res.json({ message: 'Logged out successfully' });
    });
    return;
  }
  res.json({ message: 'Logged out successfully' });
});

// Register new local user
router.post('/register', async (req, res) => {
  try {
    const result = await authService.register(req.body);
    res.status(201).json({
      success: true,
      message: 'Account created successfully',
      user: result.user,
      token: result.token
    });
  } catch (error) {
    console.error('❌ Registration failed:', error.message);
    res.status(400).json({
      success: false,
      error: error.message
    });
  }
});

// Login local user
router.post('/login', async (req, res) => {
  try {
    const result = await authService.login(req.body);
    res.json({
      success: true,
      message: 'Login successful',
      user: result.user,
      token: result.token
    });
  } catch (error) {
    console.error('❌ Login failed:', error.message);
    res.status(401).json({
      success: false,
      error: error.message
    });
  }
});

// Change password (fixed req.user.userId bug)
router.post('/change-password', authenticateToken, async (req, res) => {
  try {
    const result = await authService.changePassword(req.user.userId, req.body);
    res.json(result);
  } catch (error) {
    console.error('❌ Password change failed:', error.message);
    res.status(400).json({
      success: false,
      error: error.message
    });
  }
});

// Setup password for OAuth users
router.post('/setup-password', authenticateToken, async (req, res) => {
  try {
    const result = await authService.setupPassword(req.user.userId, req.body.password);
    res.json(result);
  } catch (error) {
    console.error('❌ Password setup failed:', error.message);
    res.status(400).json({
      success: false,
      error: error.message
    });
  }
});

// Forgot password - send OTP (or advise Firebase reset)
router.post('/forgot-password', async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) {
      return res.status(400).json({
        success: false,
        error: 'Email is required'
      });
    }
    const result = await authService.sendPasswordResetOTP(email);
    res.json(result);
  } catch (error) {
    console.error('❌ Forgot password failed:', error.message);
    res.status(400).json({
      success: false,
      error: error.message
    });
  }
});

// Verify OTP without resetting password
router.post('/verify-reset-otp', async (req, res) => {
  try {
    const result = await authService.verifyResetOTP(req.body.email, req.body.otp);
    res.json(result);
  } catch (error) {
    console.error('❌ OTP verification failed:', error.message);
    res.status(400).json({
      success: false,
      error: error.message
    });
  }
});

// Reset password with OTP (single authoritative path)
const handleResetPasswordWithOTP = async (req, res) => {
  try {
    const result = await authService.resetPasswordWithOTP(req.body);
    res.json(result);
  } catch (error) {
    console.error('❌ Password reset failed:', error.message);
    res.status(400).json({
      success: false,
      error: error.message
    });
  }
};

router.post('/reset-password-with-otp', handleResetPasswordWithOTP);
router.post('/reset-password', handleResetPasswordWithOTP);

// Check username availability
router.get('/check-username/:username', async (req, res) => {
  try {
    const { username } = req.params;
    if (!username || username.length < 3) {
      return res.json({
        available: false,
        message: 'Username must be at least 3 characters long'
      });
    }

    const existingUser = await authService.findUserByUsername(username);
    res.json({
      available: !existingUser,
      message: existingUser ? 'Username is already taken' : 'Username is available'
    });
  } catch (error) {
    console.error('Error checking username:', error.message);
    res.status(500).json({
      available: false,
      message: 'Error checking username availability'
    });
  }
});

// Check email availability
router.get('/check-email/:email', async (req, res) => {
  try {
    const { email } = req.params;
    if (!authService.validateEmail(email)) {
      return res.json({
        available: false,
        message: 'Please provide a valid email address'
      });
    }

    const existingUser = await authService.findUserByEmail(email);
    res.json({
      available: !existingUser,
      message: existingUser ? 'Email is already registered' : 'Email is available'
    });
  } catch (error) {
    console.error('Error checking email:', error.message);
    res.status(500).json({
      available: false,
      message: 'Error checking email availability'
    });
  }
});

// Update profile
router.put('/update-profile', authenticateToken, async (req, res) => {
  try {
    const result = await authService.updateUserProfile(req.user.userId, req.body);
    res.json(result);
  } catch (error) {
    console.error('❌ Profile update failed:', error.message);
    res.status(400).json({
      success: false,
      error: error.message
    });
  }
});

// Delete account (single handler)
router.delete('/delete-account', authenticateToken, async (req, res) => {
  try {
    const result = await authService.deleteUserAccount(req.user.userId);
    res.json(result);
  } catch (error) {
    console.error('❌ Account deletion failed:', error.message);
    res.status(400).json({
      success: false,
      error: error.message
    });
  }
});

// Logout from all devices
router.post('/logout-all', authenticateToken, async (req, res) => {
  res.json({
    success: true,
    message: 'Logged out from all devices'
  });
});

// Get current user info
router.get('/me', authenticateToken, async (req, res) => {
  try {
    const user = await authService.getUserById(req.user.userId);
    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'User not found'
      });
    }

    res.json({
      success: true,
      user
    });
  } catch (error) {
    console.error('❌ Get user info failed:', error.message);
    res.status(400).json({
      success: false,
      error: error.message
    });
  }
});

// Submit Rating / Feedback (persisted in PostgreSQL `feedback` table, 1-10 scale)
router.post('/submit-rating', authenticateToken, async (req, res) => {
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
      console.error('⚠️ Failed to persist feedback in DB:', dbError.message);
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
      console.warn('⚠️ Feedback email delivery failed (saved to DB):', mailError.message);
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
    console.error('❌ Rating submission failed:', error.message);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to submit feedback'
    });
  }
});

module.exports = router;
