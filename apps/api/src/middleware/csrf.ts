import type { NextFunction, Request, Response } from 'express';
import { ForbiddenError } from '../lib/errors.js';

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Validates Origin/Referer on state-changing requests against the configured
 * webOrigin to mitigate cross-site request forgery.
 */
export function createCsrfMiddleware(
  webOrigin: string,
): (req: Request, res: Response, next: NextFunction) => void {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!STATE_CHANGING_METHODS.has(req.method.toUpperCase())) {
      next();
      return;
    }

    const originHeader = req.get('origin');
    if (originHeader !== undefined) {
      if (originHeader !== webOrigin) {
        next(new ForbiddenError('Invalid request origin'));
        return;
      }
      next();
      return;
    }

    const refererHeader = req.get('referer');
    if (refererHeader !== undefined) {
      if (!refererHeader.startsWith(webOrigin)) {
        next(new ForbiddenError('Invalid request origin'));
        return;
      }
    }

    next();
  };
}
