import crypto from 'node:crypto';
import {
  Router,
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import { rateLimit } from 'express-rate-limit';
import multer from 'multer';
import type pg from 'pg';
import { z } from 'zod';
import {
  createDocumentWithVersion,
  createNewVersionForDocument,
  deleteDocumentCompletely,
  findDocumentByContentHash,
  findDocumentByDisplayName,
  getActiveVersionFile,
  getDocumentById,
  listDocuments,
  retryFailedVersion,
} from '../db/repos/documentsRepo.js';
import {
  AppError,
  NotFoundError,
  ValidationError,
} from '../lib/errors.js';
import { logError, logInfo } from '../lib/logger.js';
import { createAuthMiddleware } from '../middleware/auth.js';
import {
  type LocalFileStore,
  sanitizeDisplayName,
  type SupportedFileExt,
} from '../storage/localStore.js';

const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const UPLOAD_RATE_LIMIT_MAX = 30;
const PDF_MAGIC_HEADER = '%PDF-';
const ZIP_MAGIC_BYTES = [0x50, 0x4b, 0x03, 0x04] as const;
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

const uuidSchema = z.string().uuid();
const uploadModeSchema = z.enum(['replace', 'keep_both']).optional();

function hasZipMagicBytes(buffer: Buffer): boolean {
  if (buffer.length < ZIP_MAGIC_BYTES.length) {
    return false;
  }
  return ZIP_MAGIC_BYTES.every((byte, idx) => buffer[idx] === byte);
}

function hasDisallowedBinaryBytes(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      code === 0 ||
      code === 127 ||
      (code < 32 && code !== 9 && code !== 10 && code !== 13)
    ) {
      return true;
    }
  }
  return false;
}

function validateUploadedFile(
  file: Express.Multer.File | undefined,
): { file: Express.Multer.File; ext: SupportedFileExt } {
  if (!file || file.buffer.length === 0) {
    throw new ValidationError('Uploaded file is empty.');
  }

  const header = file.buffer
    .subarray(0, PDF_MAGIC_HEADER.length)
    .toString('ascii');
  if (header === PDF_MAGIC_HEADER) {
    return { file, ext: 'pdf' };
  }

  const lowerName = file.originalname.toLowerCase();
  if (lowerName.endsWith('.docx')) {
    if (!hasZipMagicBytes(file.buffer)) {
      throw new ValidationError(
        'Invalid DOCX file. File signature does not match a valid DOCX archive.',
      );
    }
    return { file, ext: 'docx' };
  }

  const isTxt = lowerName.endsWith('.txt');
  const isMd = lowerName.endsWith('.md') || lowerName.endsWith('.markdown');
  if (!isTxt && !isMd) {
    throw new ValidationError(
      'Invalid file type. Only valid PDF, TXT, Markdown, and DOCX files are accepted.',
    );
  }

  let decoded: string;
  try {
    decoded = utf8Decoder.decode(file.buffer);
  } catch {
    throw new ValidationError(
      'Invalid text file. File must be valid UTF-8 text.',
    );
  }

  if (hasDisallowedBinaryBytes(decoded)) {
    throw new ValidationError(
      'Invalid file type. Binary content is not allowed in text or Markdown files.',
    );
  }

  if (decoded.trim().length === 0) {
    throw new ValidationError('Uploaded file is empty.');
  }

  return { file, ext: isTxt ? 'txt' : 'md' };
}

function contentTypeForReference(fileReference: string): string {
  const lower = fileReference.toLowerCase();
  if (lower.endsWith('.txt')) {
    return 'text/plain; charset=utf-8';
  }
  if (lower.endsWith('.md')) {
    return 'text/markdown; charset=utf-8';
  }
  if (lower.endsWith('.docx')) {
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }
  return 'application/pdf';
}

export interface DocumentsRouterDeps {
  pool: pg.Pool;
  fileStore: LocalFileStore;
  maxUploadMb: number;
  enableRateLimit?: boolean;
}

function parseUuidOrThrowNotFound(rawId: unknown): string {
  const parsed = uuidSchema.safeParse(rawId);
  if (!parsed.success) {
    throw new NotFoundError('Document not found');
  }
  return parsed.data;
}

/**
 * Creates the /documents router for uploading, listing, inspecting,
 * downloading, and retrying PDF documents.
 */
export function createDocumentsRouter(deps: DocumentsRouterDeps): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(deps.pool);
  const useRateLimit = deps.enableRateLimit ?? true;

  const uploadRateLimiter = useRateLimit
    ? rateLimit({
        windowMs: RATE_LIMIT_WINDOW_MS,
        limit: UPLOAD_RATE_LIMIT_MAX,
        standardHeaders: true,
        legacyHeaders: false,
        message: { error: 'Too many uploads, please try again later.' },
      })
    : (_req: Request, _res: Response, next: NextFunction) => {
        next();
      };

  const maxFileBytes = Math.floor(deps.maxUploadMb * 1024 * 1024);
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: maxFileBytes,
      files: 1,
    },
  });

  const handleSingleUpload = (
    req: Request,
    res: Response,
    next: NextFunction,
  ): void => {
    upload.single('file')(req, res, (err: unknown) => {
      if (!err) {
        next();
        return;
      }
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          next(
            new AppError(
              413,
              'FILE_TOO_LARGE',
              `File exceeds the ${deps.maxUploadMb} MB limit.`,
            ),
          );
          return;
        }
        next(new ValidationError('Invalid file upload request.'));
        return;
      }
      next(err);
    });
  };

  router.use(requireAuth);

  router.post(
    '/upload',
    uploadRateLimiter,
    handleSingleUpload,
    (req: Request, res: Response, next: NextFunction) => {
      void (async () => {
        const userId = req.auth!.userId;
        const { file, ext } = validateUploadedFile(req.file);

        const rawBody = req.body as { mode?: unknown } | undefined;
        const rawMode = rawBody?.mode === '' ? undefined : rawBody?.mode;
        const parsedMode = uploadModeSchema.safeParse(rawMode);
        if (!parsedMode.success) {
          throw new ValidationError('Invalid upload mode.');
        }
        const mode = parsedMode.data;

        const displayName = sanitizeDisplayName(file.originalname);
        const contentHash = crypto
          .createHash('sha256')
          .update(file.buffer)
          .digest('hex');

        const existing = await findDocumentByDisplayName(
          deps.pool,
          userId,
          displayName,
        );
        const existingByHash = await findDocumentByContentHash(
          deps.pool,
          userId,
          contentHash,
        );

        if (existing && !mode) {
          res.status(409).json({
            error: existingByHash
              ? 'A document with this name and identical content already exists.'
              : 'A document with this name already exists.',
            code: 'DUPLICATE_NAME',
            existingDocumentId: existing.id,
            displayName,
            ...(existingByHash ? { identicalContent: true } : {}),
          });
          return;
        }

        if (!existing && existingByHash && !mode) {
          res.status(409).json({
            error: `Identical content already exists in "${existingByHash.displayName}".`,
            code: 'DUPLICATE_CONTENT',
            existingDocumentId: existingByHash.id,
            displayName: existingByHash.displayName,
            identicalContent: true,
          });
          return;
        }

        const versionId = crypto.randomUUID();

        const fileReference = await deps.fileStore.saveFile(
          userId,
          versionId,
          file.buffer,
          ext,
        );

        try {
          const document =
            mode === 'replace' && existing
              ? await createNewVersionForDocument(deps.pool, userId, {
                  documentId: existing.id,
                  versionId,
                  fileReference,
                  contentHash,
                })
              : await createDocumentWithVersion(deps.pool, userId, {
                  versionId,
                  displayName,
                  fileReference,
                  contentHash,
                });

          if (!document) {
            throw new NotFoundError('Document not found');
          }

          logInfo('document.uploaded', {
            documentId: document.id,
            versionId,
            userId,
          });

          res.status(202).json({ document });
        } catch (err) {
          await deps.fileStore.deleteFile(fileReference).catch(() => undefined);
          throw err;
        }
      })().catch(next);
    },
  );

  router.post(
    '/:id/versions',
    uploadRateLimiter,
    handleSingleUpload,
    (req: Request, res: Response, next: NextFunction) => {
      void (async () => {
        const userId = req.auth!.userId;
        const documentId = parseUuidOrThrowNotFound(req.params.id);
        const { file, ext } = validateUploadedFile(req.file);

        const contentHash = crypto
          .createHash('sha256')
          .update(file.buffer)
          .digest('hex');
        const versionId = crypto.randomUUID();

        const fileReference = await deps.fileStore.saveFile(
          userId,
          versionId,
          file.buffer,
          ext,
        );

        try {
          const document = await createNewVersionForDocument(deps.pool, userId, {
            documentId,
            versionId,
            fileReference,
            contentHash,
          });

          if (!document) {
            throw new NotFoundError('Document not found');
          }

          logInfo('document.version_uploaded', {
            documentId: document.id,
            versionId,
            userId,
          });

          res.status(202).json({ document });
        } catch (err) {
          await deps.fileStore.deleteFile(fileReference).catch(() => undefined);
          throw err;
        }
      })().catch(next);
    },
  );

  router.get('/', (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      const documents = await listDocuments(deps.pool, req.auth!.userId);
      res.status(200).json({ documents });
    })().catch(next);
  });

  router.get('/:id', (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      const documentId = parseUuidOrThrowNotFound(req.params.id);
      const document = await getDocumentById(
        deps.pool,
        req.auth!.userId,
        documentId,
      );
      if (!document) {
        throw new NotFoundError('Document not found');
      }
      res.status(200).json({ document });
    })().catch(next);
  });

  router.get(
    '/:id/download',
    (req: Request, res: Response, next: NextFunction) => {
      void (async () => {
        const documentId = parseUuidOrThrowNotFound(req.params.id);
        const file = await getActiveVersionFile(
          deps.pool,
          req.auth!.userId,
          documentId,
        );
        if (!file) {
          throw new NotFoundError('Document not found');
        }

        const buffer = await deps.fileStore.readFile(file.fileReference);
        const safeName = sanitizeDisplayName(file.displayName).replace(
          /"/g,
          '',
        );

        res.setHeader(
          'Content-Type',
          contentTypeForReference(file.fileReference),
        );
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${safeName}"`,
        );
        res.status(200).send(buffer);
      })().catch(next);
    },
  );

  router.post(
    '/:id/retry',
    (req: Request, res: Response, next: NextFunction) => {
      void (async () => {
        const documentId = parseUuidOrThrowNotFound(req.params.id);
        const result = await retryFailedVersion(
          deps.pool,
          req.auth!.userId,
          documentId,
        );

        if (result.outcome === 'not_found') {
          throw new NotFoundError('Document not found');
        }
        if (result.outcome === 'not_failed') {
          throw new ValidationError('Only failed documents can be retried.');
        }

        logInfo('document.retried', {
          documentId: result.document.id,
          versionId: result.document.latestVersionId,
          userId: req.auth!.userId,
        });

        res.status(202).json({ document: result.document });
      })().catch(next);
    },
  );

  router.delete('/:id', (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      const userId = req.auth!.userId;
      const documentId = parseUuidOrThrowNotFound(req.params.id);
      const deleted = await deleteDocumentCompletely(
        deps.pool,
        userId,
        documentId,
      );
      if (!deleted) {
        throw new NotFoundError('Document not found');
      }

      try {
        for (const ref of deleted.fileReferences) {
          await deps.fileStore.deleteFileWithRetry(ref);
        }
      } catch (err) {
        logError('document.delete_file_failed', {
          documentId,
          userId,
          errorName: err instanceof Error ? err.name : 'UnknownError',
        });
        res.status(500).json({
          error:
            'Document removed from library, but file deletion failed. Please retry.',
        });
        return;
      }

      logInfo('document.deleted', { documentId, userId });
      res.status(204).send();
    })().catch(next);
  });

  return router;
}
