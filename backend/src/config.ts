import fs from 'node:fs';
import path from 'node:path';

export interface AppConfig {
  port: number;
  frontendOrigin: string;
  sessionSecret: string;
  cookieSecure: boolean;
  trustProxy: boolean | number | string;
  databaseUrl: string | null;
  dbPath: string;
  uploadDir: string;
  telegramBotToken: string | null;
  telegramBotUsername: string | null;
  telegramWebhookSecret: string | null;
  smtpHost: string | null;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string | null;
  smtpPass: string | null;
  smtpFrom: string;
  supportEmail: string | null;
  adminTelegramChatId: string | null;
  firebaseProjectId: string | null;
  firebaseClientEmail: string | null;
  firebasePrivateKey: string | null;
  vapidPublicKey: string | null;
  vapidPrivateKey: string | null;
  vapidSubject: string;
  scanAlertLimitPerWindow: number;
  scanAlertWindowMs: number;
  turnUrl: string | null;
  turnUsername: string | null;
  turnCredential: string | null;
}

/** Parses Express' `trust proxy` setting from an env value. Defaults to 1 reverse proxy hop. */
function parseTrustProxy(raw: string | undefined): boolean | number | string {
  const value = raw?.trim();
  if (!value) return 1;
  const lower = value.toLowerCase();
  if (lower === 'false' || value === '0') return false;
  if (lower === 'true') return true;
  if (/^\d+$/.test(value)) return Number(value);
  return value;
}

function normalizeBotUsername(raw: string | undefined): string | null {
  const cleaned = raw?.trim().replace(/^@+/, '');
  return cleaned || null;
}

function loadLocalEnv(): void {
  const envPath = path.resolve(process.cwd(), '.env');
  if (fs.existsSync(envPath) && typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(envPath);
  }
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  loadLocalEnv();

  const port = Number(process.env.PORT ?? 4000);
  const smtpPort = Number(process.env.SMTP_PORT ?? 587);

  if (
    process.env.NODE_ENV === 'production' &&
    !process.env.SESSION_SECRET &&
    !overrides.sessionSecret
  ) {
    console.warn(
      '[ParkPing] WARNING: SESSION_SECRET is not set. Using the insecure built-in development secret.'
    );
  }

  return {
    port: Number.isFinite(port) ? port : 4000,
    frontendOrigin: process.env.FRONTEND_ORIGIN ?? 'http://localhost:5173',
    sessionSecret:
      process.env.SESSION_SECRET ?? 'dev-only-parkping-secret-change-in-prod-32bytes',
    cookieSecure:
      process.env.COOKIE_SECURE !== undefined
        ? process.env.COOKIE_SECURE.trim().toLowerCase() === 'true'
        : process.env.NODE_ENV === 'production',
    trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
    databaseUrl: process.env.DATABASE_URL?.trim() || null,
    dbPath: path.resolve(process.cwd(), process.env.DB_PATH ?? './data/parkping.sqlite'),
    uploadDir: path.resolve(process.cwd(), process.env.UPLOAD_DIR ?? './uploads'),
    telegramBotToken: process.env.TELEGRAM_BOT_TOKEN?.trim() || null,
    telegramBotUsername: normalizeBotUsername(process.env.TELEGRAM_BOT_USERNAME),
    telegramWebhookSecret: process.env.TELEGRAM_WEBHOOK_SECRET?.trim() || null,
    smtpHost: process.env.SMTP_HOST?.trim() || null,
    smtpPort: Number.isFinite(smtpPort) ? smtpPort : 587,
    smtpSecure: process.env.SMTP_SECURE === 'true',
    smtpUser: process.env.SMTP_USER?.trim() || null,
    smtpPass: process.env.SMTP_PASS?.trim() || null,
    smtpFrom: process.env.SMTP_FROM?.trim() || 'ParkPing Alerts <alerts@parkping.local>',
    supportEmail: process.env.SUPPORT_EMAIL?.trim() || null,
    adminTelegramChatId: process.env.ADMIN_TELEGRAM_CHAT_ID?.trim() || null,
    firebaseProjectId: process.env.FIREBASE_PROJECT_ID?.trim() || null,
    firebaseClientEmail: process.env.FIREBASE_CLIENT_EMAIL?.trim() || null,
    firebasePrivateKey: process.env.FIREBASE_PRIVATE_KEY
      ? process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n').trim() || null
      : null,
    vapidPublicKey: process.env.VAPID_PUBLIC_KEY?.trim() || null,
    vapidPrivateKey: process.env.VAPID_PRIVATE_KEY?.trim() || null,
    vapidSubject: process.env.VAPID_SUBJECT?.trim() || 'mailto:alerts@parkping.local',
    scanAlertLimitPerWindow: 3,
    scanAlertWindowMs: 10 * 60 * 1000,
    turnUrl: process.env.TURN_URL?.trim() || null,
    turnUsername: process.env.TURN_USERNAME?.trim() || null,
    turnCredential: process.env.TURN_CREDENTIAL?.trim() || null,
    ...overrides,
  };
}
