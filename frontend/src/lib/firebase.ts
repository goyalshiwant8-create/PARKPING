import { getApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  isSignInWithEmailLink,
  sendSignInLinkToEmail,
  signInWithEmailLink,
  signOut as firebaseSignOut,
  type Auth,
} from 'firebase/auth';

const EMAIL_STORAGE_KEY = 'parkping_email_for_signin';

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

export function getStoredSignInEmail(): string | null {
  try {
    return window.localStorage.getItem(EMAIL_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function clearStoredSignInEmail(): void {
  try {
    window.localStorage.removeItem(EMAIL_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

export function checkIsEmailSignInLink(url: string): boolean {
  if (!isFirebaseConfigured) return false;
  try {
    return isSignInWithEmailLink(getFirebaseAuth(), url);
  } catch {
    return false;
  }
}

export async function sendEmailSignInLink(
  email: string,
  handoffCode?: string | null,
): Promise<void> {
  const auth = getFirebaseAuth();
  const normalized = email.trim().toLowerCase();
  const continueUrl = new URL(`${window.location.origin}/login`);
  if (handoffCode) {
    continueUrl.searchParams.set('handoff', handoffCode);
  }
  const actionCodeSettings = {
    url: continueUrl.toString(),
    handleCodeInApp: true,
  };
  await sendSignInLinkToEmail(auth, normalized, actionCodeSettings);
  try {
    window.localStorage.setItem(EMAIL_STORAGE_KEY, normalized);
  } catch {
    /* ignore storage errors */
  }
}

export function extractHandoffCode(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    const direct = parsed.searchParams.get('handoff');
    if (direct) return direct;
    const nested = parsed.searchParams.get('continueUrl');
    if (nested) {
      const inner = new URL(nested);
      return inner.searchParams.get('handoff');
    }
  } catch {
    /* ignore malformed URLs */
  }
  return null;
}

export function normalizeEmailSignInUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  try {
    const parsed = new URL(trimmed);
    const oobCode = parsed.searchParams.get('oobCode');
    const mode = parsed.searchParams.get('mode');
    if (oobCode) {
      const target = new URL(`${window.location.origin}/login`);
      target.searchParams.set('mode', mode || 'signIn');
      target.searchParams.set('oobCode', oobCode);
      const apiKey = parsed.searchParams.get('apiKey') || firebaseConfig.apiKey;
      if (apiKey) target.searchParams.set('apiKey', apiKey);
      const handoff = extractHandoffCode(trimmed);
      if (handoff) target.searchParams.set('handoff', handoff);
      return target.toString();
    }
  } catch {
    /* fall through and let Firebase validate */
  }
  return trimmed;
}

export async function completeEmailSignInLink(
  email: string,
  url: string,
): Promise<string> {
  const auth = getFirebaseAuth();
  const normalized = email.trim().toLowerCase();
  const credential = await signInWithEmailLink(
    auth,
    normalized,
    normalizeEmailSignInUrl(url),
  );
  clearStoredSignInEmail();
  const idToken = await credential.user.getIdToken(true);
  // ParkPing manages its own session cookie/JWT, so clear the temporary Firebase session after getting the verified ID token.
  firebaseSignOut(auth).catch(() => {});
  return idToken;
}
