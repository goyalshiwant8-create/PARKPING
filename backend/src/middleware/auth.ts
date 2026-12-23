import type { NextFunction, Request, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { AppConfig } from '../config.js';
import type { UserRow } from '../db.js';
import { verifySessionToken } from '../utils/crypto.js';

export const SESSION_COOKIE_NAME = 'parkping_session';

export interface AuthenticatedRequest extends Request {
  authUser?: UserRow;
}

export function extractSessionToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }

  const cookieToken = (req.cookies as Record<string, unknown> | undefined)?.[
    SESSION_COOKIE_NAME
  ];
  if (typeof cookieToken === 'string' && cookieToken.trim()) {
    return cookieToken.trim();
  }

  return null;
}

export function createAuthMiddleware(db: DatabaseSync, config: AppConfig) {
  const findUserStmt = db.prepare('SELECT * FROM users WHERE id = ?');

  return function requireAuth(
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ): void {
    const token = extractSessionToken(req);
    if (!token) {
      res.status(401).json({
        error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
      });
      return;
    }

    const userId = verifySessionToken(token, config.sessionSecret);
    if (!userId) {
      res.status(401).json({
        error: { code: 'UNAUTHORIZED', message: 'Invalid or expired session token' },
      });
      return;
    }

    const user = findUserStmt.get(userId) as UserRow | undefined;
    if (!user) {
      res.status(401).json({
        error: { code: 'UNAUTHORIZED', message: 'Account not found' },
      });
      return;
    }

    req.authUser = user;
    next();
  };
}
