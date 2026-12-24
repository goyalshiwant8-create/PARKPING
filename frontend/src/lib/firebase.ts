import { getApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  createUserWithEmailAndPassword,
  getAuth,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  type Auth,
} from 'firebase/auth';

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY?.trim() || '',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN?.trim() || '',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID?.trim() || '',
  appId: import.meta.env.VITE_FIREBASE_APP_ID?.trim() || '',
};

export const isFirebaseConfigured = Boolean(
  firebaseConfig.apiKey &&
    firebaseConfig.authDomain &&
    firebaseConfig.projectId &&
    firebaseConfig.appId,
);

let cachedAuth: Auth | null = null;

function getFirebaseAuth(): Auth {
  if (!isFirebaseConfigured) {
    throw new Error(
      'Firebase is not configured yet. Add VITE_FIREBASE_* keys to frontend/.env and restart the dev server.',
    );
  }
  if (cachedAuth) return cachedAuth;
  const app: FirebaseApp = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
  cachedAuth = getAuth(app);
  return cachedAuth;
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function noCurrentFirebaseUserError(): Error {
  return Object.assign(
    new Error('Please log in again to resend the verification email.'),
    { code: 'auth/no-current-user' },
  );
}

export interface EmailPasswordSignInResult {
  verified: boolean;
  idToken: string | null;
}

/**
 * Signs in with Firebase Email + Password.
 * If the email is verified, returns a fresh Firebase ID token for
 * POST /api/auth/firebase-login. If not verified, keeps the Firebase session
 * so the UI can resend verification or poll for verification.
 */
export async function signInWithEmailPassword(
  email: string,
  password: string,
): Promise<EmailPasswordSignInResult> {
  const auth = getFirebaseAuth();
  const credential = await signInWithEmailAndPassword(auth, normalizeEmail(email), password);
  const user = credential.user;
  await user.reload();

  if (!auth.currentUser || !user.emailVerified) {
    return { verified: false, idToken: null };
  }

  // Keep the auth.currentUser.getIdToken() flow so the backend receives a
  // fresh verified Firebase ID token.
  const idToken = await auth.currentUser.getIdToken(true);
  return { verified: true, idToken };
}

/** Creates a Firebase Email + Password account and sends its verification email. */
export async function createEmailPasswordAccount(email: string, password: string): Promise<void> {
  const auth = getFirebaseAuth();
  const credential = await createUserWithEmailAndPassword(
    auth,
    normalizeEmail(email),
    password,
  );
  if (!credential.user.emailVerified) {
    await sendEmailVerification(credential.user);
  }
}

/** Resends the verification email for the currently signed-in unverified user. */
export async function resendVerificationEmail(): Promise<void> {
  const auth = getFirebaseAuth();
  const user = auth.currentUser;
  if (!user) throw noCurrentFirebaseUserError();
  await sendEmailVerification(user);
}

/** Sends a Firebase password reset email. */
export async function sendPasswordReset(email: string): Promise<void> {
  const auth = getFirebaseAuth();
  await sendPasswordResetEmail(auth, normalizeEmail(email));
}

/**
 * Reloads the pending Firebase user and returns a fresh ID token once the
 * email is verified, or null if verification has not completed yet.
 */
export async function getVerifiedEmailIdToken(): Promise<string | null> {
  const auth = getFirebaseAuth();
  const user = auth.currentUser;
  if (!user) return null;

  await user.reload();
  if (!auth.currentUser || !user.emailVerified) return null;

  // Keep the auth.currentUser.getIdToken() flow for POST /api/auth/firebase-login.
  return auth.currentUser.getIdToken(true);
}

/** Clears the temporary Firebase session after ParkPing login completes. */
export async function clearFirebaseSession(): Promise<void> {
  if (!isFirebaseConfigured) return;
  try {
    await firebaseSignOut(getFirebaseAuth());
  } catch {
    /* ParkPing session does not depend on Firebase sign-out succeeding. */
  }
}
