import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { Router } from 'express';
import type { AppConfig } from '../config.js';
import {
  toPublicAlertStatus,
  toPublicScanVehicle,
  type AlertRow,
  type Database,
  type UserRow,
  type VehicleRow,
} from '../db.js';
import type { NotificationChannel } from '../../../shared/types.js';
import type { NotificationDispatcher } from '../services/notifications.js';
import { isPushConfigured } from '../services/push.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { generateOpaqueToken } from '../utils/crypto.js';
import { SlidingWindowRateLimiter } from '../utils/rateLimit.js';
import { createScanAlertSchema } from '../utils/validate.js';

function safeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function createScanRouter(
  db: Database,
  config: AppConfig,
  scanLimiter: SlidingWindowRateLimiter,
  globalIpLimiter: SlidingWindowRateLimiter,
  dispatcher: NotificationDispatcher
): Router {
  const router = Router();

  router.get(
    '/:token',
    asyncHandler(async (req: Request, res: Response) => {
      const token = String(req.params.token);
      const row = await db.get<VehicleRow & { owner_name: string }>(
        `SELECT v.*, u.name AS owner_name
         FROM vehicles v
         JOIN users u ON u.id = v.user_id
         WHERE v.qr_token = ?`,
        token
      );

      if (!row) {
        res.status(404).json({
          error: {
            code: 'QR_NOT_FOUND',
            message: 'This parking QR code is invalid or has been replaced.',
          },
        });
        return;
      }

      res.status(200).json(toPublicScanVehicle(row, row.owner_name));
    })
  );

  router.post(
    '/:token/alert',
    asyncHandler(async (req: Request, res: Response) => {
      const token = String(req.params.token);
      const parsed = createScanAlertSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: {
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message ?? 'Invalid alert payload',
            details: parsed.error.flatten(),
          },
        });
        return;
      }

      const vehicle = await db.get<VehicleRow>(
        'SELECT * FROM vehicles WHERE qr_token = ?',
        token
      );

      if (!vehicle) {
        res.status(404).json({
          error: {
            code: 'QR_NOT_FOUND',
            message: 'This parking QR code is invalid or has been replaced.',
          },
        });
        return;
      }

      if (vehicle.is_active !== 1) {
        res.status(409).json({
          error: {
            code: 'QR_PAUSED',
            message:
              vehicle.paused_message ||
              'The vehicle owner has temporarily paused alerts for this QR code.',
          },
        });
        return;
      }

      const clientIp = req.ip || 'unknown';
      const perVehicleLimit = scanLimiter.consume(`${clientIp}:${token}`);
      const globalLimit = globalIpLimiter.consume(`global:${clientIp}`);
      if (!perVehicleLimit.allowed || !globalLimit.allowed) {
        const retryAfterSeconds = Math.max(
          perVehicleLimit.retryAfterSeconds,
          globalLimit.retryAfterSeconds
        );
        res.setHeader('Retry-After', String(retryAfterSeconds));
        res.status(429).json({
          error: {
            code: 'RATE_LIMITED',
            message: `Too many alerts sent recently. Please wait ${retryAfterSeconds} seconds before sending another alert.`,
            details: { retryAfterSeconds },
          },
        });
        return;
      }

      const owner = await db.get<UserRow>(
        'SELECT * FROM users WHERE id = ?',
        vehicle.user_id
      );
      if (!owner) {
        res.status(404).json({
          error: { code: 'QR_NOT_FOUND', message: 'Vehicle owner account not found' },
        });
        return;
      }

      const alertId = crypto.randomUUID();
      const scannerViewToken = generateOpaqueToken(16);
      const ownerReplyToken = generateOpaqueToken(18);
      const now = new Date().toISOString();

      await db.run(
        `INSERT INTO alerts (
          id, vehicle_id, reason_code, message, scanner_hint, status,
          quick_reply_code, owner_reply_text, scanner_view_token, owner_reply_token,
          delivery_channels_json, created_at, replied_at
        ) VALUES (?, ?, ?, ?, ?, 'sent', NULL, NULL, ?, ?, '["in_app"]', ?, NULL)`,
        alertId,
        vehicle.id,
        parsed.data.reasonCode,
        parsed.data.message ?? null,
        parsed.data.scannerHint ?? null,
        scannerViewToken,
        ownerReplyToken,
        now
      );

      const insertedAlert = await db.get<AlertRow>(
        'SELECT * FROM alerts WHERE id = ?',
        alertId
      );
      if (!insertedAlert) throw new Error('Could not load created alert');

      // Return 201 immediately so the scanner sees "Waiting for the owner..." in <100ms
      // instead of blocking on external Telegram/SMTP network calls (Render Free stalls SMTP).
      const initialChannels: NotificationChannel[] = [];
      if (owner.notify_in_app === 1) initialChannels.push('in_app');
      if (config.telegramBotToken && owner.notify_telegram === 1 && owner.telegram_chat_id) {
        initialChannels.push('telegram');
      }
      if (config.smtpHost && owner.notify_email === 1 && owner.email) {
        initialChannels.push('email');
      }
      if (isPushConfigured(config) && owner.notify_push === 1) {
        initialChannels.push('push');
      }

      await db.run(
        'UPDATE alerts SET delivery_channels_json = ? WHERE id = ?',
        JSON.stringify(initialChannels),
        alertId
      );

      // Dispatch notifications asynchronously in the background and update recorded channels once done.
      void dispatcher({
        db,
        config,
        owner,
        vehicle,
        alert: insertedAlert,
      })
        .then(async (deliveryChannels) => {
          try {
            await db.run(
              'UPDATE alerts SET delivery_channels_json = ? WHERE id = ?',
              JSON.stringify(deliveryChannels),
              alertId
            );
          } catch (updateErr) {
            console.error('[ParkPing] Failed to update delivery channels:', updateErr);
          }
        })
        .catch((err) => {
          console.error('[ParkPing] Notification dispatch failed:', err);
        });

      res.status(201).json({
        alertId,
        scannerViewToken,
        status: 'sent',
        deliveryChannels: initialChannels,
        createdAt: now,
      });
    })
  );

  router.get(
    '/:token/alerts/:alertId',
    asyncHandler(async (req: Request, res: Response) => {
      const token = String(req.params.token);
      const alertId = String(req.params.alertId);
      const viewToken =
        typeof req.query.viewToken === 'string' ? req.query.viewToken.trim() : '';

      if (!viewToken) {
        res.status(403).json({
          error: { code: 'FORBIDDEN', message: 'viewToken query parameter is required' },
        });
        return;
      }

      const alert = await db.get<AlertRow>(
        `SELECT a.*
         FROM alerts a
         JOIN vehicles v ON v.id = a.vehicle_id
         WHERE a.id = ? AND v.qr_token = ?`,
        alertId,
        token
      );

      if (!alert) {
        res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Alert not found' },
        });
        return;
      }

      if (!safeStringEqual(viewToken, alert.scanner_view_token)) {
        res.status(403).json({
          error: { code: 'FORBIDDEN', message: 'Invalid alert view token' },
        });
        return;
      }

      res.status(200).json(toPublicAlertStatus(alert));
    })
  );

  return router;
}
