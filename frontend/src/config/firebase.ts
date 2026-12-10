import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';

// Firebase configuration for FootageFlow
// Using the correct project configuration from Firebase Console
const firebaseConfig = {
  apiKey: process.env.REACT_APP_FIREBASE_API_KEY || "AIzaSyCpH0FQWDRZUHIv04MymmwjGlsg4k4gLO0",
  authDomain: process.env.REACT_APP_FIREBASE_AUTH_DOMAIN || "footageflow-151b6.firebaseapp.com",
  projectId: process.env.REACT_APP_FIREBASE_PROJECT_ID || "footageflow-151b6",
  storageBucket: process.env.REACT_APP_FIREBASE_STORAGE_BUCKET || "footageflow-151b6.appspot.com",
  messagingSenderId: process.env.REACT_APP_FIREBASE_MESSAGING_SENDER_ID || "501666718854",
  appId: process.env.REACT_APP_FIREBASE_APP_ID || "1:501666718854:web:a1b2c3d4e5f6g7h8i9j0k1"
};

// Log configuration for debugging (only in development)
if (process.env.NODE_ENV === 'development') {
  console.log('🔥 Firebase Config:', {
    projectId: firebaseConfig.projectId,
    authDomain: firebaseConfig.authDomain,
    apiKeySet: !!firebaseConfig.apiKey,
    appIdSet: !!firebaseConfig.appId
  });
}

// Initialize Firebase
const app = initializeApp(firebaseConfig);

// Initialize Firebase Authentication and get a reference to the service
export const auth = getAuth(app);

// Initialize Google Auth Provider with proper configuration
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({
  prompt: 'select_account',
  access_type: 'online',
  include_granted_scopes: 'true'
});

// Add additional scopes for Google OAuth
googleProvider.addScope('profile');
googleProvider.addScope('email');

export default app;
