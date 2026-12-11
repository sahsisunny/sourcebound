import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import type pg from 'pg';
import { ZodError } from 'zod';
import { getEnv } from './config/env.js';
import { AppError } from './lib/errors.js';
import { logError, logInfo } from './lib/logger.js';
import { createCsrfMiddleware } from './middleware/csrf.js';
import { createAuthRouter } from './routes/auth.js';
import { createChatRouter } from './routes/chat.js';
import { createDocumentsRouter } from './routes/documents.js';
import {
  createEmbeddingProvider,
  type EmbeddingProvider,
} from './providers/embeddings.js';
import { createLlmProvider, type LlmProvider } from './providers/llm.js';
import { LocalFileStore } from './storage/localStore.js';

export interface AppDeps {
  checkDb: () => Promise<boolean>;
  pool?: pg.Pool;
  webOrigin?: string;
  isProd?: boolean;
  enableRateLimit?: boolean;
  fileStore?: LocalFileStore;
  maxUploadMb?: number;
  embeddingProvider?: EmbeddingProvider;
  llmProvider?: LlmProvider;
  retrievalTopK?: number;
  retrievalMinScore?: number;
}

/**
 * Creates and configures the Express application with health check, optional
 * auth/CSRF middleware, and central error handling.
 */
export function createApp(deps: AppDeps): express.Express {
  const env = getEnv();
  const webOrigin = deps.webOrigin ?? env.WEB_ORIGIN;
  const isProd = deps.isProd ?? env.NODE_ENV === 'production';
  const app = express();

  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    next();
  });

  app.use((req: Request, res: Response, next: NextFunction) => {
    const startedAt = Date.now();
    res.on('finish', () => {
      if (req.path === '/health' && res.statusCode < 400) {
        return;
      }
      const reqKeys =
        req.body && typeof req.body === 'object' && !Array.isArray(req.body)
          ? Object.keys(req.body as Record<string, unknown>).join(',')
          : '';
      const contentType = String(res.getHeader('content-type') ?? '');
      const resType = contentType.includes('text/event-stream')
        ? 'sse'
        : contentType.includes('application/json')
          ? 'json'
          : contentType
            ? contentType.split(';')[0] ?? ''
            : '';

      logInfo('http.request', {
        method: req.method,
        path: req.path,
        statusCode: res.statusCode,
        durationMs: Date.now() - startedAt,
        ...(reqKeys ? { reqKeys } : {}),
        ...(resType ? { resType } : {}),
      });
    });
    next();
  });

  app.use(express.json());
  app.use(cookieParser());
  app.use(
    cors({
      origin: webOrigin,
      credentials: true,
    }),
  );

  app.get('/health', async (_req: Request, res: Response) => {
    let connected = false;
    try {
      connected = await deps.checkDb();
    } catch {
      connected = false;
    }

    if (connected) {
      res.status(200).json({ status: 'ok', db: 'connected' });
      return;
    }

    res.status(503).json({ status: 'degraded', db: 'disconnected' });
  });

  if (deps.pool) {
    const fileStore = deps.fileStore ?? new LocalFileStore(env.UPLOAD_DIR);
    app.use(createCsrfMiddleware(webOrigin));
    app.use(
      '/auth',
      createAuthRouter({
        pool: deps.pool,
        isProd,
        enableRateLimit: deps.enableRateLimit,
        fileStore,
      }),
    );
    app.use(
      '/documents',
      createDocumentsRouter({
        pool: deps.pool,
        fileStore,
        maxUploadMb: deps.maxUploadMb ?? env.MAX_UPLOAD_MB,
        enableRateLimit: deps.enableRateLimit,
      }),
    );
    app.use(
      '/',
      createChatRouter({
        pool: deps.pool,
        embeddingProvider:
          deps.embeddingProvider ?? createEmbeddingProvider(env),
        llmProvider: deps.llmProvider ?? createLlmProvider(env),
        topK: deps.retrievalTopK ?? env.RETRIEVAL_TOP_K,
        minScore: deps.retrievalMinScore ?? env.RETRIEVAL_MIN_SCORE,
        enableRateLimit: deps.enableRateLimit,
      }),
    );
  }

  // Central error handler: never leak stack traces or internal details
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      logError('http.app_error', {
        method: req.method,
        path: req.path,
        statusCode: err.statusCode,
        code: err.code,
      });
      res.status(err.statusCode).json({ error: err.message, code: err.code });
      return;
    }

    if (err instanceof ZodError) {
      const firstIssue = err.issues[0];
      logError('http.validation_error', {
        method: req.method,
        path: req.path,
        issueCount: err.issues.length,
      });
      res.status(400).json({
        error: firstIssue ? firstIssue.message : 'Invalid request payload',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    logError('http.unhandled_error', {
      method: req.method,
      path: req.path,
      name: err instanceof Error ? err.name : 'UnknownError',
    });
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
