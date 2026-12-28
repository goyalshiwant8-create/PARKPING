import crypto from 'node:crypto';
import type { CookieOptions, Request, Response } from 'express';
import { Router } from 'express';
import type { AppConfig } from '../config.js';
import {
  isDatabaseUnavailable,
  isUniqueViolation,
  toOwnerProfile,
  uniqueViolationDetail,
  type Database,
  type UserRow,
} from '../db.js';
import {
  createAuthMiddleware,
  SESSION_COOKIE_NAME,
  type AuthenticatedRequest,
} from '../middleware/auth.js';
import {
  generateLinkCode,
  generateOpaqueToken,
  hashPassword,
  normalizePhone,
  signSessionToken,
  verifyPassword,
} from '../utils/crypto.js';
import { SlidingWindowRateLimiter } from '../utils/rateLimit.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { verifyFirebaseIdToken } from '../services/firebase.js';
import {
  processTelegramUpdate,
  resolveTelegramBotUsername,
} from '../services/telegram.js';
import {
  deletePushSubscriptions,
  isPushConfigured,
  savePushSubscription,
  sendPushToUser,
  TEST_PUSH_PAYLOAD,
} from '../services/push.js';
import {
  firebaseLoginSchema,
  handoffStartSchema,
  loginSchema,
  pushSubscriptionSchema,
  registerSchema,
  updatePreferencesSchema,
} from '../utils/validate.js';

export function sessionCookieOptions(secure = false): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
    maxAge: 1000 * 60 * 60 * 24 * 30,
  };
}

function safeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function normalizeEmail(email: string | null | undefined): string | null {
  const cleaned = email?.trim().toLowerCase();
  return cleaned || null;
}

export async function createUserInDb(
  db: Database,
  input: {
    name: string;
    phone: string;
    password: string;
    email?: string;
    telegramChatId?: string;
  }
): Promise<UserRow> {
  const normalizedPhone = normalizePhone(input.phone);
  if (!normalizedPhone) {
    throw Object.assign(new Error('Invalid mobile number format'), {
      code: 'VALIDATION_ERROR',
      status: 400,
    });
  }

  const existing = await db.get<{ id: string }>(
    'SELECT id FROM users WHERE phone = ?',
    normalizedPhone
  );
  if (existing) {
    throw Object.assign(
      new Error('An account with this mobile number already exists'),
      { code: 'PHONE_ALREADY_EXISTS', status: 409 }
    );
  }

  // Emails are stored normalized so Firebase email-link login is deterministic.
  const normalizedEmail = normalizeEmail(input.email);
  if (normalizedEmail) {
    const existingEmail = await db.get<{ id: string }>(
      'SELECT id FROM users WHERE LOWER(email) = ? LIMIT 1',
      normalizedEmail
    );
    if (existingEmail) {
      throw Object.assign(
        new Error('An account with this email already exists'),
        { code: 'EMAIL_ALREADY_EXISTS', status: 409 }
      );
    }
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const passwordHash = hashPassword(input.password);

  try {
    await db.run(
      `INSERT INTO users (
        id, name, phone, email, password_hash, telegram_chat_id,
        notify_telegram, notify_email, notify_in_app, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, 1, 1, 1, ?)`,
      id,
      input.name.trim(),
      normalizedPhone,
      normalizedEmail,
      passwordHash,
      input.telegramChatId ?? null,
      now
    );
  } catch (err) {
    if (isUniqueViolation(err)) {
      const detail = uniqueViolationDetail(err);
      if (detail.includes('phone')) {
        throw Object.assign(
          new Error('An account with this mobile number already exists'),
          { code: 'PHONE_ALREADY_EXISTS', status: 409 }
        );
      }
      if (detail.includes('email')) {
        throw Object.assign(
          new Error('An account with this email already exists'),
          { code: 'EMAIL_ALREADY_EXISTS', status: 409 }
        );
      }
    }
    throw err;
  }

  const created = await db.get<UserRow>('SELECT * FROM users WHERE id = ?', id);
  if (!created) throw new Error('Could not load created account');
  return created;
}

export function createAuthRouter(
  db: Database,
  config: AppConfig,
  authLimiter: SlidingWindowRateLimiter
): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(db, config);

  router.post(
    '/register',
    asyncHandler(async (req: Request, res: Response) => {
      const clientIp = req.ip || 'unknown';
      const limit = authLimiter.consume(`register:${clientIp}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many registration attempts. Please try again shortly.',
            details: { retryAfterSeconds: limit.retryAfterSeconds },
          },
        });
        return;
      }

      const parsed = registerSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: {
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message ?? 'Invalid registration data',
            details: parsed.error.flatten(),
          },
        });
        return;
      }

      try {
        const userRow = await createUserInDb(db, parsed.data);
        const token = signSessionToken(userRow.id, config.sessionSecret);
        res.cookie(SESSION_COOKIE_NAME, token, sessionCookieOptions(config.cookieSecure));
        res.status(201).json({
          token,
          user: toOwnerProfile(userRow),
        });
      } catch (err) {
        if (isDatabaseUnavailable(err)) throw err;
        const typed = err as { status?: number; code?: string; message?: string };
        res.status(typed.status ?? 500).json({
          error: {
            code: typed.code ?? 'INTERNAL_ERROR',
            message: typed.message ?? 'Could not create account',
          },
        });
      }
    })
  );

  router.post(
    '/login',
    asyncHandler(async (req: Request, res: Response) => {
      const clientIp = req.ip || 'unknown';
      const limit = authLimiter.consume(`login:${clientIp}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many login attempts. Please wait before retrying.',
            details: { retryAfterSeconds: limit.retryAfterSeconds },
          },
        });
        return;
      }

      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Mobile number and password are required',
            details: parsed.error.flatten(),
          },
        });
        return;
      }

      const normalizedPhone = normalizePhone(parsed.data.phone);
      if (!normalizedPhone) {
        res.status(401).json({
          error: { code: 'UNAUTHORIZED', message: 'Invalid mobile number or password' },
        });
        return;
      }

      const userRow = await db.get<UserRow>(
        'SELECT * FROM users WHERE phone = ?',
        normalizedPhone
      );

      if (!userRow || !verifyPassword(parsed.data.password, userRow.password_hash)) {
        res.status(401).json({
          error: { code: 'UNAUTHORIZED', message: 'Invalid mobile number or password' },
        });
        return;
      }

      const token = signSessionToken(userRow.id, config.sessionSecret);
      res.cookie(SESSION_COOKIE_NAME, token, sessionCookieOptions(config.cookieSecure));
      res.status(200).json({
        token,
        user: toOwnerProfile(userRow),
      });
    })
  );

  router.post(
    '/firebase-login',
    asyncHandler(async (req: Request, res: Response) => {
      const clientIp = req.ip || 'unknown';
      const limit = authLimiter.consume(`firebase-login:${clientIp}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many login attempts. Please wait before retrying.',
            details: { retryAfterSeconds: limit.retryAfterSeconds },
          },
        });
        return;
      }

      const parsed = firebaseLoginSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: {
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message ?? 'Firebase ID token is required',
            details: parsed.error.flatten(),
          },
        });
        return;
      }

      try {
        const identity = await verifyFirebaseIdToken(parsed.data.idToken, config);

        // Look up by linked firebase_uid first, then fall back to verified email.
        let userRow = await db.get<UserRow>(
          'SELECT * FROM users WHERE firebase_uid = ?',
          identity.uid
        );

        if (!userRow) {
          const normalizedFirebaseEmail = identity.email.trim().toLowerCase();
          const matches = await db.all<UserRow>(
            'SELECT * FROM users WHERE LOWER(email) = ?',
            normalizedFirebaseEmail
          );
          if (matches.length > 1) {
            res.status(409).json({
              error: {
                code: 'EMAIL_AMBIGUOUS',
                message:
                  'More than one account uses this email. Log in with your mobile number and password instead.',
              },
            });
            return;
          }
          userRow = matches[0];
        }

        if (!userRow) {
          // Auto-create a verified ParkPing account on first Firebase Email Link login
          // so new Gmail users don't get stuck on a 404 before they can create a QR.
          const normalizedFirebaseEmail = normalizeEmail(identity.email);
          const id = crypto.randomUUID();
          const now = new Date().toISOString();
          const defaultName =
            normalizedFirebaseEmail?.split('@')[0]?.replace(/[._-]+/g, ' ').trim().slice(0, 60) ||
            'ParkPing Owner';
          const placeholderPhone = `email:${identity.uid.slice(0, 16)}`;
          const randomPasswordHash = hashPassword(crypto.randomBytes(24).toString('hex'));

          await db.run(
            `INSERT INTO users (
              id, name, phone, email, firebase_uid, password_hash, telegram_chat_id,
              notify_telegram, notify_email, notify_in_app, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, NULL, 1, 1, 1, ?)`,
            id,
            defaultName.charAt(0).toUpperCase() + defaultName.slice(1),
            placeholderPhone,
            normalizedFirebaseEmail,
            identity.uid,
            randomPasswordHash,
            now
          );

          const created = await db.get<UserRow>('SELECT * FROM users WHERE id = ?', id);
          if (!created) throw new Error('Could not load created account');
          userRow = created;
        } else if (!userRow.firebase_uid) {
          // Bind firebase_uid on first successful Firebase Email Link login.
          await db.run(
            'UPDATE users SET firebase_uid = ? WHERE id = ?',
            identity.uid,
            userRow.id
          );
          userRow = { ...userRow, firebase_uid: identity.uid };
        }

        // If this login came from a cross-device handoff link (laptop waiting for phone),
        // mark the handoff verified so the laptop automatically logs in on its next poll.
        if (parsed.data.handoffCode) {
          const nowIso = new Date().toISOString();
          const handoffRow = await db.get<{
            code: string;
            email: string;
            status: string;
            expires_at: string;
          }>(
            'SELECT code, email, status, expires_at FROM auth_handoffs WHERE code = ?',
            parsed.data.handoffCode
          );

          if (
            handoffRow &&
            handoffRow.status === 'pending' &&
            handoffRow.expires_at > nowIso &&
            handoffRow.email.toLowerCase() === identity.email.toLowerCase()
          ) {
            await db.run(
              "UPDATE auth_handoffs SET status = 'verified', user_id = ? WHERE code = ?",
              userRow.id,
              handoffRow.code
            );
          }
        }

        const token = signSessionToken(userRow.id, config.sessionSecret);
        res.cookie(SESSION_COOKIE_NAME, token, sessionCookieOptions(config.cookieSecure));
        res.status(200).json({
          token,
          user: toOwnerProfile(userRow),
        });
      } catch (err) {
        if (isDatabaseUnavailable(err)) throw err;
        const typed = err as { status?: number; code?: string; message?: string };
        res.status(typed.status ?? 500).json({
          error: {
            code: typed.code ?? 'INTERNAL_ERROR',
            message: typed.message ?? 'Could not verify Firebase email login',
          },
        });
      }
    })
  );

  // Starts a cross-device login handoff (laptop requests link -> phone verifies -> laptop auto-logs in).
  router.post(
    '/handoff/start',
    asyncHandler(async (req: Request, res: Response) => {
      const clientIp = req.ip || 'unknown';
      const limit = authLimiter.consume(`handoff-start:${clientIp}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many login requests. Please wait a moment.',
            details: { retryAfterSeconds: limit.retryAfterSeconds },
          },
        });
        return;
      }

      const parsed = handoffStartSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: {
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message ?? 'Valid email address required',
          },
        });
        return;
      }

      const now = Date.now();
      const handoffCode = generateOpaqueToken(18);
      const expiresAt = new Date(now + 15 * 60 * 1000).toISOString();
      const normalizedEmail = parsed.data.email.trim().toLowerCase();

      await db.run(
        'DELETE FROM auth_handoffs WHERE expires_at <= ?',
        new Date(now).toISOString()
      );
      await db.run(
        "INSERT INTO auth_handoffs (code, email, status, user_id, expires_at) VALUES (?, ?, 'pending', NULL, ?)",
        handoffCode,
        normalizedEmail,
        expiresAt
      );

      res.status(200).json({ handoffCode, expiresAt });
    })
  );

  // Polled by the waiting laptop browser to claim its session once the phone verifies.
  router.get(
    '/handoff/status',
    asyncHandler(async (req: Request, res: Response) => {
      const code = typeof req.query.code === 'string' ? req.query.code.trim() : '';
      if (!code) {
        res.status(400).json({
          error: { code: 'VALIDATION_ERROR', message: 'code query parameter is required' },
        });
        return;
      }

      const row = await db.get<{
        code: string;
        status: string;
        user_id: string | null;
        expires_at: string;
      }>(
        'SELECT code, status, user_id, expires_at FROM auth_handoffs WHERE code = ?',
        code
      );

      if (!row || new Date(row.expires_at).getTime() <= Date.now()) {
        if (row) await db.run('DELETE FROM auth_handoffs WHERE code = ?', row.code);
        res.status(200).json({ status: 'expired' });
        return;
      }

      if (row.status !== 'verified' || !row.user_id) {
        res.status(200).json({ status: 'pending' });
        return;
      }

      const userRow = await db.get<UserRow>(
        'SELECT * FROM users WHERE id = ?',
        row.user_id
      );

      // Single-use: consume the handoff row immediately.
      await db.run('DELETE FROM auth_handoffs WHERE code = ?', row.code);

      if (!userRow) {
        res.status(200).json({ status: 'expired' });
        return;
      }

      const token = signSessionToken(userRow.id, config.sessionSecret);
      res.cookie(SESSION_COOKIE_NAME, token, sessionCookieOptions(config.cookieSecure));
      res.status(200).json({
        status: 'verified',
        token,
        user: toOwnerProfile(userRow),
      });
    })
  );

  router.post('/logout', (_req: Request, res: Response) => {
    res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    res.status(200).json({ ok: true });
  });

  router.get('/me', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    res.status(200).json({ user: toOwnerProfile(req.authUser!) });
  });

  router.patch(
    '/preferences',
    requireAuth,
    asyncHandler<AuthenticatedRequest>(async (req, res) => {
      const parsed = updatePreferencesSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: {
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message ?? 'Invalid preference update',
            details: parsed.error.flatten(),
          },
        });
        return;
      }

      const current = req.authUser!;
      const data = parsed.data;
      const nextName = data.name ?? current.name;
      const nextEmail =
        data.email !== undefined ? normalizeEmail(data.email) : current.email;
      if (nextEmail && nextEmail !== normalizeEmail(current.email)) {
        const conflict = await db.get<{ id: string }>(
          'SELECT id FROM users WHERE LOWER(email) = ? AND id != ? LIMIT 1',
          nextEmail,
          current.id
        );
        if (conflict) {
          res.status(409).json({
            error: {
              code: 'EMAIL_ALREADY_EXISTS',
              message: 'Another account already uses this email address',
            },
          });
          return;
        }
      }
      const nextChatId =
        data.telegramChatId !== undefined ? data.telegramChatId : current.telegram_chat_id;
      const nextNotifyTelegram =
        data.notifyTelegram !== undefined
          ? data.notifyTelegram
            ? 1
            : 0
          : current.notify_telegram;
      const nextNotifyEmail =
        data.notifyEmail !== undefined ? (data.notifyEmail ? 1 : 0) : current.notify_email;
      const nextNotifyInApp =
        data.notifyInApp !== undefined ? (data.notifyInApp ? 1 : 0) : current.notify_in_app;
      const nextNotifyPush =
        data.notifyPush !== undefined ? (data.notifyPush ? 1 : 0) : current.notify_push;
      const nextAllowVoiceCalls =
        data.allowVoiceCalls !== undefined
          ? data.allowVoiceCalls
            ? 1
            : 0
          : current.allow_voice_calls;
      const nextAutoRecordCalls =
        data.autoRecordCalls !== undefined
          ? data.autoRecordCalls
            ? 1
            : 0
          : current.auto_record_calls;

      await db.run(
        `UPDATE users SET
          name = ?, email = ?, telegram_chat_id = ?,
          notify_telegram = ?, notify_email = ?, notify_push = ?, notify_in_app = ?,
          allow_voice_calls = ?, auto_record_calls = ?
        WHERE id = ?`,
        nextName,
        nextEmail,
        nextChatId,
        nextNotifyTelegram,
        nextNotifyEmail,
        nextNotifyPush,
        nextNotifyInApp,
        nextAllowVoiceCalls,
        nextAutoRecordCalls,
        current.id
      );

      const updated = await db.get<UserRow>(
        'SELECT * FROM users WHERE id = ?',
        current.id
      );
      if (!updated) throw new Error('Could not load updated profile');
      res.status(200).json({ user: toOwnerProfile(updated) });
    })
  );

  /* ------------------------------------------------------------------ */
  /* Web Push (100% free forever phone notifications)                    */
  /* ------------------------------------------------------------------ */

  // Public VAPID key so the browser can create a PushSubscription.
  router.get('/push/public-key', (_req: Request, res: Response) => {
    const configured = isPushConfigured(config);
    res.status(200).json({
      configured,
      publicKey: configured ? config.vapidPublicKey : null,
    });
  });

  // Saves (or refreshes) the current browser's PushSubscription for this owner.
  // Endpoints and keys are never returned to any client.
  router.post(
    '/push/subscribe',
    requireAuth,
    asyncHandler<AuthenticatedRequest>(async (req: AuthenticatedRequest, res: Response) => {
      const parsed = pushSubscriptionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: {
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message ?? 'Invalid push subscription payload',
            details: parsed.error.flatten(),
          },
        });
        return;
      }

      const saved = await savePushSubscription(
        db,
        req.authUser!.id,
        {
          endpoint: parsed.data.endpoint,
          p256dh: parsed.data.keys.p256dh,
          auth: parsed.data.keys.auth,
        },
        req.header('user-agent') ?? null
      );

      res.status(201).json({
        ok: true,
        subscription: { id: saved.id, createdAt: saved.created_at },
      });
    })
  );

  // Removes one device subscription (by endpoint) or all devices for this owner.
  router.delete(
    '/push/subscribe',
    requireAuth,
    asyncHandler<AuthenticatedRequest>(async (req: AuthenticatedRequest, res: Response) => {
      const rawBody = req.body as { endpoint?: unknown } | undefined;
      const bodyEndpoint = typeof rawBody?.endpoint === 'string' ? rawBody.endpoint.trim() : '';
      const queryEndpoint =
        typeof req.query.endpoint === 'string' ? req.query.endpoint.trim() : '';
      const endpoint = bodyEndpoint || queryEndpoint || undefined;

      const removed = await deletePushSubscriptions(db, req.authUser!.id, endpoint);
      res.status(200).json({ ok: true, removed });
    })
  );

  // Sends a sample notification to every saved device for the current owner.
  router.post(
    '/push/test',
    requireAuth,
    asyncHandler<AuthenticatedRequest>(async (req: AuthenticatedRequest, res: Response) => {
      if (!isPushConfigured(config)) {
        res.status(503).json({
          error: {
            code: 'PUSH_NOT_CONFIGURED',
            message:
              'Push alerts are not configured on the server yet. Add VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY to backend/.env and restart the backend.',
          },
        });
        return;
      }

      const result = await sendPushToUser(db, config, req.authUser!.id, TEST_PUSH_PAYLOAD);
      if (result.sent === 0 && result.failed === 0 && result.removed === 0) {
        res.status(400).json({
          error: {
            code: 'NO_PUSH_SUBSCRIPTIONS',
            message: 'No push-enabled devices saved yet. Enable push alerts on this device first.',
          },
        });
        return;
      }

      res.status(200).json({
        ok: result.sent > 0,
        sent: result.sent,
        failed: result.failed,
        removed: result.removed,
      });
    })
  );

  router.post(
    '/telegram/link-code',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      if (!config.telegramBotToken && !config.telegramBotUsername) {
        res.status(503).json({
          error: {
            code: 'TELEGRAM_NOT_CONFIGURED',
            message:
              'Telegram linking is not configured on the server yet. Add TELEGRAM_BOT_TOKEN to backend/.env and restart the backend.',
          },
        });
        return;
      }

      const botUsername = await resolveTelegramBotUsername(config);
      if (!botUsername) {
        res.status(503).json({
          error: {
            code: 'TELEGRAM_NOT_CONFIGURED',
            message:
              'Could not resolve the Telegram bot username. Check TELEGRAM_BOT_TOKEN (and optionally TELEGRAM_BOT_USERNAME) in backend/.env.',
          },
        });
        return;
      }

      const now = Date.now();
      const code = generateLinkCode();
      const expiresAt = new Date(now + 15 * 60 * 1000).toISOString();

      // Clean up expired codes globally and any previous code for this owner.
      await db.run(
        'DELETE FROM telegram_link_codes WHERE expires_at <= ?',
        new Date(now).toISOString()
      );
      await db.run(
        'DELETE FROM telegram_link_codes WHERE user_id = ?',
        req.authUser!.id
      );
      await db.run(
        'INSERT INTO telegram_link_codes (code, user_id, expires_at) VALUES (?, ?, ?)',
        code,
        req.authUser!.id,
        expiresAt
      );

      res.status(200).json({
        linkCode: code,
        expiresAt,
        botUsername,
        deepLinkUrl: `https://t.me/${botUsername}?start=${encodeURIComponent(code)}`,
      });
    })
  );

  return router;
}

export function createTelegramIntegrationRouter(
  db: Database,
  config: AppConfig,
  webhookLimiter: SlidingWindowRateLimiter
): Router {
  const router = Router();

  router.post(
    '/webhook',
    asyncHandler(async (req: Request, res: Response) => {
      // When a secret is configured, Telegram must echo it in this header.
      if (config.telegramWebhookSecret) {
        const provided = req.header('x-telegram-bot-api-secret-token') ?? '';
        if (!safeStringEqual(provided, config.telegramWebhookSecret)) {
          res.status(401).json({
            error: { code: 'UNAUTHORIZED', message: 'Invalid Telegram webhook secret' },
          });
          return;
        }
      }

      const body = req.body as {
        message?: { text?: string; chat?: { id?: number | string } };
      };
      const text = body?.message?.text?.trim();
      const chatId = body?.message?.chat?.id;
      if (!text || chatId === undefined || chatId === null || chatId === '') {
        res.status(200).json({ ok: true });
        return;
      }

      // Limit link attempts per chat so a stolen/guessed code cannot be brute-forced.
      const limit = webhookLimiter.consume(`telegram-start:${String(chatId)}`);
      if (!limit.allowed) {
        // Still answer 200 so Telegram does not retry the dropped update.
        res.status(200).json({ ok: true });
        return;
      }

      await processTelegramUpdate(db, config, body);

      res.status(200).json({ ok: true });
    })
  );

  return router;
}
