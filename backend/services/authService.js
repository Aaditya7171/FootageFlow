const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const validator = require('validator');
const { PrismaClient } = require('@prisma/client');
const emailService = require('./emailService');

const prisma = new PrismaClient();

const MAX_OTP_ATTEMPTS = 5;
const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
const otpAttemptTracker = new Map();

class AuthService {
  constructor() {
    this.jwtExpiry = process.env.JWT_EXPIRY || '7d';
  }

  getJwtSecret() {
    const secret = process.env.JWT_SECRET;
    if (!secret) {
      throw new Error('JWT_SECRET environment variable is not configured');
    }
    return secret;
  }

  // Generate JWT token
  generateToken(userId, expiresIn) {
    return jwt.sign(
      { userId },
      this.getJwtSecret(),
      { expiresIn: expiresIn || this.jwtExpiry }
    );
  }

  // Verify JWT token
  verifyToken(token) {
    try {
      return jwt.verify(token, this.getJwtSecret());
    } catch (error) {
      throw new Error('Invalid token');
    }
  }

  // Hash password
  async hashPassword(password) {
    const saltRounds = 12;
    return await bcrypt.hash(password, saltRounds);
  }

  // Compare password
  async comparePassword(password, hashedPassword) {
    return await bcrypt.compare(password, hashedPassword);
  }

  // Validate email
  validateEmail(email) {
    return typeof email === 'string' && validator.isEmail(email);
  }

  // Cryptographically secure 6-digit OTP
  generateOTP() {
    return crypto.randomInt(100000, 1000000).toString();
  }

  hashOTP(otp) {
    return crypto.createHash('sha256').update(String(otp)).digest('hex');
  }

  verifyHashedOTP(providedOTP, storedHash) {
    if (!providedOTP || !storedHash) return false;
    const providedHash = this.hashOTP(providedOTP);
    const a = Buffer.from(providedHash, 'utf8');
    const b = Buffer.from(String(storedHash), 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  // Find user by email
  async findUserByEmail(email) {
    try {
      return await prisma.user.findUnique({
        where: { email: email.toLowerCase() }
      });
    } catch (error) {
      console.error('Find user by email error:', error.message);
      return null;
    }
  }

  async findUserByUsername(username) {
    try {
      return await prisma.user.findUnique({
        where: { username: username.toLowerCase() }
      });
    } catch (error) {
      console.error('Find user by username error:', error.message);
      return null;
    }
  }

  // Validate password strength
  validatePassword(password) {
    const minLength = 8;
    const hasUpperCase = /[A-Z]/.test(password);
    const hasLowerCase = /[a-z]/.test(password);
    const hasNumbers = /\d/.test(password);
    const hasSpecialChar = /[!@#$%^&*(),.?":{}|<>]/.test(password);

    return {
      isValid: typeof password === 'string' && password.length >= minLength && hasUpperCase && hasLowerCase && hasNumbers,
      errors: {
        minLength: !password || password.length < minLength,
        hasUpperCase: !hasUpperCase,
        hasLowerCase: !hasLowerCase,
        hasNumbers: !hasNumbers,
        hasSpecialChar: !hasSpecialChar
      }
    };
  }

  formatPasswordError(validation) {
    const errors = [];
    if (validation.errors.minLength) errors.push('at least 8 characters');
    if (validation.errors.hasUpperCase) errors.push('one uppercase letter');
    if (validation.errors.hasLowerCase) errors.push('one lowercase letter');
    if (validation.errors.hasNumbers) errors.push('one number');
    return `Password must contain ${errors.join(', ')}`;
  }

  // Register new local user
  async register(userData) {
    const { username, email, password, confirmPassword } = userData;

    if (!username || !email || !password || !confirmPassword) {
      throw new Error('All fields are required');
    }

    if (username.length < 3) {
      throw new Error('Username must be at least 3 characters long');
    }

    if (!this.validateEmail(email)) {
      throw new Error('Please provide a valid email address');
    }

    if (password !== confirmPassword) {
      throw new Error('Passwords do not match');
    }

    const passwordValidation = this.validatePassword(password);
    if (!passwordValidation.isValid) {
      throw new Error(this.formatPasswordError(passwordValidation));
    }

    const normalizedEmail = email.toLowerCase();
    const normalizedUsername = username.toLowerCase();

    const existingUser = await prisma.user.findFirst({
      where: {
        OR: [
          { email: normalizedEmail },
          { username: normalizedUsername }
        ]
      }
    });

    if (existingUser) {
      if (existingUser.email === normalizedEmail) {
        throw new Error('Email is already registered');
      }
      if (existingUser.username === normalizedUsername) {
        throw new Error('Username is already taken');
      }
    }

    const hashedPassword = await this.hashPassword(password);

    const user = await prisma.user.create({
      data: {
        username: normalizedUsername,
        email: normalizedEmail,
        password: hashedPassword,
        provider: 'local',
        isEmailVerified: false
      }
    });

    const token = this.generateToken(user.id);

    // Send welcome email once, best effort
    emailService.sendWelcomeEmail(user.email, user.name || user.username).catch((err) => {
      console.warn('⚠️ Welcome email failed (best effort):', err.message);
    });

    return {
      success: true,
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        provider: user.provider,
        isEmailVerified: user.isEmailVerified,
        createdAt: user.createdAt
      },
      token
    };
  }

  // Login local user
  async login(credentials) {
    const { emailOrUsername, password } = credentials;

    if (!emailOrUsername || !password) {
      throw new Error('Email/username and password are required');
    }

    const identifier = emailOrUsername.toLowerCase();
    const user = await prisma.user.findFirst({
      where: {
        OR: [
          { email: identifier },
          { username: identifier }
        ]
      }
    });

    if (!user || !user.password) {
      throw new Error('Invalid credentials');
    }

    const isPasswordValid = await this.comparePassword(password, user.password);
    if (!isPasswordValid) {
      throw new Error('Invalid credentials');
    }

    const updatedUser = await prisma.user.update({
      where: { id: user.id },
      data: { lastLogin: new Date() }
    });

    const token = this.generateToken(updatedUser.id);

    return {
      success: true,
      user: {
        id: updatedUser.id,
        username: updatedUser.username,
        email: updatedUser.email,
        name: updatedUser.name,
        avatar: updatedUser.avatar,
        provider: updatedUser.provider,
        isEmailVerified: updatedUser.isEmailVerified,
        lastLogin: updatedUser.lastLogin,
        createdAt: updatedUser.createdAt
      },
      token
    };
  }

  // Get user by email
  async getUserByEmail(email) {
    return await prisma.user.findUnique({
      where: { email: email.toLowerCase() }
    });
  }

  // Get user by ID (safe projection without password/OTP fields)
  async getUserById(userId) {
    return await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        username: true,
        email: true,
        name: true,
        avatar: true,
        provider: true,
        isEmailVerified: true,
        needsPasswordSetup: true,
        lastLogin: true,
        createdAt: true
      }
    });
  }

  // Update user
  async updateUser(userId, updateData) {
    return await prisma.user.update({
      where: { id: userId },
      data: updateData
    });
  }

  // Create user (does not silently swallow DB errors; sends welcome email once, best effort)
  async createUser(userData) {
    const user = await prisma.user.create({
      data: {
        ...userData,
        email: userData.email.toLowerCase(),
        username: userData.username ? userData.username.toLowerCase() : undefined
      }
    });

    emailService.sendWelcomeEmail(user.email, user.name || user.username).catch((err) => {
      console.warn('⚠️ Welcome email failed (best effort):', err.message);
    });

    return user;
  }

  // Create or update OAuth user (Passport flow)
  async createOrUpdateOAuthUser(profile) {
    const { id: googleId, emails, displayName, photos } = profile;
    const primaryEmailObj = emails && emails[0];
    const email = primaryEmailObj?.value?.toLowerCase();
    const emailVerified = Boolean(primaryEmailObj?.verified ?? true);
    const avatar = photos && photos[0] ? photos[0].value : null;

    if (!email) {
      throw new Error('Google profile did not include an email address');
    }

    let user = await prisma.user.findUnique({ where: { googleId } });

    if (!user) {
      const existingByEmail = await prisma.user.findUnique({ where: { email } });
      if (existingByEmail) {
        if (!emailVerified) {
          throw new Error('Cannot link unverified email to an existing account');
        }
        user = await prisma.user.update({
          where: { id: existingByEmail.id },
          data: {
            googleId,
            name: displayName || existingByEmail.name,
            avatar: avatar || existingByEmail.avatar,
            isEmailVerified: true,
            lastLogin: new Date()
          }
        });
      } else {
        user = await this.createUser({
          googleId,
          email,
          name: displayName,
          avatar,
          provider: 'google',
          isEmailVerified: emailVerified,
          needsPasswordSetup: false,
          lastLogin: new Date()
        });
      }
    } else {
      user = await prisma.user.update({
        where: { id: user.id },
        data: {
          name: displayName || user.name,
          avatar: avatar || user.avatar,
          lastLogin: new Date()
        }
      });
    }

    return user;
  }

  // Change password (works for local accounts and OAuth accounts that have set a password)
  async changePassword(userId, passwords) {
    const { currentPassword, newPassword, confirmNewPassword } = passwords;

    if (!currentPassword || !newPassword || !confirmNewPassword) {
      throw new Error('All password fields are required');
    }

    if (newPassword !== confirmNewPassword) {
      throw new Error('New passwords do not match');
    }

    const passwordValidation = this.validatePassword(newPassword);
    if (!passwordValidation.isValid) {
      throw new Error(this.formatPasswordError(passwordValidation));
    }

    const user = await prisma.user.findUnique({
      where: { id: userId }
    });

    if (!user || !user.password) {
      throw new Error('No local password is set for this account');
    }

    const isCurrentPasswordValid = await this.comparePassword(currentPassword, user.password);
    if (!isCurrentPasswordValid) {
      throw new Error('Current password is incorrect');
    }

    const hashedNewPassword = await this.hashPassword(newPassword);

    await prisma.user.update({
      where: { id: userId },
      data: { password: hashedNewPassword }
    });

    return { success: true, message: 'Password changed successfully' };
  }

  // Setup password for OAuth users
  async setupPassword(userId, password) {
    const passwordValidation = this.validatePassword(password);
    if (!passwordValidation.isValid) {
      throw new Error(this.formatPasswordError(passwordValidation));
    }

    const hashedPassword = await this.hashPassword(password);

    const updatedUser = await prisma.user.update({
      where: { id: userId },
      data: {
        password: hashedPassword,
        needsPasswordSetup: false
      }
    });

    return {
      success: true,
      message: 'Password setup successfully',
      user: {
        id: updatedUser.id,
        name: updatedUser.name,
        email: updatedUser.email,
        needsPasswordSetup: false
      }
    };
  }

  // Send password reset OTP (for Prisma password accounts)
  async sendPasswordResetOTP(email) {
    if (!this.validateEmail(email)) {
      throw new Error('Please provide a valid email address');
    }

    const normalizedEmail = email.toLowerCase();
    const user = await this.getUserByEmail(normalizedEmail);

    // Avoid leaking whether an account exists for unknown emails
    if (!user) {
      return {
        success: true,
        message: 'If an account exists with this email, a password reset code has been sent.'
      };
    }

    // Firebase-authenticated password users must reset through Firebase Auth
    if (user.provider === 'firebase-email' || user.provider === 'firebase-google') {
      return {
        success: true,
        provider: 'firebase',
        message: 'This account uses Firebase authentication. Please use Firebase password reset.'
      };
    }

    const otp = this.generateOTP();
    const otpHash = this.hashOTP(otp);
    const otpExpiry = new Date(Date.now() + OTP_TTL_MS);

    await prisma.user.update({
      where: { id: user.id },
      data: {
        resetOTP: otpHash,
        resetOTPExpiry: otpExpiry
      }
    });

    otpAttemptTracker.set(normalizedEmail, { count: 0, expiresAt: otpExpiry.getTime() });

    await emailService.sendPasswordResetOTP(normalizedEmail, user.name || user.username, otp);

    return {
      success: true,
      provider: 'local',
      message: 'If an account exists with this email, a password reset code has been sent.'
    };
  }

  assertOTPAttemptsRemaining(normalizedEmail) {
    const entry = otpAttemptTracker.get(normalizedEmail);
    if (entry && Date.now() < entry.expiresAt && entry.count >= MAX_OTP_ATTEMPTS) {
      throw new Error('Too many invalid attempts. Please request a new OTP.');
    }
  }

  recordFailedOTPAttempt(normalizedEmail) {
    const existing = otpAttemptTracker.get(normalizedEmail);
    if (!existing || Date.now() >= existing.expiresAt) {
      otpAttemptTracker.set(normalizedEmail, { count: 1, expiresAt: Date.now() + OTP_TTL_MS });
    } else {
      existing.count += 1;
    }
  }

  // Verify reset OTP without resetting password
  async verifyResetOTP(email, otp) {
    if (!email || !otp) {
      throw new Error('Email and OTP are required');
    }

    if (!this.validateEmail(email)) {
      throw new Error('Please provide a valid email address');
    }

    const normalizedEmail = email.toLowerCase();
    this.assertOTPAttemptsRemaining(normalizedEmail);

    const user = await prisma.user.findUnique({
      where: { email: normalizedEmail }
    });

    if (!user || !user.resetOTP) {
      this.recordFailedOTPAttempt(normalizedEmail);
      throw new Error('Invalid or expired OTP');
    }

    if (!user.resetOTPExpiry || new Date() > user.resetOTPExpiry) {
      await prisma.user.update({
        where: { id: user.id },
        data: { resetOTP: null, resetOTPExpiry: null }
      });
      throw new Error('OTP has expired. Please request a new one');
    }

    if (!this.verifyHashedOTP(otp, user.resetOTP)) {
      this.recordFailedOTPAttempt(normalizedEmail);
      throw new Error('Invalid or expired OTP');
    }

    return {
      success: true,
      message: 'OTP verified successfully'
    };
  }

  // Reset password with single-use hashed OTP
  async resetPasswordWithOTP(data) {
    const { email, otp, newPassword, confirmPassword } = data;

    if (!email || !otp || !newPassword) {
      throw new Error('Email, OTP, and new password are required');
    }

    if (confirmPassword !== undefined && newPassword !== confirmPassword) {
      throw new Error('Passwords do not match');
    }

    if (!/^\d{6}$/.test(String(otp))) {
      throw new Error('Please provide a valid 6-digit OTP');
    }

    const passwordValidation = this.validatePassword(newPassword);
    if (!passwordValidation.isValid) {
      throw new Error(this.formatPasswordError(passwordValidation));
    }

    // Re-verify OTP and enforce expiry & attempt limits
    await this.verifyResetOTP(email, otp);

    const normalizedEmail = email.toLowerCase();
    const hashedPassword = await this.hashPassword(newPassword);

    await prisma.user.update({
      where: { email: normalizedEmail },
      data: {
        password: hashedPassword,
        resetOTP: null,
        resetOTPExpiry: null,
        needsPasswordSetup: false
      }
    });

    otpAttemptTracker.delete(normalizedEmail);

    return {
      success: true,
      message: 'Password reset successfully'
    };
  }

  // Update user profile
  async updateUserProfile(userId, profileData) {
    const { displayName, email, username, avatar } = profileData;

    if (email && !this.validateEmail(email)) {
      throw new Error('Please provide a valid email address');
    }

    if (email) {
      const existingUser = await prisma.user.findFirst({
        where: {
          email: email.toLowerCase(),
          NOT: { id: userId }
        }
      });

      if (existingUser) {
        throw new Error('Email is already taken by another user');
      }
    }

    if (username) {
      const existingUser = await prisma.user.findFirst({
        where: {
          username: username.toLowerCase(),
          NOT: { id: userId }
        }
      });

      if (existingUser) {
        throw new Error('Username is already taken');
      }
    }

    const updatedUser = await prisma.user.update({
      where: { id: userId },
      data: {
        name: displayName,
        email: email ? email.toLowerCase() : undefined,
        username: username ? username.toLowerCase() : undefined,
        avatar: avatar
      }
    });

    return {
      success: true,
      message: 'Profile updated successfully',
      user: {
        id: updatedUser.id,
        name: updatedUser.name,
        email: updatedUser.email,
        username: updatedUser.username,
        avatar: updatedUser.avatar,
        provider: updatedUser.provider,
        isEmailVerified: updatedUser.isEmailVerified,
        needsPasswordSetup: updatedUser.needsPasswordSetup
      }
    };
  }

  // Delete user account and all associated data (single implementation)
  async deleteUserAccount(userId) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: {
        videos: { select: { id: true } },
        stories: { select: { id: true } }
      }
    });

    if (!user) {
      throw new Error('User not found');
    }

    await prisma.user.delete({
      where: { id: userId }
    });

    console.log(`🗑️ User account deleted: ${userId} (${user.videos.length} videos, ${user.stories.length} stories)`);

    return {
      success: true,
      message: 'Account deleted successfully'
    };
  }
}

module.exports = new AuthService();
