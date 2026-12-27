import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { Router } from 'express';
import type { AppConfig } from '../config.js';
import {
  cleanupExpiredVerificationData,
  toOwnerAlertItem,
  toOwnerAlertReplyPreview,
  type AlertRow,
  type Database,
  type VehicleRow,
} from '../db.js';
import {
  createAuthMiddleware,
  extractSessionToken,
  type AuthenticatedRequest,
} from '../middleware/auth.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { verifySessionToken } from '../utils/crypto.js';
import { parseImageDataUrl } from '../utils/image.js';
import { SlidingWindowRateLimiter } from '../utils/rateLimit.js';
import { QUICK_REPLY_LABELS, replyToAlertSchema } from '../utils/validate.js';

function safeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function createAlertsRouter(
  db: Database,
  config: AppConfig,
  replyLimiter: SlidingWindowRateLimiter
): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(db, config);

  const consumeReplyLimit = (req: Request, res: Response, scope: string): boolean => {
    const limit = replyLimiter.consume(`${scope}:${req.ip || 'unknown'}`);
    if (limit.allowed) return true;
    res.setHeader('Retry-After', String(limit.retryAfterSeconds));
    res.status(429).json({
      error: {
        code: 'RATE_LIMITED',
        message: 'Too many reply attempts. Please wait a moment and try again.',
        details: { retryAfterSeconds: limit.retryAfterSeconds },
      },
    });
    return false;
  };

  router.get(
    '/',
    requireAuth,
    asyncHandler<AuthenticatedRequest>(async (req, res: Response) => {
      // Lazily purge expired proof photos & expired scanner mutes before reading the inbox.
      await cleanupExpiredVerificationData(db);
      const now = new Date().toISOString();

      const vehicleId =
        typeof req.query.vehicleId === 'string' && req.query.vehicleId.trim()
          ? req.query.vehicleId.trim()
          : null;
      const unreadOnly = req.query.unreadOnly === 'true';

      const clauses = ['v.user_id = ?'];
      const params: string[] = [req.authUser!.id];

      if (vehicleId) {
        clauses.push('a.vehicle_id = ?');
        params.push(vehicleId);
      }
      if (unreadOnly) {
        clauses.push("a.status != 'replied'");
      }

      const sql = `
        SELECT
          a.*,
          v.vehicle_label,
          v.plate_number,
          v.public_tag
        FROM alerts a
        JOIN vehicles v ON v.id = a.vehicle_id
        WHERE ${clauses.join(' AND ')}
        ORDER BY a.created_at DESC
        LIMIT 100
      `;

      const rows = await db.all<
        AlertRow & Pick<VehicleRow, 'vehicle_label' | 'plate_number' | 'public_tag'>
      >(sql, ...params);

      const mutedRows = await db.all<{ vehicle_id: string; scanner_hash: string }>(
        `SELECT bs.vehicle_id, bs.scanner_hash
         FROM blocked_scanners bs
         JOIN vehicles v ON v.id = bs.vehicle_id
         WHERE v.user_id = ? AND bs.expires_at > ?`,
        req.authUser!.id,
        now
      );
      const mutedSet = new Set(
        mutedRows.map((row) => `${row.vehicle_id}|${row.scanner_hash}`)
      );

      res.status(200).json({
        alerts: rows.map((row) =>
          toOwnerAlertItem(row, row, {
            isScannerMuted: Boolean(
              row.scanner_hash && mutedSet.has(`${row.vehicle_id}|${row.scanner_hash}`)
            ),
          })
        ),
      });
    })
  );

  router.get(
    '/:alertId/proof',
    requireAuth,
    asyncHandler<AuthenticatedRequest>(async (req, res: Response) => {
      const alertId = String(req.params.alertId);
      const row = await db.get<AlertRow & { user_id: string }>(
        `SELECT a.*, v.user_id
         FROM alerts a
         JOIN vehicles v ON v.id = a.vehicle_id
         WHERE a.id = ?`,
        alertId
      );

      if (!row) {
        res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Alert not found' },
        });
        return;
      }

      if (row.user_id !== req.authUser!.id) {
        res.status(403).json({
          error: { code: 'FORBIDDEN', message: 'You do not own this vehicle alert' },
        });
        return;
      }

      const nowIso = new Date().toISOString();
      const isExpired =
        !row.proof_expires_at ||
        !Number.isFinite(Date.parse(row.proof_expires_at)) ||
        row.proof_expires_at <= nowIso;

      if (!row.proof_data_url || isExpired) {
        if (row.proof_data_url) {
          await db.run('UPDATE alerts SET proof_data_url = NULL WHERE id = ?', row.id);
        }
        res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Proof photo not found or expired' },
        });
        return;
      }

      const parsed = parseImageDataUrl(row.proof_data_url);
      if (!parsed || parsed.mimeType !== 'image/webp') {
        await db.run('UPDATE alerts SET proof_data_url = NULL WHERE id = ?', row.id);
        res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Proof photo not found or expired' },
        });
        return;
      }

      res.setHeader('Content-Type', parsed.mimeType);
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.status(200).send(parsed.buffer);
    })
  );

  router.post(
    '/:alertId/mute-scanner',
    requireAuth,
    asyncHandler<AuthenticatedRequest>(async (req, res: Response) => {
      const alertId = String(req.params.alertId);
      const row = await db.get<AlertRow & { user_id: string }>(
        `SELECT a.*, v.user_id
         FROM alerts a
         JOIN vehicles v ON v.id = a.vehicle_id
         WHERE a.id = ?`,
        alertId
      );

      if (!row) {
        res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Alert not found' },
        });
        return;
      }

      if (row.user_id !== req.authUser!.id) {
        res.status(403).json({
          error: { code: 'FORBIDDEN', message: 'You do not own this vehicle alert' },
        });
        return;
      }

      if (!row.scanner_hash) {
        res.status(400).json({
          error: {
            code: 'VALIDATION_ERROR',
            message: 'This alert has no scanner fingerprint to mute.',
          },
        });
        return;
      }

      const now = new Date();
      const mutedUntil = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
      await db.run(
        `INSERT INTO blocked_scanners (id, vehicle_id, scanner_hash, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (vehicle_id, scanner_hash) DO UPDATE SET
           expires_at = excluded.expires_at,
           created_at = excluded.created_at`,
        crypto.randomUUID(),
        row.vehicle_id,
        row.scanner_hash,
        mutedUntil,
        now.toISOString()
      );

      res.status(200).json({ ok: true, mutedUntil });
    })
  );

  router.get(
    '/reply-preview',
    asyncHandler(async (req: Request, res: Response) => {
      if (!consumeReplyLimit(req, res, 'preview')) return;

      const replyToken =
        typeof req.query.replyToken === 'string' ? req.query.replyToken.trim() : '';

      if (!replyToken) {
        res.status(400).json({
          error: { code: 'VALIDATION_ERROR', message: 'replyToken is required' },
        });
        return;
      }

      const row = await db.get<
        AlertRow & Pick<VehicleRow, 'vehicle_label' | 'plate_number'>
      >(
        `SELECT a.*, v.vehicle_label, v.plate_number
         FROM alerts a
         JOIN vehicles v ON v.id = a.vehicle_id
         WHERE a.owner_reply_token = ?`,
        replyToken
      );

      if (!row) {
        res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Reply link is invalid or expired' },
        });
        return;
      }

      res.status(200).json({ alert: toOwnerAlertReplyPreview(row, row) });
    })
  );

  router.post(
    '/:alertId/reply',
    asyncHandler(async (req: Request, res: Response) => {
      if (!consumeReplyLimit(req, res, 'reply')) return;

      const parsed = replyToAlertSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: {
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message ?? 'Invalid reply payload',
            details: parsed.error.flatten(),
          },
        });
        return;
      }

      const alertId = String(req.params.alertId);
      const row = await db.get<
        AlertRow & Pick<VehicleRow, 'user_id' | 'vehicle_label' | 'plate_number' | 'public_tag'>
      >(
        `SELECT a.*, v.user_id, v.vehicle_label, v.plate_number, v.public_tag
         FROM alerts a
         JOIN vehicles v ON v.id = a.vehicle_id
         WHERE a.id = ?`,
        alertId
      );

      if (!row) {
        res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Alert not found' },
        });
        return;
      }

      let authorized = false;
      if (parsed.data.ownerReplyToken) {
        authorized = safeStringEqual(parsed.data.ownerReplyToken, row.owner_reply_token);
      }

      if (!authorized) {
        const sessionToken = extractSessionToken(req);
        const userId = sessionToken
          ? verifySessionToken(sessionToken, config.sessionSecret)
          : null;
        if (userId && userId === row.user_id) {
          authorized = true;
        } else if (userId && userId !== row.user_id) {
          res.status(403).json({
            error: { code: 'FORBIDDEN', message: 'You do not own this vehicle alert' },
          });
          return;
        }
      }

      if (!authorized) {
        res.status(401).json({
          error: {
            code: 'UNAUTHORIZED',
            message: 'Owner authentication or valid reply token required',
          },
        });
        return;
      }

      const replyText =
        parsed.data.quickReplyCode === 'custom'
          ? parsed.data.customReply!.trim()
          : QUICK_REPLY_LABELS[parsed.data.quickReplyCode];

      const now = new Date().toISOString();
      await db.run(
        `UPDATE alerts
         SET status = 'replied', quick_reply_code = ?, owner_reply_text = ?, replied_at = ?
         WHERE id = ?`,
        parsed.data.quickReplyCode,
        replyText,
        now,
        row.id
      );

      const updated = await db.get<AlertRow>(
        'SELECT * FROM alerts WHERE id = ?',
        row.id
      );
      if (!updated) throw new Error('Could not load updated alert');

      const muted = updated.scanner_hash
        ? await db.get<{ id: string }>(
            `SELECT id FROM blocked_scanners
             WHERE vehicle_id = ? AND scanner_hash = ? AND expires_at > ?`,
            updated.vehicle_id,
            updated.scanner_hash,
            now
          )
        : undefined;

      res.status(200).json({
        alert: toOwnerAlertItem(updated, row, { isScannerMuted: Boolean(muted) }),
      });
    })
  );

  return router;
}
