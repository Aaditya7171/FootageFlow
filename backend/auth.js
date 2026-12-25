const GoogleStrategy = require('passport-google-oauth20').Strategy;
const jwt = require('jsonwebtoken');
const { PrismaClient } = require('@prisma/client');
const authService = require('./services/authService');

const prisma = new PrismaClient();

const getJwtSecret = () => {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET environment variable is not configured');
  }
  return secret;
};

module.exports = (passport) => {
  // Only initialize Google OAuth if credentials are available (legacy fallback flow)
  if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
    const callbackURL = process.env.GOOGLE_CALLBACK_URL || '/api/auth/google/callback';
    passport.use(
      new GoogleStrategy(
        {
          clientID: process.env.GOOGLE_CLIENT_ID,
          clientSecret: process.env.GOOGLE_CLIENT_SECRET,
          callbackURL,
        },
        async (accessToken, refreshToken, profile, done) => {
          try {
            const user = await authService.createOrUpdateOAuthUser(profile);
            return done(null, user);
          } catch (error) {
            console.error('Error in Google OAuth strategy:', error.message);
            return done(error, null);
          }
        }
      )
    );
  } else {
    console.log('ℹ️  Google OAuth credentials not set. Using Firebase authentication.');
  }

  passport.serializeUser((user, done) => {
    done(null, user.id);
  });

  passport.deserializeUser(async (id, done) => {
    try {
      const user = await prisma.user.findUnique({
        where: { id }
      });
      done(null, user);
    } catch (error) {
      done(error, null);
    }
  });
};

// JWT utility functions
const generateToken = (userOrPayload, expiresIn) => {
  const secret = getJwtSecret();
  const payload = userOrPayload && userOrPayload.id
    ? {
        userId: userOrPayload.id,
        email: userOrPayload.email,
        name: userOrPayload.name
      }
    : userOrPayload;

  return jwt.sign(payload, secret, {
    expiresIn: expiresIn || process.env.JWT_EXPIRY || '7d'
  });
};

const verifyToken = (token) => {
  try {
    return jwt.verify(token, getJwtSecret());
  } catch (error) {
    return null;
  }
};

// Middleware to protect routes
const authenticateToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1]; // Bearer TOKEN

  if (!token) {
    return res.status(401).json({ error: 'Access token required' });
  }

  const decoded = verifyToken(token);
  if (!decoded || !decoded.userId) {
    return res.status(403).json({ error: 'Invalid or expired token' });
  }

  req.user = decoded;
  next();
};

module.exports.generateToken = generateToken;
module.exports.verifyToken = verifyToken;
module.exports.authenticateToken = authenticateToken;
