const axios = require('axios');

class EmailService {
  constructor() {
    this.emailjsConfig = {
      serviceId: process.env.EMAILJS_SERVICE_ID || '',
      defaultTemplateId: process.env.EMAILJS_TEMPLATE_ID || '',
      welcomeTemplateId: process.env.EMAILJS_WELCOME_TEMPLATE_ID || process.env.EMAILJS_TEMPLATE_ID || '',
      otpTemplateId: process.env.EMAILJS_OTP_TEMPLATE_ID || process.env.EMAILJS_TEMPLATE_ID || '',
      feedbackTemplateId: process.env.EMAILJS_FEEDBACK_TEMPLATE_ID || process.env.EMAILJS_TEMPLATE_ID || '',
      publicKey: process.env.EMAILJS_PUBLIC_KEY || '',
      privateKey: process.env.EMAILJS_PRIVATE_KEY || '',
    };

    this.sendGridApiKey = process.env.SENDGRID_API_KEY || '';
    this.fromEmail = process.env.EMAIL_FROM || 'noreply@footageflow.local';
    this.feedbackEmail = process.env.FEEDBACK_EMAIL || '';

    if (this.sendGridApiKey) {
      console.log('✅ Email service initialized with SendGrid');
    } else if (this.hasEmailJSConfig()) {
      console.log('✅ Email service initialized with EmailJS');
    } else {
      console.log('ℹ️ Email delivery is not configured. Optional mail features will be skipped.');
    }
  }

  hasEmailJSConfig() {
    return Boolean(
      this.emailjsConfig.serviceId &&
      this.emailjsConfig.publicKey
    );
  }

  isConfigured() {
    return Boolean(this.sendGridApiKey || this.hasEmailJSConfig());
  }

  async sendViaEmailJS(templateId, templateParams) {
    if (!this.hasEmailJSConfig() || !templateId) {
      return { sent: false, reason: 'EmailJS not configured' };
    }

    const payload = {
      service_id: this.emailjsConfig.serviceId,
      template_id: templateId,
      user_id: this.emailjsConfig.publicKey,
      template_params: templateParams,
    };

    if (this.emailjsConfig.privateKey) {
      payload.accessToken = this.emailjsConfig.privateKey;
    }

    await axios.post('https://api.emailjs.com/api/v1.0/email/send', payload, {
      timeout: 10000,
    });

    return { sent: true, provider: 'emailjs' };
  }

  async sendViaSendGrid({ to, subject, text, html }) {
    if (!this.sendGridApiKey) {
      return { sent: false, reason: 'SendGrid not configured' };
    }

    await axios.post(
      'https://api.sendgrid.com/v3/mail/send',
      {
        personalizations: [{ to: [{ email: to }] }],
        from: { email: this.fromEmail, name: 'FootageFlow' },
        subject,
        content: [
          { type: 'text/plain', value: text },
          ...(html ? [{ type: 'text/html', value: html }] : []),
        ],
      },
      {
        headers: {
          Authorization: `Bearer ${this.sendGridApiKey}`,
          'Content-Type': 'application/json',
        },
        timeout: 10000,
      }
    );

    return { sent: true, provider: 'sendgrid' };
  }

  /**
   * Send welcome email to new user (best effort)
   */
  async sendWelcomeEmail(userEmail, userName) {
    if (!this.isConfigured()) {
      console.log('ℹ️ Skipping welcome email: no mail provider configured');
      return { success: false, skipped: true };
    }

    const displayName = userName || 'Creator';

    if (this.sendGridApiKey) {
      await this.sendViaSendGrid({
        to: userEmail,
        subject: 'Welcome to FootageFlow',
        text: `Hi ${displayName},\n\nWelcome to FootageFlow! You can now upload footage, search moments, and generate stories.`,
      });
      return { success: true, provider: 'sendgrid' };
    }

    const result = await this.sendViaEmailJS(this.emailjsConfig.welcomeTemplateId, {
      to_email: userEmail,
      user_name: displayName,
      subject: 'Welcome to FootageFlow',
      message: [
        `Hi ${displayName},`,
        '',
        'Thanks for joining FootageFlow! Your workspace is ready.',
        '',
        'Here is what you can do right away:',
        '• Upload videos and get automatic AI transcripts and tags',
        '• Search spoken phrases and jump directly to exact timestamps',
        '• Generate text and edited multi-video stories from your footage',
        '',
        'Hit the button below to jump into your dashboard.',
      ].join('\n'),
      from_name: 'FootageFlow Team',
      reply_to: this.fromEmail,
    });

    return { success: result.sent, skipped: !result.sent, provider: result.provider };
  }

  /**
   * Send password reset OTP email (requires a real mail provider)
   */
  async sendPasswordResetOTP(userEmail, userName, otpCode) {
    if (!this.isConfigured()) {
      throw new Error('Email delivery is not configured on the server. Please contact support to reset your password.');
    }

    const displayName = userName || 'User';

    if (this.sendGridApiKey) {
      await this.sendViaSendGrid({
        to: userEmail,
        subject: 'FootageFlow Password Reset Code',
        text: `Hi ${displayName},\n\nYour password reset verification code is: ${otpCode}\n\nThis code expires in 10 minutes. If you did not request this, you can ignore this email.`,
      });
      return { success: true, provider: 'sendgrid' };
    }

    const result = await this.sendViaEmailJS(this.emailjsConfig.otpTemplateId, {
      to_email: userEmail,
      user_name: displayName,
      otp_code: otpCode,
      subject: 'FootageFlow Password Reset Code',
      message: `Hi ${displayName},\n\nYour password reset verification code is: ${otpCode}\n\nThis code expires in 10 minutes.`,
      from_name: 'FootageFlow Team',
      reply_to: this.fromEmail,
    });

    if (!result.sent) {
      throw new Error('Email delivery template is not configured for password resets.');
    }

    return { success: true, provider: 'emailjs' };
  }

  // Backward-compatible alias
  async sendOTPEmail(userEmail, userName, otpCode) {
    return this.sendPasswordResetOTP(userEmail, userName, otpCode);
  }

  /**
   * Send rating/feedback email to FootageFlow team (best effort)
   */
  async sendRatingEmail(userEmail, userName, rating, message) {
    if (!this.isConfigured() || !this.feedbackEmail) {
      return { success: false, skipped: true };
    }

    const safeRating = Math.max(0, Math.min(10, Math.round(Number(rating) || 0)));
    const ratingStars = '⭐'.repeat(safeRating) + '☆'.repeat(10 - safeRating);
    const currentDate = new Date().toISOString();

    if (this.sendGridApiKey) {
      await this.sendViaSendGrid({
        to: this.feedbackEmail,
        subject: `FootageFlow Rating: ${rating}/5`,
        text: `From: ${userName || 'Anonymous'} (${userEmail})\nRating: ${ratingStars} (${rating}/5)\nMessage: ${message || 'No additional message provided'}\nDate: ${currentDate}`,
      });
      return { success: true, provider: 'sendgrid' };
    }

    const result = await this.sendViaEmailJS(this.emailjsConfig.feedbackTemplateId, {
      to_email: this.feedbackEmail,
      email: this.feedbackEmail,
      user_email: userEmail,
      user_name: userName || 'Anonymous',
      rating,
      rating_stars: ratingStars,
      subject: `FootageFlow Feedback: ${rating}/10`,
      message: [
        `From: ${userName || 'Anonymous'} (${userEmail})`,
        `Rating: ${rating}/10`,
        '',
        message || 'No additional message provided.',
        '',
        `Submitted at: ${currentDate}`,
      ].join('\n'),
      date: currentDate,
      from_name: 'Team-FootageFlow',
      reply_to: userEmail,
    });

    return { success: result.sent, skipped: !result.sent, provider: result.provider };
  }
}

module.exports = new EmailService();
