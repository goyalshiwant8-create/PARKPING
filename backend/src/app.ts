import fs from 'node:fs';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import type { DatabaseSync } from 'node:sqlite';
import { loadConfig, type AppConfig } from './config.js';
import { openDatabase } from './db.js';
import { createAlertsRouter } from './routes/alerts.js';
import { createAuthRouter, createTelegramIntegrationRouter } from './routes/auth.js';
import { createOnboardingRouter } from './routes/onboarding.js';
import { createScanRouter } from './routes/scan.js';
import { createVehiclesRouter } from './routes/vehicles.js';
import {
  defaultNotificationDispatcher,
  type NotificationDispatcher,
} from './services/notifications.js';
import { SlidingWindowRateLimiter } from './utils/rateLimit.js';

export interface AppInstance {
  app: Express;
  db: DatabaseSync;
  config: AppConfig;
  close: () => void;
}

export interface CreateAppOptions {
  configOverrides?: Partial<AppConfig>;
  notificationDispatcher?: NotificationDispatcher;
}

export function createApp(options: CreateAppOptions = {}): AppInstance {
  const config = loadConfig(options.configOverrides);
  const db = openDatabase(config.dbPath);
  const dispatcher = options.notificationDispatcher ?? defaultNotificationDispatcher;

  fs.mkdirSync(config.uploadDir, { recursive: true });

  const authLimiter = new SlidingWindowRateLimiter(30, 15 * 60 * 1000);
  const scanLimiter = new SlidingWindowRateLimiter(
    config.scanAlertLimitPerWindow,
    config.scanAlertWindowMs
  );
  const globalIpLimiter = new SlidingWindowRateLimiter(
    Math.max(config.scanAlertLimitPerWindow * 5, 15),
    config.scanAlertWindowMs
  );

  const app = express();

  const allowedOrigins = new Set([
    config.frontendOrigin.replace(/\/$/, ''),
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:3000',
    'http://127.0.0.1:3000',
  ]);

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    })
  );
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || allowedOrigins.has(origin.replace(/\/$/, ''))) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: true,
    })
  );
  app.use(cookieParser());
  app.use(express.json({ limit: '1mb' }));

  app.use(
    '/uploads',
    express.static(config.uploadDir, {
      index: false,
      maxAge: '7d',
      fallthrough: true,
    })
  );

  app.get('/api/health', (_req: Request, res: Response) => {
    res.status(200).json({
      ok: true,
      service: 'parkping-backend',
      timestamp: new Date().toISOString(),
    });
  });

  app.use('/api/auth', createAuthRouter(db, config, authLimiter));
  app.use('/api/integrations/telegram', createTelegramIntegrationRouter(db));
  app.use('/api/onboarding', createOnboardingRouter(db, config, authLimiter));
  app.use('/api/vehicles', createVehiclesRouter(db, config));
  app.use(
    '/api/scan',
    createScanRouter(db, config, scanLimiter, globalIpLimiter, dispatcher)
  );
  app.use('/api/alerts', createAlertsRouter(db, config));

  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({
      error: { code: 'NOT_FOUND', message: 'API route not found' },
    });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[ParkPing] Unhandled API error:', err);
    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Unexpected server error',
      },
    });
  });

  return {
    app,
    db,
    config,
    close: () => {
      authLimiter.dispose();
      scanLimiter.dispose();
      globalIpLimiter.dispose();
      db.close();
    },
  };
}
