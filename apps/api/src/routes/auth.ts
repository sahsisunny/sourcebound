import crypto from 'node:crypto';
import bcryptjs from 'bcryptjs';
import {
  Router,
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import { rateLimit } from 'express-rate-limit';
import type pg from 'pg';
import { z } from 'zod';
import {
  createSession,
  createUser,
  deleteAccountCompletely,
  deleteSessionByTokenHash,
  findUserByEmail,
} from '../db/repos/authRepo.js';
import { ConflictError, UnauthorizedError } from '../lib/errors.js';
import { logInfo } from '../lib/logger.js';
import {
  createAuthMiddleware,
  hashToken,
  SESSION_COOKIE,
} from '../middleware/auth.js';
import type { LocalFileStore } from '../storage/localStore.js';

const BCRYPT_ROUNDS = 10;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_RATE_LIMIT_MAX = 20;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
// Pre-computed valid bcrypt hash used to equalize timing when user does not exist.
const DUMMY_PASSWORD_HASH =
  '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';

const signupSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(8).max(128),
});

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1).max(128),
});

export interface AuthRouterDeps {
  pool: pg.Pool;
  isProd: boolean;
  enableRateLimit?: boolean;
  fileStore?: LocalFileStore;
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code: unknown }).code === '23505'
  );
}

async function issueSessionCookie(
  pool: pg.Pool,
  res: Response,
  userId: string,
  isProd: boolean,
): Promise<string> {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  const session = await createSession(pool, {
    userId,
    tokenHash,
    expiresAt,
  });

  res.cookie(SESSION_COOKIE, rawToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProd,
    path: '/',
    maxAge: SESSION_TTL_MS,
  });

  return session.id;
}

function resolveRateLimitMax(): number {
  const raw = process.env.RATE_LIMIT_MAX;
  if (!raw) {
    return DEFAULT_RATE_LIMIT_MAX;
  }
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0
    ? parsed
    : DEFAULT_RATE_LIMIT_MAX;
}

/**
 * Creates the /auth router with signup, login, logout, and session inspection.
 */
export function createAuthRouter(deps: AuthRouterDeps): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(deps.pool);
  const useRateLimit = deps.enableRateLimit ?? true;

  const authRateLimiter = useRateLimit
    ? rateLimit({
        windowMs: RATE_LIMIT_WINDOW_MS,
        limit: resolveRateLimitMax(),
        standardHeaders: true,
        legacyHeaders: false,
        message: { error: 'Too many attempts, please try again later.' },
      })
    : (_req: Request, _res: Response, next: NextFunction) => {
        next();
      };

  router.post(
    '/signup',
    authRateLimiter,
    (req: Request, res: Response, next: NextFunction) => {
      void (async () => {
        const { email, password } = signupSchema.parse(req.body);
        const passwordHash = await bcryptjs.hash(password, BCRYPT_ROUNDS);

        let user: { id: string; email: string };
        try {
          user = await createUser(deps.pool, { email, passwordHash });
        } catch (err) {
          if (isUniqueViolation(err)) {
            throw new ConflictError(
              'Unable to create account with those details',
            );
          }
          throw err;
        }

        const sessionId = await issueSessionCookie(
          deps.pool,
          res,
          user.id,
          deps.isProd,
        );
        logInfo('auth.signup', { userId: user.id, sessionId });

        res.status(201).json({
          user: { id: user.id, email: user.email },
        });
      })().catch(next);
    },
  );

  router.post(
    '/login',
    authRateLimiter,
    (req: Request, res: Response, next: NextFunction) => {
      void (async () => {
        const { email, password } = loginSchema.parse(req.body);
        const user = await findUserByEmail(deps.pool, email);

        const hashToCompare = user ? user.passwordHash : DUMMY_PASSWORD_HASH;
        const passwordMatches = await bcryptjs.compare(password, hashToCompare);

        if (!user || !passwordMatches) {
          throw new UnauthorizedError('Invalid email or password');
        }

        const sessionId = await issueSessionCookie(
          deps.pool,
          res,
          user.id,
          deps.isProd,
        );
        logInfo('auth.login', { userId: user.id, sessionId });

        res.status(200).json({
          user: { id: user.id, email: user.email },
        });
      })().catch(next);
    },
  );

  router.post(
    '/logout',
    requireAuth,
    (req: Request, res: Response, next: NextFunction) => {
      void (async () => {
        const auth = req.auth;
        if (!auth) {
          throw new UnauthorizedError('Authentication required');
        }

        await deleteSessionByTokenHash(deps.pool, auth.userId, auth.tokenHash);
        res.clearCookie(SESSION_COOKIE, { path: '/' });
        logInfo('auth.logout', { userId: auth.userId, sessionId: auth.sessionId });

        res.status(204).send();
      })().catch(next);
    },
  );

  router.get('/me', requireAuth, (req: Request, res: Response) => {
    const auth = req.auth;
    if (!auth) {
      throw new UnauthorizedError('Authentication required');
    }

    res.status(200).json({
      user: { id: auth.userId, email: auth.email },
    });
  });

  router.delete(
    '/account',
    requireAuth,
    (req: Request, res: Response, next: NextFunction) => {
      void (async () => {
        const auth = req.auth;
        if (!auth) {
          throw new UnauthorizedError('Authentication required');
        }

        const { fileReferences } = await deleteAccountCompletely(
          deps.pool,
          auth.userId,
        );

        if (deps.fileStore) {
          for (const ref of fileReferences) {
            await deps.fileStore.deleteFileWithRetry(ref);
          }
        }

        res.clearCookie(SESSION_COOKIE, { path: '/' });
        logInfo('auth.account_deleted', { userId: auth.userId });

        res.status(204).send();
      })().catch(next);
    },
  );

  return router;
}
