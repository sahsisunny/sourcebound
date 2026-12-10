import {
  type DocumentChunk,
  flushProseSegments,
  type ProseSegment,
  splitMarkdownTableLines,
} from './chunker.js';
import { PdfParseError } from './pdfParser.js';

const utf8Decoder = new TextDecoder('utf-8', { fatal: true });
const MD_SEPARATOR_RE =
  /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/;

function isTableRowLine(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.length > 0 && trimmed.includes('|');
}

/**
 * Parses and chunks a UTF-8 plain text or Markdown buffer into page-1
 * prose and intact Markdown table chunks.
 */
export function parseAndChunkTextBuffer(buffer: Buffer): {
  pageCount: number;
  chunks: DocumentChunk[];
} {
  let rawText: string;
  try {
    rawText = utf8Decoder.decode(buffer);
  } catch {
    throw new PdfParseError(
      'corrupt',
      'This file is not valid UTF-8 text.',
    );
  }

  const normalized = rawText
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n');
  if (normalized.trim().length === 0) {
    throw new PdfParseError('scanned', 'No readable text found in this file.');
  }

  const lines = normalized.split('\n');
  const chunks: DocumentChunk[] = [];
  let proseBuffer: ProseSegment[] = [];
  let idx = 0;

  while (idx < lines.length) {
    const headerLine = lines[idx] ?? '';
    const separatorLine = lines[idx + 1];
    const firstDataLine = lines[idx + 2];

    if (
      isTableRowLine(headerLine) &&
      separatorLine !== undefined &&
      MD_SEPARATOR_RE.test(separatorLine) &&
      firstDataLine !== undefined &&
      isTableRowLine(firstDataLine)
    ) {
      if (proseBuffer.length > 0) {
        chunks.push(...flushProseSegments(proseBuffer));
        proseBuffer = [];
      }

      const dataLines: string[] = [];
      let rowIdx = idx + 2;
      while (rowIdx < lines.length && isTableRowLine(lines[rowIdx] ?? '')) {
        dataLines.push((lines[rowIdx] ?? '').trim());
        rowIdx += 1;
      }

      chunks.push(
        ...splitMarkdownTableLines(
          headerLine.trim(),
          separatorLine.trim(),
          dataLines,
          1,
        ),
      );
      idx = rowIdx;
    } else {
      if (headerLine.trim().length > 0) {
        proseBuffer.push({ pageNumber: 1, text: headerLine });
      }
      idx += 1;
    }
  }

  if (proseBuffer.length > 0) {
    chunks.push(...flushProseSegments(proseBuffer));
  }

  if (chunks.length === 0) {
    throw new PdfParseError('scanned', 'No readable text found in this file.');
  }

  return { pageCount: 1, chunks };
}

