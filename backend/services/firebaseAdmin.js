const admin = require('firebase-admin');

let isConfigured = false;

const hasValidServiceAccount = () => {
  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const privateKey = process.env.FIREBASE_PRIVATE_KEY;

  return Boolean(
    projectId &&
    clientEmail &&
    privateKey &&
    !privateKey.includes('YOUR_PRIVATE_KEY_HERE') &&
    !privateKey.includes('YOUR_KEY_HERE')
  );
};

// Initialize Firebase Admin SDK only when full credentials are provided
if (!admin.apps.length && hasValidServiceAccount()) {
  try {
    admin.initializeApp({
      credential: admin.credential.cert({
        projectId: process.env.FIREBASE_PROJECT_ID,
        clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
        privateKey: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n'),
      }),
      projectId: process.env.FIREBASE_PROJECT_ID,
    });
    isConfigured = true;
    console.log('🔥 Firebase Admin initialized with service account');
  } catch (error) {
    console.error('❌ Firebase Admin initialization failed:', error.message);
    isConfigured = false;
  }
} else if (admin.apps.length) {
  isConfigured = hasValidServiceAccount();
} else {
  console.warn('⚠️ Firebase Admin credentials incomplete. Set FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY.');
}

class FirebaseAdminService {
  isReady() {
    return isConfigured && admin.apps.length > 0;
  }

  getAuth() {
    if (!this.isReady()) {
      throw new Error('Firebase authentication not configured. Please check server configuration.');
    }
    return admin.auth();
  }

  // Verify Firebase ID token
  async verifyIdToken(idToken) {
    try {
      const auth = this.getAuth();
      const decodedToken = await auth.verifyIdToken(idToken);

      return {
        uid: decodedToken.uid,
        email: decodedToken.email,
        name: decodedToken.name,
        picture: decodedToken.picture,
        emailVerified: Boolean(decodedToken.email_verified),
        provider: decodedToken.firebase?.sign_in_provider || 'firebase'
      };
    } catch (error) {
      if (error.message.includes('Firebase authentication not configured')) {
        throw error;
      }

      console.error('❌ Error verifying Firebase ID token:', error.code || error.message);

      if (error.code === 'auth/project-not-found') {
        throw new Error('Firebase project not found. Please check project configuration.');
      } else if (error.code === 'auth/invalid-credential') {
        throw new Error('Invalid Firebase credentials. Please check service account configuration.');
      } else if (error.code === 'auth/id-token-expired') {
        throw new Error('Invalid Firebase token: token expired. Please sign in again.');
      } else if (error.code === 'auth/id-token-revoked') {
        throw new Error('Invalid Firebase token: token revoked. Please sign in again.');
      } else if (error.code === 'auth/argument-error') {
        throw new Error('Invalid Firebase token: malformed token. Please try signing in again.');
      } else if (error.message.includes('credential')) {
        throw new Error('Firebase authentication not configured. Please check server configuration.');
      } else if (error.message.includes('network')) {
        throw new Error('Network error connecting to Firebase. Please try again.');
      }

      throw new Error('Invalid Firebase token. Please try signing in again.');
    }
  }

  // Get user by UID
  async getUserByUid(uid) {
    try {
      const userRecord = await this.getAuth().getUser(uid);
      return {
        uid: userRecord.uid,
        email: userRecord.email,
        name: userRecord.displayName,
        picture: userRecord.photoURL,
        emailVerified: userRecord.emailVerified,
        provider: userRecord.providerData[0]?.providerId || 'firebase'
      };
    } catch (error) {
      console.error('Error getting user by UID:', error.message);
      throw new Error('User not found');
    }
  }

  // Create custom token (if needed)
  async createCustomToken(uid, additionalClaims = {}) {
    try {
      return await this.getAuth().createCustomToken(uid, additionalClaims);
    } catch (error) {
      console.error('Error creating custom token:', error.message);
      throw new Error('Failed to create custom token');
    }
  }
}

module.exports = new FirebaseAdminService();
