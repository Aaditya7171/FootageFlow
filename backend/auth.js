const jwt = require('jsonwebtoken');

const getJwtSecret = () => {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET environment variable is not configured');
  }
  return secret;
};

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

module.exports = {
  generateToken,
  verifyToken,
  authenticateToken
};
