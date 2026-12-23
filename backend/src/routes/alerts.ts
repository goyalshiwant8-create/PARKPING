import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { AppConfig } from '../config.js';
import {
  toOwnerAlertItem,
  toOwnerAlertReplyPreview,
  type AlertRow,
  type VehicleRow,
} from '../db.js';
import {
  createAuthMiddleware,
  extractSessionToken,
  type AuthenticatedRequest,
} from '../middleware/auth.js';
import { verifySessionToken } from '../utils/crypto.js';
import { SlidingWindowRateLimiter } from '../utils/rateLimit.js';
import { QUICK_REPLY_LABELS, replyToAlertSchema } from '../utils/validate.js';

function safeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function createAlertsRouter(
  db: DatabaseSync,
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

  router.get('/', requireAuth, (req: AuthenticatedRequest, res: Response) => {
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

    const rows = db.prepare(sql).all(...params) as unknown as Array<
      AlertRow & Pick<VehicleRow, 'vehicle_label' | 'plate_number' | 'public_tag'>
    >;

    res.status(200).json({
      alerts: rows.map((row) => toOwnerAlertItem(row, row)),
    });
  });

  router.get('/reply-preview', (req: Request, res: Response) => {
    if (!consumeReplyLimit(req, res, 'preview')) return;

    const replyToken =
      typeof req.query.replyToken === 'string' ? req.query.replyToken.trim() : '';

    if (!replyToken) {
      res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'replyToken is required' },
      });
      return;
    }

    const row = db
      .prepare(
        `SELECT a.*, v.vehicle_label, v.plate_number
         FROM alerts a
         JOIN vehicles v ON v.id = a.vehicle_id
         WHERE a.owner_reply_token = ?`
      )
      .get(replyToken) as
      | (AlertRow & Pick<VehicleRow, 'vehicle_label' | 'plate_number'>)
      | undefined;

    if (!row) {
      res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Reply link is invalid or expired' },
      });
      return;
    }

    res.status(200).json({ alert: toOwnerAlertReplyPreview(row, row) });
  });

  router.post('/:alertId/reply', (req: Request, res: Response) => {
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
    const row = db
      .prepare(
        `SELECT a.*, v.user_id, v.vehicle_label, v.plate_number, v.public_tag
         FROM alerts a
         JOIN vehicles v ON v.id = a.vehicle_id
         WHERE a.id = ?`
      )
      .get(alertId) as
      | (AlertRow &
          Pick<VehicleRow, 'user_id' | 'vehicle_label' | 'plate_number' | 'public_tag'>)
      | undefined;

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
    db.prepare(
      `UPDATE alerts
       SET status = 'replied', quick_reply_code = ?, owner_reply_text = ?, replied_at = ?
       WHERE id = ?`
    ).run(parsed.data.quickReplyCode, replyText, now, row.id);

    const updated = db
      .prepare('SELECT * FROM alerts WHERE id = ?')
      .get(row.id) as unknown as AlertRow;

    res.status(200).json({ alert: toOwnerAlertItem(updated, row) });
  });

  return router;
}
