import crypto from 'node:crypto';
import type { CookieOptions, Request, Response } from 'express';
import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { AppConfig } from '../config.js';
import { toOwnerProfile, type UserRow } from '../db.js';
import {
  createAuthMiddleware,
  SESSION_COOKIE_NAME,
  type AuthenticatedRequest,
} from '../middleware/auth.js';
import {
  generateLinkCode,
  hashPassword,
  normalizePhone,
  signSessionToken,
  verifyPassword,
} from '../utils/crypto.js';
import { SlidingWindowRateLimiter } from '../utils/rateLimit.js';
import { verifyFirebaseIdToken } from '../services/firebase.js';
import {
  firebaseLoginSchema,
  loginSchema,
  registerSchema,
  updatePreferencesSchema,
} from '../utils/validate.js';

export function sessionCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 1000 * 60 * 60 * 24 * 30,
  };
}

export function createUserInDb(
  db: DatabaseSync,
  input: {
    name: string;
    phone: string;
    password: string;
    email?: string;
    telegramChatId?: string;
  }
): UserRow {
  const normalizedPhone = normalizePhone(input.phone);
  if (!normalizedPhone) {
    throw Object.assign(new Error('Invalid mobile number format'), {
      code: 'VALIDATION_ERROR',
      status: 400,
    });
  }

  const existing = db
    .prepare('SELECT id FROM users WHERE phone = ?')
    .get(normalizedPhone) as { id: string } | undefined;
  if (existing) {
    throw Object.assign(
      new Error('An account with this mobile number already exists'),
      { code: 'PHONE_ALREADY_EXISTS', status: 409 }
    );
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const passwordHash = hashPassword(input.password);

  db.prepare(
    `INSERT INTO users (
      id, name, phone, email, password_hash, telegram_chat_id,
      notify_telegram, notify_email, notify_in_app, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, 1, 1, 1, ?)`
  ).run(
    id,
    input.name.trim(),
    normalizedPhone,
    input.email ?? null,
    passwordHash,
    input.telegramChatId ?? null,
    now
  );

  return db.prepare('SELECT * FROM users WHERE id = ?').get(id) as unknown as UserRow;
}

export function createAuthRouter(
  db: DatabaseSync,
  config: AppConfig,
  authLimiter: SlidingWindowRateLimiter
): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(db, config);

  router.post('/register', (req: Request, res: Response) => {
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
      const userRow = createUserInDb(db, parsed.data);
      const token = signSessionToken(userRow.id, config.sessionSecret);
      res.cookie(SESSION_COOKIE_NAME, token, sessionCookieOptions());
      res.status(201).json({
        token,
        user: toOwnerProfile(userRow),
      });
    } catch (err) {
      const typed = err as { status?: number; code?: string; message?: string };
      res.status(typed.status ?? 500).json({
        error: {
          code: typed.code ?? 'INTERNAL_ERROR',
          message: typed.message ?? 'Could not create account',
        },
      });
    }
  });

  router.post('/login', (req: Request, res: Response) => {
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

    const userRow = db
      .prepare('SELECT * FROM users WHERE phone = ?')
      .get(normalizedPhone) as UserRow | undefined;

    if (!userRow || !verifyPassword(parsed.data.password, userRow.password_hash)) {
      res.status(401).json({
        error: { code: 'UNAUTHORIZED', message: 'Invalid mobile number or password' },
      });
      return;
    }

    const token = signSessionToken(userRow.id, config.sessionSecret);
    res.cookie(SESSION_COOKIE_NAME, token, sessionCookieOptions());
    res.status(200).json({
      token,
      user: toOwnerProfile(userRow),
    });
  });

  router.post('/firebase-login', async (req: Request, res: Response) => {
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
      let userRow = db
        .prepare('SELECT * FROM users WHERE firebase_uid = ?')
        .get(identity.uid) as UserRow | undefined;

      if (!userRow) {
        userRow = db
          .prepare('SELECT * FROM users WHERE LOWER(email) = ? LIMIT 1')
          .get(identity.email) as UserRow | undefined;
      }

      if (!userRow) {
        res.status(404).json({
          error: {
            code: 'USER_NOT_FOUND',
            message:
              'No ParkPing account is linked to this email address yet. Create your QR first or log in with your mobile number and add this email in Settings.',
          },
        });
        return;
      }

      // Bind firebase_uid on first successful Firebase Email Link login.
      if (!userRow.firebase_uid) {
        db.prepare('UPDATE users SET firebase_uid = ? WHERE id = ?').run(
          identity.uid,
          userRow.id
        );
        userRow = { ...userRow, firebase_uid: identity.uid };
      }

      const token = signSessionToken(userRow.id, config.sessionSecret);
      res.cookie(SESSION_COOKIE_NAME, token, sessionCookieOptions());
      res.status(200).json({
        token,
        user: toOwnerProfile(userRow),
      });
    } catch (err) {
      const typed = err as { status?: number; code?: string; message?: string };
      res.status(typed.status ?? 500).json({
        error: {
          code: typed.code ?? 'INTERNAL_ERROR',
          message: typed.message ?? 'Could not verify Firebase email login',
        },
      });
    }
  });

  router.post('/logout', (_req: Request, res: Response) => {
    res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    res.status(200).json({ ok: true });
  });

  router.get('/me', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    res.status(200).json({ user: toOwnerProfile(req.authUser!) });
  });

  router.patch('/preferences', requireAuth, (req: AuthenticatedRequest, res: Response) => {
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
    const nextEmail = data.email !== undefined ? data.email : current.email;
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

    db.prepare(
      `UPDATE users SET
        name = ?, email = ?, telegram_chat_id = ?,
        notify_telegram = ?, notify_email = ?, notify_in_app = ?
      WHERE id = ?`
    ).run(
      nextName,
      nextEmail,
      nextChatId,
      nextNotifyTelegram,
      nextNotifyEmail,
      nextNotifyInApp,
      current.id
    );

    const updated = db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(current.id) as unknown as UserRow;
    res.status(200).json({ user: toOwnerProfile(updated) });
  });

  router.post(
    '/telegram/link-code',
    requireAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const code = generateLinkCode();
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

      db.prepare('DELETE FROM telegram_link_codes WHERE user_id = ?').run(
        req.authUser!.id
      );
      db.prepare(
        'INSERT INTO telegram_link_codes (code, user_id, expires_at) VALUES (?, ?, ?)'
      ).run(code, req.authUser!.id, expiresAt);

      const botUsername = config.telegramBotUsername;
      const deepLinkUrl = botUsername
        ? `https://t.me/${botUsername}?start=${encodeURIComponent(code)}`
        : null;

      res.status(200).json({
        linkCode: code,
        expiresAt,
        botUsername,
        deepLinkUrl,
      });
    }
  );

  return router;
}

export function createTelegramIntegrationRouter(db: DatabaseSync): Router {
  const router = Router();

  router.post('/webhook', (req: Request, res: Response) => {
    const body = req.body as {
      message?: { text?: string; chat?: { id?: number | string } };
    };
    const text = body?.message?.text?.trim();
    const chatId = body?.message?.chat?.id;
    if (!text || chatId === undefined) {
      res.status(200).json({ ok: true });
      return;
    }

    const match = /^\/start\s+(LINK-[A-F0-9]+)$/i.exec(text);
    if (match?.[1]) {
      const linkCode = match[1].toUpperCase();
      const row = db
        .prepare('SELECT user_id, expires_at FROM telegram_link_codes WHERE code = ?')
        .get(linkCode) as { user_id: string; expires_at: string } | undefined;

      if (row && new Date(row.expires_at).getTime() > Date.now()) {
        db.prepare(
          'UPDATE users SET telegram_chat_id = ?, notify_telegram = 1 WHERE id = ?'
        ).run(String(chatId), row.user_id);
        db.prepare('DELETE FROM telegram_link_codes WHERE code = ?').run(linkCode);
      }
    }

    res.status(200).json({ ok: true });
  });

  return router;
}
