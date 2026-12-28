import fs from 'node:fs';
import type { Server as HttpServer } from 'node:http';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { loadConfig, type AppConfig } from './config.js';
import {
  cleanupExpiredVerificationData,
  isDatabaseUnavailable,
  isUniqueViolation,
  openDatabase,
  type Database,
} from './db.js';
import { createAlertsRouter } from './routes/alerts.js';
import { createAuthRouter, createTelegramIntegrationRouter } from './routes/auth.js';
import { createOnboardingRouter } from './routes/onboarding.js';
import { createScanRouter } from './routes/scan.js';
import { createSupportRouter } from './routes/support.js';
import { createVehiclesRouter } from './routes/vehicles.js';
import { asyncHandler } from './utils/asyncHandler.js';
import { parseImageDataUrl } from './utils/image.js';
import {
  CallSignaling,
  type CallSignalingTiming,
} from './services/callSignaling.js';
import {
  defaultNotificationDispatcher,
  type NotificationDispatcher,
} from './services/notifications.js';
import { SlidingWindowRateLimiter } from './utils/rateLimit.js';

export interface AppInstance {
  app: Express;
  db: Database;
  config: AppConfig;
  callSignaling: CallSignaling;
  attachServer: (server: HttpServer) => void;
  close: () => Promise<void>;
}

export interface CreateAppOptions {
  configOverrides?: Partial<AppConfig>;
  notificationDispatcher?: NotificationDispatcher;
  callTiming?: CallSignalingTiming;
}

export function createApp(options: CreateAppOptions = {}): AppInstance {
  const config = loadConfig(options.configOverrides);
  const db = openDatabase({
    databaseUrl: config.databaseUrl,
    dbPath: config.dbPath,
  });
  const dispatcher = options.notificationDispatcher ?? defaultNotificationDispatcher;
  const callSignaling = new CallSignaling(db, config, options.callTiming);

  // Purge expired live-camera proofs and scanner mutes on startup and hourly.
  const runVerificationCleanup = (): void => {
    void cleanupExpiredVerificationData(db).catch((err) => {
      console.error('[ParkPing] Verification cleanup failed:', err);
    });
  };
  runVerificationCleanup();
  const verificationCleanupTimer = setInterval(runVerificationCleanup, 60 * 60 * 1000);
  verificationCleanupTimer.unref?.();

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
  const telegramWebhookLimiter = new SlidingWindowRateLimiter(20, 15 * 60 * 1000);
  const replyLimiter = new SlidingWindowRateLimiter(120, 15 * 60 * 1000);
  const supportLimiter = new SlidingWindowRateLimiter(5, 60 * 60 * 1000);

  const app = express();
  const attachServer = (server: HttpServer): void => {
    callSignaling.attach(server);
  };
  // Auto-attach the /ws/call signaling server whenever the Express app is
  // started via its built-in listen() helper (server.ts, tests, etc.).
  const originalListen = app.listen.bind(app) as (...args: unknown[]) => HttpServer;
  app.listen = ((...args: unknown[]) => {
    const server = originalListen(...args);
    attachServer(server);
    return server;
  }) as typeof app.listen;

  // Required behind reverse proxies (Render/Railway/Vercel/Nginx) so req.ip is
  // the real client address and per-IP rate limits work as intended.
  app.set('trust proxy', config.trustProxy);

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

  // Legacy local files (if any) are still served directly; photos uploaded in
  // production are stored in the database and served from the fallback below.
  app.use(
    '/uploads',
    express.static(config.uploadDir, {
      index: false,
      maxAge: '7d',
      fallthrough: true,
    })
  );

  app.get(
    '/uploads/vehicles/:filename',
    asyncHandler(async (req: Request, res: Response) => {
      const filename = path.basename(String(req.params.filename));
      const row = await db.get<{ photo_data_url: string | null }>(
        'SELECT photo_data_url FROM vehicles WHERE photo_filename = ? LIMIT 1',
        filename
      );
      const parsed = row?.photo_data_url ? parseImageDataUrl(row.photo_data_url) : null;
      if (!parsed) {
        res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Photo not found' },
        });
        return;
      }

      res.setHeader('Content-Type', parsed.mimeType);
      res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
      res.status(200).send(parsed.buffer);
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
  app.use(
    '/api/integrations/telegram',
    createTelegramIntegrationRouter(db, config, telegramWebhookLimiter)
  );
  app.use('/api/onboarding', createOnboardingRouter(db, config, authLimiter));
  app.use('/api/vehicles', createVehiclesRouter(db, config));
  app.use(
    '/api/scan',
    createScanRouter(
      db,
      config,
      scanLimiter,
      globalIpLimiter,
      dispatcher,
      callSignaling
    )
  );
  app.use('/api/alerts', createAlertsRouter(db, config, replyLimiter, callSignaling));
  app.use('/api/support', createSupportRouter(db, config, supportLimiter));

  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({
      error: { code: 'NOT_FOUND', message: 'API route not found' },
    });
  });

  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }

    const typed = err as {
      status?: number;
      statusCode?: number;
      code?: string;
      message?: string;
      type?: string;
    };
    const status =
      typeof typed.status === 'number'
        ? typed.status
        : typeof typed.statusCode === 'number'
          ? typed.statusCode
          : 500;

    if (typed.type === 'entity.too.large') {
      res.status(413).json({
        error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large' },
      });
      return;
    }
    if (typed.type === 'entity.parse.failed' || (status === 400 && err instanceof SyntaxError)) {
      res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'Request body must be valid JSON' },
      });
      return;
    }
    if (status >= 400 && status < 500) {
      res.status(status).json({
        error: {
          code:
            typeof typed.code === 'string' && /^[A-Z][A-Z0-9_]*$/.test(typed.code)
              ? typed.code
              : 'BAD_REQUEST',
          message: typed.message ?? 'Bad request',
        },
      });
      return;
    }
    if (isDatabaseUnavailable(err)) {
      res.status(503).json({
        error: {
          code: 'SERVICE_UNAVAILABLE',
          message: 'The ParkPing server is waking up. Please try again in a moment.',
        },
      });
      return;
    }
    if (isUniqueViolation(err)) {
      res.status(409).json({
        error: { code: 'CONFLICT', message: 'That record already exists' },
      });
      return;
    }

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
    callSignaling,
    attachServer,
    close: async () => {
      clearInterval(verificationCleanupTimer);
      callSignaling.close();
      authLimiter.dispose();
      scanLimiter.dispose();
      globalIpLimiter.dispose();
      telegramWebhookLimiter.dispose();
      replyLimiter.dispose();
      supportLimiter.dispose();
      await db.close();
    },
  };
}
