import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import type { AppConfig } from '../config.js';
import type { Database, SupportReportRow } from '../db.js';
import {
  createAuthMiddleware,
  type AuthenticatedRequest,
} from '../middleware/auth.js';
import { dispatchSupportReportNotifications } from '../services/support.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import {
  InvalidImageError,
  MAX_PHOTO_BYTES,
  sanitizeVehiclePhoto,
} from '../utils/image.js';
import { SlidingWindowRateLimiter } from '../utils/rateLimit.js';
import { submitSupportReportSchema } from '../utils/validate.js';

const screenshotUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_PHOTO_BYTES,
    files: 1,
  },
});

function handleOptionalScreenshotUpload(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const contentType = req.headers['content-type'] ?? '';
  if (!contentType.includes('multipart/form-data')) {
    next();
    return;
  }

  screenshotUpload.single('screenshot')(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({
        error: {
          code: 'FILE_TOO_LARGE',
          message: 'Screenshot exceeds maximum allowed size of 5 MB.',
        },
      });
      return;
    }
    res.status(400).json({
      error: {
        code: 'UPLOAD_ERROR',
        message: 'Could not read the attached screenshot.',
      },
    });
  });
}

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
    handleOptionalScreenshotUpload,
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

      let screenshotDataUrl: string | null = null;
      if (req.file) {
        try {
          const sanitized = await sanitizeVehiclePhoto(req.file.buffer);
          screenshotDataUrl = sanitized.dataUrl;
        } catch (err) {
          if (err instanceof InvalidImageError) {
            res.status(400).json({
              error: {
                code: 'INVALID_IMAGE',
                message: err.message,
              },
            });
            return;
          }
          throw err;
        }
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
        screenshot_data_url: screenshotDataUrl,
        status: 'open',
        created_at: now,
      };

      await db.run(
        `INSERT INTO support_reports (
          id, user_id, user_name, user_email, category, subject, message,
          page_url, user_agent, screenshot_data_url, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        report.id,
        report.user_id,
        report.user_name,
        report.user_email,
        report.category,
        report.subject,
        report.message,
        report.page_url,
        report.user_agent,
        report.screenshot_data_url,
        report.status,
        report.created_at
      );

      // Persisted first, so no report is lost even if all notification relays fail.
      res.status(201).json({
        reportId: report.id,
        status: 'received',
        createdAt: report.created_at,
        hasScreenshot: Boolean(report.screenshot_data_url),
      });

      void dispatchSupportReportNotifications(config, report).catch((err) => {
        console.error('[ParkPing] Support notification dispatch failed:', err);
      });
    })
  );

  return router;
}
