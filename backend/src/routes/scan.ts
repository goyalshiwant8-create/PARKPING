import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { Router } from 'express';
import type { AppConfig } from '../config.js';
import {
  hasParkingSpot,
  PROOF_TTL_MS,
  toPublicAlertStatus,
  toPublicScanVehicle,
  type AlertRow,
  type Database,
  type UserRow,
  type VehicleRow,
} from '../db.js';
import type {
  AlertVerificationType,
  CreateCallResponse,
  NotificationChannel,
} from '../../../shared/types.js';
import { handleScanProofUpload } from '../middleware/upload.js';
import type { CallSignaling } from '../services/callSignaling.js';
import { buildIceServers } from '../services/callSignaling.js';
import type { NotificationDispatcher } from '../services/notifications.js';
import { buildCallPushPayload, isPushConfigured, sendPushToUser } from '../services/push.js';
import { sendTelegramMessage } from '../services/telegram.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { generateOpaqueToken } from '../utils/crypto.js';
import {
  InvalidImageError,
  sanitizeProofPhoto,
  type SanitizedProofPhoto,
} from '../utils/image.js';
import { SlidingWindowRateLimiter } from '../utils/rateLimit.js';
import { createScanAlertSchema } from '../utils/validate.js';

const GPS_MATCH_RADIUS_METERS = 200;
const SCANNER_ALERT_COOLDOWN_MS = 3 * 60 * 1000;
const VERIFICATION_REQUIRED_MESSAGE =
  'Turn on location sharing or capture a live photo of the vehicle to send an alert.';
const LOCATION_TOO_FAR_MESSAGE = 'You must be near the parked vehicle to send an alert.';

function safeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/** Keyed scanner fingerprint — never exposed publicly and never a plain hash. */
export function computeScannerHash(
  secret: string,
  clientIp: string,
  userAgent: string,
  vehicleId: string
): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${clientIp}|${userAgent}|${vehicleId}`)
    .digest('hex');
}

export function haversineDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (degrees: number): number => (degrees * Math.PI) / 180;
  const earthRadiusMeters = 6_371_000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return earthRadiusMeters * c;
}

function parseScannerCoords(
  body: Record<string, unknown>
): { lat: number; lng: number } | null {
  const toNumber = (value: unknown): number => {
    if (typeof value === 'number') return value;
    if (typeof value === 'string' && value.trim() !== '') return Number(value);
    return Number.NaN;
  };
  const lat = toNumber(body.scannerLat);
  const lng = toNumber(body.scannerLng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}

function initialDeliveryChannels(
  owner: UserRow,
  config: AppConfig
): NotificationChannel[] {
  const channels: NotificationChannel[] = [];
  if (owner.notify_in_app === 1) channels.push('in_app');
  if (config.telegramBotToken && owner.notify_telegram === 1 && owner.telegram_chat_id) {
    channels.push('telegram');
  }
  if (config.smtpHost && owner.notify_email === 1 && owner.email) {
    channels.push('email');
  }
  if (isPushConfigured(config) && owner.notify_push === 1) {
    channels.push('push');
  }
  return channels;
}

export function createScanRouter(
  db: Database,
  config: AppConfig,
  scanLimiter: SlidingWindowRateLimiter,
  globalIpLimiter: SlidingWindowRateLimiter,
  dispatcher: NotificationDispatcher,
  signaling: CallSignaling
): Router {
  const router = Router();

  router.get(
    '/:token',
    asyncHandler(async (req: Request, res: Response) => {
      const token = String(req.params.token);
      const row = await db.get<
        VehicleRow & { owner_name: string; owner_allow_voice_calls: number }
      >(
        `SELECT v.*, u.name AS owner_name, u.allow_voice_calls AS owner_allow_voice_calls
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

      res
        .status(200)
        .json(
          toPublicScanVehicle(row, row.owner_name, row.owner_allow_voice_calls === 1)
        );
    })
  );

  router.post(
    '/:token/call',
    asyncHandler(async (req: Request, res: Response) => {
      const token = String(req.params.token);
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

      if (owner.allow_voice_calls !== 1) {
        res.status(403).json({
          error: {
            code: 'VOICE_CALLS_DISABLED',
            message: 'The vehicle owner has disabled free private voice calls.',
          },
        });
        return;
      }

      const clientIp = req.ip || 'unknown';
      const userAgent = req.get('user-agent') ?? '';
      const scannerHash = computeScannerHash(
        config.sessionSecret,
        clientIp,
        userAgent,
        vehicle.id
      );
      const nowDate = new Date();
      const now = nowDate.toISOString();
      const iceServers = buildIceServers(config);

      // 1. Muted scanner: return a realistic dummy ringing payload without creating
      // a room, inserting an alert, or notifying the owner.
      const muted = await db.get<{ id: string }>(
        `SELECT id FROM blocked_scanners
         WHERE vehicle_id = ? AND scanner_hash = ? AND expires_at > ?`,
        vehicle.id,
        scannerHash,
        now
      );
      if (muted) {
        const dummy: CreateCallResponse = {
          roomId: crypto.randomUUID(),
          scannerToken: generateOpaqueToken(24),
          alertId: crypto.randomUUID(),
          iceServers,
        };
        res.status(201).json(dummy);
        return;
      }

      // 2. Per-(vehicle, scanner) call cooldown: max 1 call request per 3 minutes.
      const recentCall = await db.get<{ created_at: string }>(
        `SELECT created_at FROM alerts
         WHERE vehicle_id = ? AND scanner_hash = ? AND reason_code = 'voice_call'
         ORDER BY created_at DESC LIMIT 1`,
        vehicle.id,
        scannerHash
      );
      if (recentCall) {
        const lastMs = Date.parse(recentCall.created_at);
        if (Number.isFinite(lastMs)) {
          const remainingMs = lastMs + SCANNER_ALERT_COOLDOWN_MS - nowDate.getTime();
          if (remainingMs > 0) {
            const retryAfterSeconds = Math.max(1, Math.ceil(remainingMs / 1000));
            res.setHeader('Retry-After', String(retryAfterSeconds));
            res.status(429).json({
              error: {
                code: 'RATE_LIMITED',
                message: `You already called this vehicle recently. Please wait ${retryAfterSeconds} seconds before trying again.`,
                details: { retryAfterSeconds },
              },
            });
            return;
          }
        }
      }

      const alertId = crypto.randomUUID();
      const scannerViewToken = generateOpaqueToken(16);
      const ownerReplyToken = generateOpaqueToken(18);
      const initialChannels = initialDeliveryChannels(owner, config);

      await db.run(
        `INSERT INTO alerts (
          id, vehicle_id, reason_code, message, scanner_hint, status,
          quick_reply_code, owner_reply_text, scanner_view_token, owner_reply_token,
          delivery_channels_json, verification_type, distance_meters, proof_data_url,
          proof_expires_at, scanner_hash, call_status, call_duration_sec,
          call_recording_data_url, call_recording_mime, recording_expires_at,
          created_at, replied_at
        ) VALUES (?, ?, 'voice_call', NULL, NULL, 'sent', NULL, NULL, ?, ?, ?, NULL, NULL, NULL, NULL, ?, 'ringing', NULL, NULL, NULL, NULL, ?, NULL)`,
        alertId,
        vehicle.id,
        scannerViewToken,
        ownerReplyToken,
        JSON.stringify(initialChannels),
        scannerHash,
        now
      );

      const room = signaling.createRoom({
        roomId: crypto.randomUUID(),
        alertId,
        vehicleId: vehicle.id,
        ownerId: owner.id,
        vehicleLabel: vehicle.vehicle_label,
      });

      const pushPayload = buildCallPushPayload({
        roomId: room.roomId,
        ownerToken: room.ownerToken,
        alertId,
        vehicleLabel: vehicle.vehicle_label,
      });
      const deepLinkUrl = `${config.frontendOrigin.replace(/\/$/, '')}${pushPayload.url}`;

      // Dispatch call notifications asynchronously so the scanner starts ringing
      // immediately without waiting on push/Telegram network calls.
      void Promise.allSettled([
        isPushConfigured(config) && owner.notify_push === 1
          ? sendPushToUser(db, config, owner.id, pushPayload)
          : Promise.resolve(null),
        config.telegramBotToken && owner.notify_telegram === 1 && owner.telegram_chat_id
          ? sendTelegramMessage(
              config,
              owner.telegram_chat_id,
              [
                `📞 ${pushPayload.title}`,
                pushPayload.body,
                '',
                `Answer or decline: ${deepLinkUrl}`,
              ].join('\n')
            )
          : Promise.resolve(null),
      ]).catch((err) => {
        console.error('[ParkPing] Call notification dispatch failed:', err);
      });

      const response: CreateCallResponse = {
        roomId: room.roomId,
        scannerToken: room.scannerToken,
        alertId,
        iceServers,
      };
      res.status(201).json(response);
    })
  );

  router.post(
    '/:token/alert',
    handleScanProofUpload,
    asyncHandler(async (req: Request, res: Response) => {
      const token = String(req.params.token);
      const body = (
        req.body && typeof req.body === 'object' ? req.body : {}
      ) as Record<string, unknown>;
      const parsed = createScanAlertSchema.safeParse(body);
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

      const clientIp = req.ip || 'unknown';
      const userAgent = req.get('user-agent') ?? '';
      const scannerHash = computeScannerHash(
        config.sessionSecret,
        clientIp,
        userAgent,
        vehicle.id
      );

      const nowDate = new Date();
      const now = nowDate.toISOString();
      const initialChannels = initialDeliveryChannels(owner, config);

      // 1. Muted scanner: silently pretend the alert was accepted without notifying owner.
      const muted = await db.get<{ id: string }>(
        `SELECT id FROM blocked_scanners
         WHERE vehicle_id = ? AND scanner_hash = ? AND expires_at > ?`,
        vehicle.id,
        scannerHash,
        now
      );
      if (muted) {
        res.status(201).json({
          alertId: crypto.randomUUID(),
          scannerViewToken: generateOpaqueToken(16),
          status: 'sent',
          deliveryChannels: initialChannels,
          createdAt: now,
        });
        return;
      }

      // 2. Smart per-scanner cooldown: max 1 accepted alert per 3 minutes per vehicle.
      const recent = await db.get<{ created_at: string }>(
        `SELECT created_at FROM alerts
         WHERE vehicle_id = ? AND scanner_hash = ?
         ORDER BY created_at DESC LIMIT 1`,
        vehicle.id,
        scannerHash
      );
      if (recent) {
        const lastMs = Date.parse(recent.created_at);
        if (Number.isFinite(lastMs)) {
          const remainingMs = lastMs + SCANNER_ALERT_COOLDOWN_MS - nowDate.getTime();
          if (remainingMs > 0) {
            const retryAfterSeconds = Math.max(1, Math.ceil(remainingMs / 1000));
            res.setHeader('Retry-After', String(retryAfterSeconds));
            res.status(429).json({
              error: {
                code: 'RATE_LIMITED',
                message: `You already sent an alert for this vehicle. Please wait ${retryAfterSeconds} seconds before sending another.`,
                details: { retryAfterSeconds },
              },
            });
            return;
          }
        }
      }

      // 3. Anti-fake verification (GPS match and/or fresh live camera proof).
      const hasSpot = hasParkingSpot(vehicle);
      const coords = parseScannerCoords(body);
      let proof: SanitizedProofPhoto | null = null;

      let verificationType: AlertVerificationType;
      let distanceMeters: number | null = null;
      let proofDataUrl: string | null = null;
      let proofExpiresAt: string | null = null;

      try {
        // Any attached proof must be a real, sanitizable image (rejects disguised files).
        if (req.file?.buffer) {
          proof = await sanitizeProofPhoto(req.file.buffer);
        }
        const attachedProof = proof;

        if (hasSpot) {
          if (coords) {
            const distance = haversineDistanceMeters(
              coords.lat,
              coords.lng,
              Number(vehicle.parked_lat),
              Number(vehicle.parked_lng)
            );
            if (distance <= GPS_MATCH_RADIUS_METERS) {
              verificationType = 'gps_verified';
              distanceMeters = Math.round(distance);
            } else {
              if (!attachedProof) {
                res.status(403).json({
                  error: {
                    code: 'LOCATION_TOO_FAR',
                    message: LOCATION_TOO_FAR_MESSAGE,
                  },
                });
                return;
              }
              verificationType = 'live_camera';
              proofDataUrl = attachedProof.dataUrl;
              proofExpiresAt = new Date(nowDate.getTime() + PROOF_TTL_MS).toISOString();
            }
          } else {
            if (!attachedProof) {
              res.status(400).json({
                error: {
                  code: 'VERIFICATION_REQUIRED',
                  message: VERIFICATION_REQUIRED_MESSAGE,
                },
              });
              return;
            }
            verificationType = 'live_camera';
            proofDataUrl = attachedProof.dataUrl;
            proofExpiresAt = new Date(nowDate.getTime() + PROOF_TTL_MS).toISOString();
          }
        } else {
          if (!attachedProof) {
            res.status(400).json({
              error: {
                code: 'VERIFICATION_REQUIRED',
                message: VERIFICATION_REQUIRED_MESSAGE,
              },
            });
            return;
          }
          verificationType = 'live_camera';
          proofDataUrl = attachedProof.dataUrl;
          proofExpiresAt = new Date(nowDate.getTime() + PROOF_TTL_MS).toISOString();
        }
      } catch (err) {
        if (err instanceof InvalidImageError) {
          res.status(400).json({
            error: { code: 'INVALID_IMAGE', message: err.message },
          });
          return;
        }
        throw err;
      }

      // 4. General IP / QR rate limits (only consumed once verification passes).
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

      const alertId = crypto.randomUUID();
      const scannerViewToken = generateOpaqueToken(16);
      const ownerReplyToken = generateOpaqueToken(18);

      await db.run(
        `INSERT INTO alerts (
          id, vehicle_id, reason_code, message, scanner_hint, status,
          quick_reply_code, owner_reply_text, scanner_view_token, owner_reply_token,
          delivery_channels_json, verification_type, distance_meters, proof_data_url,
          proof_expires_at, scanner_hash, created_at, replied_at
        ) VALUES (?, ?, ?, ?, ?, 'sent', NULL, NULL, ?, ?, '["in_app"]', ?, ?, ?, ?, ?, ?, NULL)`,
        alertId,
        vehicle.id,
        parsed.data.reasonCode,
        parsed.data.message ?? null,
        parsed.data.scannerHint ?? null,
        scannerViewToken,
        ownerReplyToken,
        verificationType,
        distanceMeters,
        proofDataUrl,
        proofExpiresAt,
        scannerHash,
        now
      );

      const insertedAlert = await db.get<AlertRow>(
        'SELECT * FROM alerts WHERE id = ?',
        alertId
      );
      if (!insertedAlert) throw new Error('Could not load created alert');

      // Return 201 immediately so the scanner sees "Waiting for the owner..." in <100ms
      // instead of blocking on external Telegram/SMTP network calls (Render Free stalls SMTP).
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
