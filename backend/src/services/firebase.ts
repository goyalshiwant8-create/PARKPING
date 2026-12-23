import { cert, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import type { AppConfig } from '../config.js';

let cachedApp: App | null = null;
let cachedProjectId: string | null = null;

export function isFirebaseAdminConfigured(config: AppConfig): boolean {
  return Boolean(config.firebaseProjectId);
}

function getFirebaseApp(config: AppConfig): App {
  if (!config.firebaseProjectId) {
    throw Object.assign(
      new Error(
        'Firebase Email Link login is not configured on the server yet. Set FIREBASE_PROJECT_ID in backend/.env.'
      ),
      { code: 'FIREBASE_NOT_CONFIGURED', status: 503 }
    );
  }

  if (cachedApp && cachedProjectId === config.firebaseProjectId) {
    return cachedApp;
  }

  const existing = getApps().find((app) => app.name === 'parkping');
  if (existing) {
    cachedApp = existing;
    cachedProjectId = config.firebaseProjectId;
    return existing;
  }

  if (config.firebaseClientEmail && config.firebasePrivateKey) {
    cachedApp = initializeApp(
      {
        credential: cert({
          projectId: config.firebaseProjectId,
          clientEmail: config.firebaseClientEmail,
          privateKey: config.firebasePrivateKey,
        }),
        projectId: config.firebaseProjectId,
      },
      'parkping'
    );
  } else {
    // Public-key verification of Firebase ID tokens only needs projectId.
    cachedApp = initializeApp(
      {
        projectId: config.firebaseProjectId,
      },
      'parkping'
    );
  }

  cachedProjectId = config.firebaseProjectId;
  return cachedApp;
}

export interface VerifiedFirebaseIdentity {
  uid: string;
  email: string;
  emailVerified: boolean;
}

export async function verifyFirebaseIdToken(
  idToken: string,
  config: AppConfig
): Promise<VerifiedFirebaseIdentity> {
  const app = getFirebaseApp(config);
  const auth = getAuth(app);

  let decoded: DecodedIdToken;
  try {
    decoded = await auth.verifyIdToken(idToken);
  } catch (err) {
    console.error(
      '[ParkPing] Firebase verifyIdToken failed:',
      err instanceof Error ? err.message : err
    );
    throw Object.assign(
      new Error('Invalid or expired Firebase verification token. Please request a new email link.'),
      { code: 'INVALID_FIREBASE_TOKEN', status: 401 }
    );
  }

  const email = decoded.email?.trim().toLowerCase();
  if (!email) {
    throw Object.assign(
      new Error('Firebase account did not include a verified email address.'),
      { code: 'EMAIL_MISSING', status: 400 }
    );
  }

  if (!decoded.email_verified) {
    throw Object.assign(
      new Error('Email address is not verified yet. Please open the link sent to your inbox.'),
      { code: 'EMAIL_NOT_VERIFIED', status: 403 }
    );
  }

  return {
    uid: decoded.uid,
    email,
    emailVerified: true,
  };
}
