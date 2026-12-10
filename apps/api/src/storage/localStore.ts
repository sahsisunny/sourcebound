import fs from 'node:fs/promises';
import path from 'node:path';

const SAFE_SEGMENT_RE = /^[a-zA-Z0-9_-]+$/;
const MAX_DISPLAY_NAME_LENGTH = 255;

/**
 * Sanitizes an uploaded filename by stripping directory paths, traversal
 * segments, and control characters, falling back to 'document.pdf'.
 */
export function sanitizeDisplayName(rawName: string): string {
  const withoutControl = rawName
    .split('')
    .filter((ch) => ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) !== 127)
    .join('');
  const normalizedSlashes = withoutControl.replace(/\\/g, '/');
  const baseName = path.posix.basename(normalizedSlashes);
  const withoutTraversal = baseName.replace(/\.\.+/g, '.').trim();
  const cleaned = withoutTraversal.replace(/^\/+|\/+$/g, '').trim();

  if (cleaned.length === 0 || cleaned === '.' || cleaned === '..') {
    return 'document.pdf';
  }

  return cleaned.slice(0, MAX_DISPLAY_NAME_LENGTH);
}

function assertSafePathSegment(segment: string, label: string): void {
  if (!SAFE_SEGMENT_RE.test(segment)) {
    throw new Error(`Invalid ${label} for local storage path`);
  }
}

function isEnoent(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code: unknown }).code === 'ENOENT'
  );
}

export type SupportedFileExt = 'pdf' | 'txt' | 'md' | 'docx';

/**
 * Local filesystem document store scoped by userId and versionId.
 */
export class LocalFileStore {
  private readonly baseDir: string;

  constructor(baseDir: string) {
    this.baseDir = path.resolve(baseDir);
  }

  private resolveSafePath(fileReference: string): string {
    const resolved = path.resolve(this.baseDir, fileReference);
    const relative = path.relative(this.baseDir, resolved);
    if (
      relative.length === 0 ||
      relative.startsWith('..') ||
      path.isAbsolute(relative)
    ) {
      throw new Error('File reference escapes storage base directory');
    }
    return resolved;
  }

  public async saveFile(
    userId: string,
    versionId: string,
    buffer: Buffer,
    ext: SupportedFileExt = 'pdf',
  ): Promise<string> {
    assertSafePathSegment(userId, 'userId');
    assertSafePathSegment(versionId, 'versionId');

    const fileReference = path.posix.join(userId, `${versionId}.${ext}`);
    const fullPath = this.resolveSafePath(fileReference);

    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, buffer);
    return fileReference;
  }

  public async savePdf(
    userId: string,
    versionId: string,
    buffer: Buffer,
  ): Promise<string> {
    return this.saveFile(userId, versionId, buffer, 'pdf');
  }

  public async readFile(fileReference: string): Promise<Buffer> {
    const fullPath = this.resolveSafePath(fileReference);
    return fs.readFile(fullPath);
  }

  public async readPdf(fileReference: string): Promise<Buffer> {
    return this.readFile(fileReference);
  }

  public async deleteFile(fileReference: string): Promise<void> {
    const fullPath = this.resolveSafePath(fileReference);
    try {
      await fs.unlink(fullPath);
    } catch (err) {
      if (!isEnoent(err)) {
        throw err;
      }
    }
  }

  public async deleteFileWithRetry(
    fileReference: string,
    maxAttempts = 3,
  ): Promise<void> {
    const attempts = Math.max(1, maxAttempts);
    let lastError: unknown;

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        await this.deleteFile(fileReference);
        return;
      } catch (err) {
        lastError = err;
        if (attempt < attempts) {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      }
    }

    throw lastError;
  }
}
