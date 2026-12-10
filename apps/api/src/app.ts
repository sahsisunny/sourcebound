import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import { getEnv } from './config/env.js';

export interface AppDeps {
  checkDb: () => Promise<boolean>;
}

/**
 * Creates and configures the Express application with health check and central
 * error handling.
 */
export function createApp(deps: AppDeps): express.Express {
  const env = getEnv();
  const app = express();

  app.use(express.json());
  app.use(cookieParser());
  app.use(
    cors({
      origin: env.WEB_ORIGIN,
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

  // Central error handler: never leak stack traces or internal details
  app.use((_err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
