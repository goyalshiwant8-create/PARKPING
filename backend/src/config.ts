import fs from 'node:fs';
import path from 'node:path';

export interface AppConfig {
  port: number;
  frontendOrigin: string;
  sessionSecret: string;
  dbPath: string;
  uploadDir: string;
  telegramBotToken: string | null;
  telegramBotUsername: string | null;
  smtpHost: string | null;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string | null;
  smtpPass: string | null;
  smtpFrom: string;
  firebaseProjectId: string | null;
  firebaseClientEmail: string | null;
  firebasePrivateKey: string | null;
  scanAlertLimitPerWindow: number;
  scanAlertWindowMs: number;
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

  return {
    port: Number.isFinite(port) ? port : 4000,
    frontendOrigin: process.env.FRONTEND_ORIGIN ?? 'http://localhost:5173',
    sessionSecret:
      process.env.SESSION_SECRET ?? 'dev-only-parkping-secret-change-in-prod-32bytes',
    dbPath: path.resolve(process.cwd(), process.env.DB_PATH ?? './data/parkping.sqlite'),
    uploadDir: path.resolve(process.cwd(), process.env.UPLOAD_DIR ?? './uploads'),
    telegramBotToken: process.env.TELEGRAM_BOT_TOKEN?.trim() || null,
    telegramBotUsername: process.env.TELEGRAM_BOT_USERNAME?.trim() || null,
    smtpHost: process.env.SMTP_HOST?.trim() || null,
    smtpPort: Number.isFinite(smtpPort) ? smtpPort : 587,
    smtpSecure: process.env.SMTP_SECURE === 'true',
    smtpUser: process.env.SMTP_USER?.trim() || null,
    smtpPass: process.env.SMTP_PASS?.trim() || null,
    smtpFrom: process.env.SMTP_FROM?.trim() || 'ParkPing Alerts <alerts@parkping.local>',
    firebaseProjectId: process.env.FIREBASE_PROJECT_ID?.trim() || null,
    firebaseClientEmail: process.env.FIREBASE_CLIENT_EMAIL?.trim() || null,
    firebasePrivateKey: process.env.FIREBASE_PRIVATE_KEY
      ? process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n').trim() || null
      : null,
    scanAlertLimitPerWindow: 3,
    scanAlertWindowMs: 10 * 60 * 1000,
    ...overrides,
  };
}
