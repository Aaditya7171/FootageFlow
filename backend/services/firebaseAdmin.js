const admin = require('firebase-admin');

// Initialize Firebase Admin SDK
if (!admin.apps.length) {
  try {
    console.log('🔧 Initializing Firebase Admin...');
    console.log('   Project ID:', process.env.FIREBASE_PROJECT_ID || 'footageflow-151b6');
    console.log('   Client Email:', process.env.FIREBASE_CLIENT_EMAIL ? 'Set' : 'Missing');
    console.log('   Private Key:', process.env.FIREBASE_PRIVATE_KEY ? 'Set' : 'Missing');

    // Check if we have proper Firebase credentials
    const hasValidCredentials =
      process.env.FIREBASE_PRIVATE_KEY &&
      process.env.FIREBASE_CLIENT_EMAIL &&
      process.env.FIREBASE_PROJECT_ID &&
      !process.env.FIREBASE_PRIVATE_KEY.includes('YOUR_PRIVATE_KEY_HERE');

    if (hasValidCredentials) {
      // Use service account credentials
      admin.initializeApp({
        credential: admin.credential.cert({
          projectId: process.env.FIREBASE_PROJECT_ID,
          clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
          privateKey: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n'),
        }),
        projectId: process.env.FIREBASE_PROJECT_ID,
      });
      console.log('🔥 Firebase Admin initialized with service account');

      // Test the connection
      admin.auth().createCustomToken('test-connection')
        .then(() => {
          console.log('✅ Firebase Admin connection test successful');
        })
        .catch((error) => {
          console.error('❌ Firebase Admin connection test failed:', error.message);
        });

    } else {
      console.log('⚠️ Firebase credentials incomplete, initializing with limited functionality');
      // Fallback: Initialize without credentials (limited functionality)
      admin.initializeApp({
        projectId: process.env.FIREBASE_PROJECT_ID || 'footageflow-151b6',
      });
      console.log('⚠️ Firebase Admin initialized without credentials (limited functionality)');
    }
  } catch (error) {
    console.error('❌ Firebase Admin initialization failed:', error.message);
    console.error('   Error details:', error);

    // Initialize with minimal config as fallback
    try {
      admin.initializeApp({
        projectId: process.env.FIREBASE_PROJECT_ID || 'footageflow-151b6',
      });
      console.log('🔄 Firebase Admin initialized with minimal config as fallback');
    } catch (fallbackError) {
      console.error('❌ Even fallback initialization failed:', fallbackError.message);
    }
  }
}

class FirebaseAdminService {
  constructor() {
    this.auth = admin.auth();
  }

  // Verify Firebase ID token
  async verifyIdToken(idToken) {
    try {
      console.log('🔍 Attempting to verify Firebase ID token...');
      console.log('   Token length:', idToken ? idToken.length : 'null');

      const decodedToken = await this.auth.verifyIdToken(idToken);
      console.log('✅ Firebase ID token verified successfully');
      console.log('   User UID:', decodedToken.uid);
      console.log('   User Email:', decodedToken.email);

      return {
        uid: decodedToken.uid,
        email: decodedToken.email,
        name: decodedToken.name,
        picture: decodedToken.picture,
        emailVerified: decodedToken.email_verified,
        provider: decodedToken.firebase.sign_in_provider
      };
    } catch (error) {
      console.error('❌ Error verifying Firebase ID token:', error.message);
      console.error('   Error code:', error.code);
      console.error('   Error details:', error);

      // Provide specific error messages based on error type
      if (error.code === 'auth/project-not-found') {
        throw new Error('Firebase project not found. Please check project configuration.');
      } else if (error.code === 'auth/invalid-credential') {
        throw new Error('Invalid Firebase credentials. Please check service account configuration.');
      } else if (error.code === 'auth/argument-error') {
        throw new Error('Invalid ID token format. Please try signing in again.');
      } else if (error.message.includes('credential')) {
        throw new Error('Firebase authentication not configured. Please check server configuration.');
      } else if (error.message.includes('network')) {
        throw new Error('Network error connecting to Firebase. Please try again.');
      }

      throw new Error(`Firebase token verification failed: ${error.message}`);
    }
  }

  // Get user by UID
  async getUserByUid(uid) {
    try {
      const userRecord = await this.auth.getUser(uid);
      return {
        uid: userRecord.uid,
        email: userRecord.email,
        name: userRecord.displayName,
        picture: userRecord.photoURL,
        emailVerified: userRecord.emailVerified,
        provider: userRecord.providerData[0]?.providerId || 'firebase'
      };
    } catch (error) {
      console.error('Error getting user by UID:', error);
      throw new Error('User not found');
    }
  }

  // Create custom token (if needed)
  async createCustomToken(uid, additionalClaims = {}) {
    try {
      return await this.auth.createCustomToken(uid, additionalClaims);
    } catch (error) {
      console.error('Error creating custom token:', error);
      throw new Error('Failed to create custom token');
    }
  }
}

module.exports = new FirebaseAdminService();
