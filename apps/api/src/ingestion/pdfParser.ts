import {
  getDocument,
  PasswordException,
} from 'pdfjs-dist/legacy/build/pdf.mjs';

export type PdfParseErrorCode =
  | 'encrypted'
  | 'corrupt'
  | 'page_limit'
  | 'scanned'
  | 'timeout';

/**
 * Typed error thrown during PDF parsing with user-safe failure reason.
 */
export class PdfParseError extends Error {
  public readonly code: PdfParseErrorCode;

  constructor(code: PdfParseErrorCode, message: string) {
    super(message);
    this.name = 'PdfParseError';
    this.code = code;
    Object.setPrototypeOf(this, PdfParseError.prototype);
  }
}

export interface PdfTextItem {
  str: string;
  x: number;
  y: number;
  width: number;
}

export interface ParsedPdfPage {
  pageNumber: number;
  items: PdfTextItem[];
}

export interface ParsedPdfResult {
  pageCount: number;
  pages: ParsedPdfPage[];
}

export interface ParsePdfOptions {
  maxPages: number;
  timeoutMs: number;
}

function isPasswordError(err: unknown): boolean {
  if (err instanceof PasswordException) {
    return true;
  }
  return (
    typeof err === 'object' &&
    err !== null &&
    'name' in err &&
    (err as { name: unknown }).name === 'PasswordException'
  );
}

/**
 * Parses a PDF buffer into page-indexed positioned text items, enforcing
 * page limits, parse timeouts, and readable error mapping for corrupt,
 * encrypted, and scanned PDFs.
 */
export async function parsePdfBuffer(
  buffer: Buffer,
  opts: ParsePdfOptions,
): Promise<ParsedPdfResult> {
  const loadingTask = getDocument({
    data: new Uint8Array(buffer),
    verbosity: 0,
  });

  // Prevent unhandled rejection if timeout wins the race before promise settles.
  loadingTask.promise.catch(() => undefined);

  let timer: NodeJS.Timeout | undefined;
  let timedOut = false;
  const startedAt = Date.now();

  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      void loadingTask.destroy().catch(() => undefined);
      reject(
        new PdfParseError(
          'timeout',
          'PDF parsing timed out before completing.',
        ),
      );
    }, opts.timeoutMs);
  });

  const parsePromise = (async (): Promise<ParsedPdfResult> => {
    const pdf = await loadingTask.promise;

    if (pdf.numPages > opts.maxPages) {
      throw new PdfParseError(
        'page_limit',
        `PDF has ${pdf.numPages} pages, which exceeds the ${opts.maxPages}-page limit.`,
      );
    }

    const pages: ParsedPdfPage[] = [];
    let totalNonWhitespaceChars = 0;

    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      if (timedOut || Date.now() - startedAt >= opts.timeoutMs) {
        throw new PdfParseError(
          'timeout',
          'PDF parsing timed out before completing.',
        );
      }

      const page = await pdf.getPage(pageNumber);
      const textContent = await page.getTextContent();
      const items: PdfTextItem[] = [];

      for (const rawItem of textContent.items) {
        if (!('str' in rawItem)) {
          continue;
        }
        const trimmed = rawItem.str.trim();
        if (trimmed.length === 0) {
          continue;
        }

        totalNonWhitespaceChars += trimmed.length;
        const transform = Array.isArray(rawItem.transform)
          ? rawItem.transform
          : [];
        const x = typeof transform[4] === 'number' ? transform[4] : 0;
        const y = typeof transform[5] === 'number' ? transform[5] : 0;
        const width = typeof rawItem.width === 'number' ? rawItem.width : 0;

        items.push({
          str: rawItem.str,
          x,
          y,
          width,
        });
      }

      pages.push({ pageNumber, items });
    }

    if (totalNonWhitespaceChars === 0) {
      throw new PdfParseError(
        'scanned',
        'No readable text found. This appears to be a scanned or image-only PDF.',
      );
    }

    return {
      pageCount: pdf.numPages,
      pages,
    };
  })();

  try {
    return await Promise.race([parsePromise, timeoutPromise]);
  } catch (err) {
    if (err instanceof PdfParseError) {
      throw err;
    }
    if (isPasswordError(err)) {
      throw new PdfParseError(
        'encrypted',
        'This PDF is encrypted or password-protected. Please upload an unlocked copy.',
      );
    }
    throw new PdfParseError(
      'corrupt',
      'This file is corrupt or not a valid PDF.',
    );
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    await loadingTask.destroy().catch(() => undefined);
  }
}
