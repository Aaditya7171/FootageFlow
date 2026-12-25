import emailjs from '@emailjs/browser';

// Public-only browser EmailJS configuration (never put private keys in frontend code)
const EMAILJS_CONFIG = {
  serviceId: import.meta.env.VITE_EMAILJS_SERVICE_ID || '',
  publicKey: import.meta.env.VITE_EMAILJS_PUBLIC_KEY || '',
  feedbackRecipient: import.meta.env.VITE_FEEDBACK_EMAIL || '',
  templates: {
    feedback: import.meta.env.VITE_EMAILJS_FEEDBACK_TEMPLATE_ID || '',
    welcome: import.meta.env.VITE_EMAILJS_WELCOME_TEMPLATE_ID || '',
    otp: import.meta.env.VITE_EMAILJS_OTP_TEMPLATE_ID || '',
  },
};

const isConfigured = Boolean(EMAILJS_CONFIG.serviceId && EMAILJS_CONFIG.publicKey);
if (isConfigured) {
  emailjs.init(EMAILJS_CONFIG.publicKey);
}

interface EmailTemplateParams {
  to_email?: string;
  to_name?: string;
  from_name: string;
  [key: string]: any;
}

class EmailService {
  private serviceId = EMAILJS_CONFIG.serviceId;

  isReady(): boolean {
    return isConfigured;
  }

  async sendPasswordResetOTP(email: string, name: string, otp: string): Promise<boolean> {
    if (!isConfigured || !EMAILJS_CONFIG.templates.otp) {
      console.warn('EmailJS OTP template is not configured.');
      return false;
    }

    try {
      const templateParams: EmailTemplateParams = {
        to_email: email,
        to_name: name || 'User',
        from_name: 'FootageFlow Team',
        otp_code: otp,
        user_name: name || 'User',
      };

      await emailjs.send(this.serviceId, EMAILJS_CONFIG.templates.otp, templateParams);
      return true;
    } catch (error) {
      console.error('❌ Failed to send password reset OTP:', error);
      return false;
    }
  }

  async sendWelcomeEmail(email: string, name: string): Promise<boolean> {
    if (!isConfigured || !EMAILJS_CONFIG.templates.welcome) {
      return false;
    }

    try {
      const templateParams: EmailTemplateParams = {
        to_email: email,
        to_name: name || 'User',
        from_name: 'FootageFlow Team',
        user_name: name || 'User',
      };

      await emailjs.send(this.serviceId, EMAILJS_CONFIG.templates.welcome, templateParams);
      return true;
    } catch (error) {
      console.error('❌ Failed to send welcome email:', error);
      return false;
    }
  }

  async sendFeedback(userEmail: string, userName: string, rating: number, message: string): Promise<boolean> {
    if (!isConfigured || !EMAILJS_CONFIG.templates.feedback || !EMAILJS_CONFIG.feedbackRecipient) {
      console.warn('EmailJS feedback template is not configured.');
      return false;
    }

    try {
      const templateParams: EmailTemplateParams = {
        to_email: EMAILJS_CONFIG.feedbackRecipient,
        to_name: 'FootageFlow Team',
        user_email: userEmail,
        user_name: userName || 'Anonymous',
        rating: rating.toString(),
        message: message || 'No additional feedback provided',
        from_name: 'Team-FootageFlow',
      };

      await emailjs.send(this.serviceId, EMAILJS_CONFIG.templates.feedback, templateParams);
      return true;
    } catch (error) {
      console.error('❌ Failed to send feedback:', error);
      return false;
    }
  }
}

const emailService = new EmailService();
export default emailService;
