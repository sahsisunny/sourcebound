import {
  Router,
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import { rateLimit } from 'express-rate-limit';
import type pg from 'pg';
import { z } from 'zod';
import { answerQuestionStream } from '../chat/chatService.js';
import {
  deleteConversation,
  getConversationWithMessages,
  listConversations,
} from '../db/repos/conversationsRepo.js';
import { NotFoundError, UnauthorizedError } from '../lib/errors.js';
import { createAuthMiddleware } from '../middleware/auth.js';
import type { EmbeddingProvider } from '../providers/embeddings.js';
import type { LlmProvider } from '../providers/llm.js';

const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const CHAT_RATE_LIMIT_MAX = 60;

const uuidSchema = z.string().uuid();

const chatBodySchema = z.object({
  question: z.string().trim().min(1).max(2000),
  conversationId: z.string().uuid().optional(),
  documentId: z.string().uuid().optional(),
});

export interface ChatRouterDeps {
  pool: pg.Pool;
  embeddingProvider: EmbeddingProvider;
  llmProvider: LlmProvider;
  topK: number;
  minScore: number;
  enableRateLimit?: boolean;
}

function parseUuidOrThrowNotFound(rawId: unknown): string {
  const parsed = uuidSchema.safeParse(rawId);
  if (!parsed.success) {
    throw new NotFoundError('Conversation not found');
  }
  return parsed.data;
}

function requireUserId(req: Request): string {
  const userId = req.auth?.userId;
  if (!userId) {
    throw new UnauthorizedError('Authentication required');
  }
  return userId;
}

function writeSseEvent(res: Response, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/**
 * Creates the router for /chat (SSE streaming) and /conversations CRUD.
 */
export function createChatRouter(deps: ChatRouterDeps): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(deps.pool);
  const useRateLimit = deps.enableRateLimit ?? true;

  const chatRateLimiter = useRateLimit
    ? rateLimit({
        windowMs: RATE_LIMIT_WINDOW_MS,
        limit: CHAT_RATE_LIMIT_MAX,
        standardHeaders: true,
        legacyHeaders: false,
        message: { error: 'Too many chat requests, please try again later.' },
      })
    : (_req: Request, _res: Response, next: NextFunction) => {
        next();
      };

  router.post(
    '/chat',
    requireAuth,
    chatRateLimiter,
    (req: Request, res: Response, next: NextFunction) => {
      void (async () => {
        const userId = requireUserId(req);
        const body = chatBodySchema.parse(req.body);

        const abortController = new AbortController();
        res.on('close', () => {
          if (!res.writableEnded) {
            abortController.abort();
          }
        });

        let sseStarted = false;
        const ensureSseHeaders = (): void => {
          if (!sseStarted) {
            sseStarted = true;
            res.setHeader('Content-Type', 'text/event-stream');
            res.setHeader('Cache-Control', 'no-cache');
            res.setHeader('Connection', 'keep-alive');
            res.flushHeaders();
          }
        };

        try {
          const result = await answerQuestionStream({
            pool: deps.pool,
            embeddingProvider: deps.embeddingProvider,
            llmProvider: deps.llmProvider,
            userId,
            question: body.question,
            conversationId: body.conversationId,
            documentId: body.documentId,
            topK: deps.topK,
            minScore: deps.minScore,
            signal: abortController.signal,
            onToken: (token) => {
              if (!res.writableEnded) {
                ensureSseHeaders();
                writeSseEvent(res, 'token', { token });
              }
            },
          });

          if (!res.writableEnded) {
            ensureSseHeaders();
            writeSseEvent(res, 'done', result);
            res.end();
          }
        } catch (err) {
          if (!sseStarted) {
            throw err;
          }
          if (!res.writableEnded) {
            writeSseEvent(res, 'error', { error: 'Chat stream failed' });
            res.end();
          }
        }
      })().catch(next);
    },
  );

  router.get(
    '/conversations',
    requireAuth,
    (req: Request, res: Response, next: NextFunction) => {
      void (async () => {
        const userId = requireUserId(req);
        const conversations = await listConversations(deps.pool, userId);
        res.status(200).json({ conversations });
      })().catch(next);
    },
  );

  router.get(
    '/conversations/:id',
    requireAuth,
    (req: Request, res: Response, next: NextFunction) => {
      void (async () => {
        const userId = requireUserId(req);
        const conversationId = parseUuidOrThrowNotFound(req.params.id);
        const conversation = await getConversationWithMessages(
          deps.pool,
          userId,
          conversationId,
        );
        if (!conversation) {
          throw new NotFoundError('Conversation not found');
        }
        res.status(200).json({ conversation });
      })().catch(next);
    },
  );

  router.delete(
    '/conversations/:id',
    requireAuth,
    (req: Request, res: Response, next: NextFunction) => {
      void (async () => {
        const userId = requireUserId(req);
        const conversationId = parseUuidOrThrowNotFound(req.params.id);
        const deleted = await deleteConversation(
          deps.pool,
          userId,
          conversationId,
        );
        if (!deleted) {
          throw new NotFoundError('Conversation not found');
        }
        res.status(200).json({ deleted: true });
      })().catch(next);
    },
  );

  return router;
}
