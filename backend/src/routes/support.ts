import crypto from 'node:crypto';
import { Router, type Response } from 'express';
import type { AppConfig } from '../config.js';
import type { Database, SupportReportRow } from '../db.js';
import {
  createAuthMiddleware,
  type AuthenticatedRequest,
} from '../middleware/auth.js';
import { dispatchSupportReportNotifications } from '../services/support.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { SlidingWindowRateLimiter } from '../utils/rateLimit.js';
import { submitSupportReportSchema } from '../utils/validate.js';

export function createSupportRouter(
  db: Database,
  config: AppConfig,
  supportLimiter: SlidingWindowRateLimiter
): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(db, config);

  router.post(
    '/',
    requireAuth,
    asyncHandler<AuthenticatedRequest>(async (req: AuthenticatedRequest, res: Response) => {
      const user = req.authUser!;

      const limit = supportLimiter.consume(`support:${user.id}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({
          error: {
            code: 'RATE_LIMITED',
            message:
              'You have sent several reports recently. Please wait a bit before sending another one.',
            details: { retryAfterSeconds: limit.retryAfterSeconds },
          },
        });
        return;
      }

      const parsed = submitSupportReportSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: {
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message ?? 'Invalid support report',
            details: parsed.error.flatten(),
          },
        });
        return;
      }

      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const userAgentHeader = req.get('user-agent');
      const userAgent = userAgentHeader ? userAgentHeader.trim().slice(0, 500) || null : null;

      // Identity always comes from the authenticated database user, never the request body.
      const report: SupportReportRow = {
        id,
        user_id: user.id,
        user_name: user.name,
        user_email: user.email,
        category: parsed.data.category,
        subject: parsed.data.subject,
        message: parsed.data.message,
        page_url: parsed.data.pageUrl ?? null,
        user_agent: userAgent,
        status: 'open',
        created_at: now,
      };

      await db.run(
        `INSERT INTO support_reports (
          id, user_id, user_name, user_email, category, subject, message,
          page_url, user_agent, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        report.id,
        report.user_id,
        report.user_name,
        report.user_email,
        report.category,
        report.subject,
        report.message,
        report.page_url,
        report.user_agent,
        report.status,
        report.created_at
      );

      // Persisted first, so no report is lost even if all notification relays fail.
      res.status(201).json({
        reportId: report.id,
        status: 'received',
        createdAt: report.created_at,
      });

      void dispatchSupportReportNotifications(config, report).catch((err) => {
        console.error('[ParkPing] Support notification dispatch failed:', err);
      });
    })
  );

  return router;
}
