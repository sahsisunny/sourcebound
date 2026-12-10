import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type pg from 'pg';
import { findSessionByTokenHash } from '../db/repos/authRepo.js';
import { UnauthorizedError } from '../lib/errors.js';

export const SESSION_COOKIE = 'sb_session';

/**
 * Computes the SHA-256 hex digest of a raw session token.
 */
export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/**
 * Middleware that authenticates requests using the httpOnly session cookie,
 * populating req.auth from the database session record.
 */
export function createAuthMiddleware(
  pool: pg.Pool,
): (req: Request, res: Response, next: NextFunction) => void {
  return (req: Request, _res: Response, next: NextFunction) => {
    void (async () => {
      const rawToken: unknown = req.cookies?.[SESSION_COOKIE];
      if (typeof rawToken !== 'string' || rawToken.length === 0) {
        throw new UnauthorizedError('Authentication required');
      }

      const tokenHash = hashToken(rawToken);
      const session = await findSessionByTokenHash(pool, tokenHash);
      if (!session) {
        throw new UnauthorizedError('Invalid or expired session');
      }

      req.auth = {
        userId: session.userId,
        email: session.email,
        sessionId: session.sessionId,
        tokenHash,
      };
      next();
    })().catch(next);
  };
}
