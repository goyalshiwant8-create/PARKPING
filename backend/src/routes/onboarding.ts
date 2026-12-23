import type { Request, Response } from 'express';
import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { AppConfig } from '../config.js';
import { toOwnerProfile, toOwnerVehicle } from '../db.js';
import { SESSION_COOKIE_NAME } from '../middleware/auth.js';
import { handleSinglePhotoUpload } from '../middleware/upload.js';
import { normalizePhone, signSessionToken } from '../utils/crypto.js';
import {
  deleteVehiclePhotoFile,
  InvalidImageError,
  sanitizeAndSaveVehiclePhoto,
} from '../utils/image.js';
import { SlidingWindowRateLimiter } from '../utils/rateLimit.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import {
  createVehicleSchema,
  parseFormBoolean,
  registerSchema,
} from '../utils/validate.js';
import { createUserInDb, sessionCookieOptions } from './auth.js';
import { insertVehicleRecord } from './vehicles.js';

export function createOnboardingRouter(
  db: DatabaseSync,
  config: AppConfig,
  authLimiter: SlidingWindowRateLimiter
): Router {
  const router = Router();

  router.post(
    '/',
    handleSinglePhotoUpload,
    asyncHandler(async (req: Request, res: Response) => {
      const clientIp = req.ip || 'unknown';
      const limit = authLimiter.consume(`onboarding:${clientIp}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many signup attempts. Please wait a bit.',
            details: { retryAfterSeconds: limit.retryAfterSeconds },
          },
        });
        return;
      }

      const body = req.body as Record<string, unknown>;
      const userParsed = registerSchema.safeParse({
        name: body.name,
        phone: body.phone,
        password: body.password,
        email: body.email,
        telegramChatId: body.telegramChatId,
      });

      if (!userParsed.success) {
        res.status(400).json({
          error: {
            code: 'VALIDATION_ERROR',
            message:
              userParsed.error.issues[0]?.message ?? 'Invalid owner registration details',
            details: userParsed.error.flatten(),
          },
        });
        return;
      }

      const vehicleParsed = createVehicleSchema.safeParse({
        plateNumber: body.plateNumber,
        vehicleType: body.vehicleType || 'car',
        vehicleLabel: body.vehicleLabel,
        showOwnerFirstName: parseFormBoolean(body.showOwnerFirstName, false),
        showFullPlate: parseFormBoolean(body.showFullPlate, false),
      });

      if (!vehicleParsed.success) {
        res.status(400).json({
          error: {
            code: 'VALIDATION_ERROR',
            message:
              vehicleParsed.error.issues[0]?.message ?? 'Invalid vehicle details',
            details: vehicleParsed.error.flatten(),
          },
        });
        return;
      }

      const normalizedPhone = normalizePhone(userParsed.data.phone);
      if (!normalizedPhone) {
        res.status(400).json({
          error: { code: 'VALIDATION_ERROR', message: 'Invalid mobile number format' },
        });
        return;
      }

      const existingPhone = db
        .prepare('SELECT id FROM users WHERE phone = ?')
        .get(normalizedPhone) as { id: string } | undefined;
      if (existingPhone) {
        res.status(409).json({
          error: {
            code: 'PHONE_ALREADY_EXISTS',
            message:
              'An account with this mobile number already exists. Please log in instead.',
          },
        });
        return;
      }

      let savedPhotoFilename: string | null = null;
      if (req.file?.buffer) {
        try {
          const saved = await sanitizeAndSaveVehiclePhoto(
            req.file.buffer,
            config.uploadDir
          );
          savedPhotoFilename = saved.filename;
        } catch (err) {
          if (err instanceof InvalidImageError) {
            res.status(400).json({
              error: { code: 'INVALID_IMAGE', message: err.message },
            });
            return;
          }
          throw err;
        }
      }

      try {
        db.exec('BEGIN');
        const userRow = createUserInDb(db, userParsed.data);
        const vehicleRow = insertVehicleRecord(db, {
          userId: userRow.id,
          plateNumber: vehicleParsed.data.plateNumber,
          vehicleType: vehicleParsed.data.vehicleType,
          vehicleLabel: vehicleParsed.data.vehicleLabel,
          photoFilename: savedPhotoFilename,
          showOwnerFirstName: vehicleParsed.data.showOwnerFirstName,
          showFullPlate: vehicleParsed.data.showFullPlate,
        });
        db.exec('COMMIT');

        const token = signSessionToken(userRow.id, config.sessionSecret);
        res.cookie(SESSION_COOKIE_NAME, token, sessionCookieOptions(config.cookieSecure));
        res.status(201).json({
          token,
          user: toOwnerProfile(userRow),
          vehicle: toOwnerVehicle(vehicleRow),
        });
      } catch (err) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // ignore if transaction was not active
        }
        await deleteVehiclePhotoFile(config.uploadDir, savedPhotoFilename);
        const typed = err as { status?: number; code?: string; message?: string };
        res.status(typed.status ?? 500).json({
          error: {
            code: typed.code ?? 'INTERNAL_ERROR',
            message: typed.message ?? 'Onboarding failed',
          },
        });
      }
    })
  );

  return router;
}
