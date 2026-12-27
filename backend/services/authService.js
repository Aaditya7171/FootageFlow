const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const validator = require('validator');
const prisma = require('./prisma');
const emailService = require('./emailService');

const MAX_OTP_ATTEMPTS = 5;
const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
const otpAttemptTracker = new Map();

const pruneExpiredOTPAttempts = () => {
  const now = Date.now();
  for (const [email, entry] of otpAttemptTracker.entries()) {
    if (now >= entry.expiresAt) {
      otpAttemptTracker.delete(email);
    }
  }
};

class AuthService {
  async hashPassword(password) {
    const saltRounds = 12;
    return await bcrypt.hash(password, saltRounds);
  }

  async comparePassword(password, hashedPassword) {
    return await bcrypt.compare(password, hashedPassword);
  }

  validateEmail(email) {
    return typeof email === 'string' && validator.isEmail(email);
  }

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

  validatePassword(password) {
    const minLength = 8;
    const hasUpperCase = /[A-Z]/.test(password);
    const hasLowerCase = /[a-z]/.test(password);
    const hasNumbers = /\d/.test(password);

    return {
      isValid: typeof password === 'string' && password.length >= minLength && hasUpperCase && hasLowerCase && hasNumbers,
      errors: {
        minLength: !password || password.length < minLength,
        hasUpperCase: !hasUpperCase,
        hasLowerCase: !hasLowerCase,
        hasNumbers: !hasNumbers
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

  assertValidPassword(password) {
    const validation = this.validatePassword(password);
    if (!validation.isValid) {
      throw new Error(this.formatPasswordError(validation));
    }
  }

  async getUserByEmail(email) {
    return await prisma.user.findUnique({
      where: { email: email.toLowerCase() }
    });
  }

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

  async updateUser(userId, updateData) {
    return await prisma.user.update({
      where: { id: userId },
      data: updateData
    });
  }

  async createUser(userData) {
    const user = await prisma.user.create({
      data: {
        ...userData,
        email: userData.email.toLowerCase(),
        username: userData.username ? userData.username.toLowerCase() : undefined
      }
    });

    emailService.sendWelcomeEmail(user.email, user.name || user.username).catch((err) => {
      console.warn('Welcome email failed (best effort):', err.message);
    });

    return user;
  }

  async changePassword(userId, passwords) {
    const { currentPassword, newPassword, confirmNewPassword } = passwords;

    if (!currentPassword || !newPassword || !confirmNewPassword) {
      throw new Error('All password fields are required');
    }

    if (newPassword !== confirmNewPassword) {
      throw new Error('New passwords do not match');
    }

    this.assertValidPassword(newPassword);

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

  async setupPassword(userId, password) {
    this.assertValidPassword(password);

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

  async sendPasswordResetOTP(email) {
    if (!this.validateEmail(email)) {
      throw new Error('Please provide a valid email address');
    }

    const normalizedEmail = email.toLowerCase();
    const user = await this.getUserByEmail(normalizedEmail);

    if (!user) {
      return {
        success: true,
        message: 'If an account exists with this email, a password reset code has been sent.'
      };
    }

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

    pruneExpiredOTPAttempts();
    otpAttemptTracker.set(normalizedEmail, { count: 0, expiresAt: otpExpiry.getTime() });

    await emailService.sendPasswordResetOTP(normalizedEmail, user.name || user.username, otp);

    return {
      success: true,
      provider: 'local',
      message: 'If an account exists with this email, a password reset code has been sent.'
    };
  }

  assertOTPAttemptsRemaining(normalizedEmail) {
    pruneExpiredOTPAttempts();
    const entry = otpAttemptTracker.get(normalizedEmail);
    if (entry && entry.count >= MAX_OTP_ATTEMPTS) {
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

    this.assertValidPassword(newPassword);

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

  async deleteUserAccount(userId) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        _count: {
          select: {
            videos: true,
            stories: true
          }
        }
      }
    });

    if (!user) {
      throw new Error('User not found');
    }

    await prisma.user.delete({
      where: { id: userId }
    });

    console.log(`User account deleted: ${userId} (${user._count.videos} videos, ${user._count.stories} stories)`);

    return {
      success: true,
      message: 'Account deleted successfully'
    };
  }
}

module.exports = new AuthService();
