import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { AppConfig } from '../config.js';
import {
  toPublicAlertStatus,
  toPublicScanVehicle,
  type AlertRow,
  type UserRow,
  type VehicleRow,
} from '../db.js';
import type { NotificationChannel } from '../../../shared/types.js';
import type { NotificationDispatcher } from '../services/notifications.js';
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
  db: DatabaseSync,
  config: AppConfig,
  scanLimiter: SlidingWindowRateLimiter,
  globalIpLimiter: SlidingWindowRateLimiter,
  dispatcher: NotificationDispatcher
): Router {
  const router = Router();

  router.get('/:token', (req: Request, res: Response) => {
    const token = String(req.params.token);
    const row = db
      .prepare(
        `SELECT v.*, u.name AS owner_name
         FROM vehicles v
         JOIN users u ON u.id = v.user_id
         WHERE v.qr_token = ?`
      )
      .get(token) as (VehicleRow & { owner_name: string }) | undefined;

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
  });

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

      const vehicle = db
        .prepare('SELECT * FROM vehicles WHERE qr_token = ?')
        .get(token) as VehicleRow | undefined;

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

      const owner = db
        .prepare('SELECT * FROM users WHERE id = ?')
        .get(vehicle.user_id) as UserRow | undefined;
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

      db.prepare(
        `INSERT INTO alerts (
          id, vehicle_id, reason_code, message, scanner_hint, status,
          quick_reply_code, owner_reply_text, scanner_view_token, owner_reply_token,
          delivery_channels_json, created_at, replied_at
        ) VALUES (?, ?, ?, ?, ?, 'sent', NULL, NULL, ?, ?, '["in_app"]', ?, NULL)`
      ).run(
        alertId,
        vehicle.id,
        parsed.data.reasonCode,
        parsed.data.message ?? null,
        parsed.data.scannerHint ?? null,
        scannerViewToken,
        ownerReplyToken,
        now
      );

      const insertedAlert = db
        .prepare('SELECT * FROM alerts WHERE id = ?')
        .get(alertId) as unknown as AlertRow;

      // Notification failures must never lose the saved alert or fail the scanner request.
      let deliveryChannels: NotificationChannel[] = ['in_app'];
      try {
        deliveryChannels = await dispatcher({
          config,
          owner,
          vehicle,
          alert: insertedAlert,
        });
      } catch (err) {
        console.error('[ParkPing] Notification dispatch failed:', err);
      }

      db.prepare('UPDATE alerts SET delivery_channels_json = ? WHERE id = ?').run(
        JSON.stringify(deliveryChannels),
        alertId
      );

      res.status(201).json({
        alertId,
        scannerViewToken,
        status: 'sent',
        deliveryChannels,
        createdAt: now,
      });
    })
  );

  router.get('/:token/alerts/:alertId', (req: Request, res: Response) => {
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

    const alert = db
      .prepare(
        `SELECT a.*
         FROM alerts a
         JOIN vehicles v ON v.id = a.vehicle_id
         WHERE a.id = ? AND v.qr_token = ?`
      )
      .get(alertId, token) as AlertRow | undefined;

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
  });

  return router;
}
