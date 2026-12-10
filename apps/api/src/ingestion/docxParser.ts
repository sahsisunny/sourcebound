import mammoth from 'mammoth';
import {
  type DocumentChunk,
  flushProseSegments,
  type ProseSegment,
  splitMarkdownTableLines,
} from './chunker.js';
import { PdfParseError } from './pdfParser.js';

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

function stripHtmlTags(html: string): string {
  const withBreaks = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|h[1-6]|li|div|blockquote)>/gi, '\n');
  return decodeHtmlEntities(withBreaks.replace(/<[^>]+>/g, ' '))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .trim();
}

function extractTableChunks(tableHtml: string): DocumentChunk[] {
  const rows: string[][] = [];
  const rowMatches = tableHtml.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi);
  for (const rowMatch of rowMatches) {
    const cells: string[] = [];
    const cellMatches = rowMatch[1]!.matchAll(
      /<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi,
    );
    for (const cellMatch of cellMatches) {
      cells.push(
        stripHtmlTags(cellMatch[1]!).replace(/\n+/g, ' ').replace(/\|/g, '\\|'),
      );
    }
    if (cells.length > 0) {
      rows.push(cells);
    }
  }

  if (rows.length === 0) {
    return [];
  }

  const colCount = Math.max(...rows.map((r) => r.length));
  const formatRow = (cells: string[]): string => {
    const padded = Array.from({ length: colCount }, (_, i) => cells[i] ?? '');
    return `| ${padded.join(' | ')} |`;
  };

  if (rows.length === 1) {
    return [
      {
        pageStart: 1,
        pageEnd: 1,
        kind: 'table',
        text: formatRow(rows[0]!),
      },
    ];
  }

  const headerLine = formatRow(rows[0]!);
  const separatorLine = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`;
  const dataLines = rows.slice(1).map(formatRow);
  return splitMarkdownTableLines(headerLine, separatorLine, dataLines, 1);
}

/**
 * Parses and chunks a DOCX buffer into page-1 prose and intact Markdown table chunks.
 */
export async function parseAndChunkDocxBuffer(buffer: Buffer): Promise<{
  pageCount: number;
  chunks: DocumentChunk[];
}> {
  let html: string;
  try {
    const result = await mammoth.convertToHtml({ buffer });
    html = result.value;
  } catch {
    throw new PdfParseError(
      'corrupt',
      'This file is corrupt or not a valid DOCX document.',
    );
  }

  const chunks: DocumentChunk[] = [];
  let proseBuffer: ProseSegment[] = [];
  const tableRe = /<table\b[^>]*>[\s\S]*?<\/table>/gi;
  let lastIndex = 0;

  const pushProseHtml = (fragment: string): void => {
    const plain = stripHtmlTags(fragment);
    if (!plain) {
      return;
    }
    for (const line of plain.split('\n')) {
      const trimmed = line.trim();
      if (trimmed.length > 0) {
        proseBuffer.push({ pageNumber: 1, text: trimmed });
      }
    }
  };

  for (const match of html.matchAll(tableRe)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      pushProseHtml(html.slice(lastIndex, idx));
    }

    if (proseBuffer.length > 0) {
      chunks.push(...flushProseSegments(proseBuffer));
      proseBuffer = [];
    }

    chunks.push(...extractTableChunks(match[0]));
    lastIndex = idx + match[0].length;
  }

  if (lastIndex < html.length) {
    pushProseHtml(html.slice(lastIndex));
  }

  if (proseBuffer.length > 0) {
    chunks.push(...flushProseSegments(proseBuffer));
  }

  if (chunks.length === 0) {
    throw new PdfParseError(
      'scanned',
      'No readable text found in this DOCX file.',
    );
  }

  return { pageCount: 1, chunks };
}

