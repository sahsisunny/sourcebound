import type {} from 'express';

export interface AuthContext {
  userId: string;
  email: string;
  sessionId: string;
  tokenHash: string;
}

declare module 'express-serve-static-core' {
  interface Request {
    auth?: AuthContext;
  }
}
