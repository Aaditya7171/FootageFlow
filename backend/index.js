const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');

// earlier: dotenv.config() ran after importing prisma/mediaUtils -> now: load env first
dotenv.config();

const prisma = require('./services/prisma');
const { recoverStaleJobs, checkMediaBinaries } = require('./services/mediaUtils');

const app = express();
const PORT = process.env.PORT || 5175;
const isProduction = process.env.NODE_ENV === 'production';

if (!process.env.JWT_SECRET) {
  if (isProduction) {
    console.error('FATAL: JWT_SECRET environment variable is required in production.');
    process.exit(1);
  }
  console.warn('JWT_SECRET not set; authentication tokens cannot be signed or verified.');
}

const buildAllowedOrigins = () => {
  const origins = new Set();

  const addOrigin = (value) => {
    if (!value) return;
    const trimmed = value.trim().replace(/\/+$/, '');
    if (trimmed) origins.add(trimmed);
  };

  if (process.env.FRONTEND_URL) {
    process.env.FRONTEND_URL.split(',').forEach(addOrigin);
  }
  if (process.env.ALLOWED_ORIGINS) {
    process.env.ALLOWED_ORIGINS.split(',').forEach(addOrigin);
  }

  if (!isProduction) {
    addOrigin('http://localhost:5173');
    addOrigin('http://localhost:5174');
    addOrigin('http://127.0.0.1:5173');
    addOrigin('http://127.0.0.1:5174');
  }

  return origins;
};

const allowedOrigins = buildAllowedOrigins();
console.log('Allowed CORS origins:', Array.from(allowedOrigins));

app.use(cors({
  origin: function (origin, callback) {
    if (!origin) return callback(null, true);

    const normalizedOrigin = origin.replace(/\/+$/, '');
    if (allowedOrigins.has(normalizedOrigin)) {
      return callback(null, true);
    }

    console.warn('CORS blocked origin:', origin);
    return callback(null, false);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'],
  allowedHeaders: [
    'Content-Type',
    'Authorization',
    'X-Requested-With',
    'Accept',
    'Origin'
  ],
  exposedHeaders: ['Content-Range', 'X-Content-Range'],
  optionsSuccessStatus: 204,
  preflightContinue: false
}));

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

app.use((req, res, next) => {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  res.setHeader('Cross-Origin-Embedder-Policy', 'unsafe-none');

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '1; mode=block');

  next();
});

if (isProduction) {
  app.set('trust proxy', 1);
}

app.use('/api/auth', require('./routes/auth'));
app.use('/api/feedback', require('./routes/feedback'));
app.use('/api/videos', require('./routes/videos'));
app.use('/api/upload', require('./routes/upload'));
app.use('/api/ai', require('./routes/ai'));
app.use('/api/stories', require('./routes/stories'));
app.use('/api/transcription', require('./routes/transcription'));

app.get('/health', (req, res) => {
  res.json({
    status: 'OK',
    timestamp: new Date().toISOString(),
    environment: process.env.NODE_ENV || 'development'
  });
});

app.get('/api/health', (req, res) => {
  res.json({
    status: 'OK',
    timestamp: new Date().toISOString(),
    environment: process.env.NODE_ENV || 'development',
    services: {
      database: process.env.DATABASE_URL ? 'configured' : 'not configured',
      firebase: (process.env.FIREBASE_PROJECT_ID && process.env.FIREBASE_CLIENT_EMAIL && process.env.FIREBASE_PRIVATE_KEY)
        ? 'configured'
        : 'not configured',
      auth: process.env.JWT_SECRET ? 'enabled' : 'missing_secret'
    }
  });
});

app.get('/api/health/db', async (req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: 'OK', database: 'connected', timestamp: new Date().toISOString() });
  } catch (error) {
    console.error('Database readiness check failed:', error.message);
    res.status(503).json({ status: 'ERROR', database: 'disconnected', timestamp: new Date().toISOString() });
  }
});


app.use((err, req, res, next) => {
  console.error('Error:', err);
  res.status(500).json({
    error: 'Internal server error',
    message: process.env.NODE_ENV === 'development' ? err.message : 'Something went wrong'
  });
});

app.use('*', (req, res) => {
  res.status(404).json({ error: 'Route not found' });
});

const shutdown = async () => {
  console.log('Shutting down gracefully...');
  await prisma.$disconnect();
  process.exit(0);
};

// earlier: only handled SIGINT -> now: also handles SIGTERM (Render/Docker)
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
  console.log(`Environment: ${process.env.NODE_ENV || 'development'}`);
  console.log(`Frontend URL: ${process.env.FRONTEND_URL || 'http://localhost:5173'}`);

  recoverStaleJobs().catch(() => { });

  checkMediaBinaries()
    .then(({ ffmpeg, ffprobe }) => {
      console.log(`FFmpeg: ${ffmpeg.available ? ffmpeg.version : 'MISSING'}`);
      console.log(`ffprobe: ${ffprobe.available ? ffprobe.version : 'MISSING'}`);
    })
    .catch(() => { });
});

module.exports = app;
