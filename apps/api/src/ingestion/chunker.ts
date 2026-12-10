import type { ParsedPdfPage, PdfTextItem } from './pdfParser.js';

export interface DocumentChunk {
  pageStart: number;
  pageEnd: number;
  kind: 'text' | 'table';
  text: string;
}

interface RowCell {
  text: string;
  xStart: number;
  xEnd: number;
}

interface PageRow {
  y: number;
  cells: RowCell[];
  plainText: string;
}

export interface ProseSegment {
  pageNumber: number;
  text: string;
}

const Y_TOLERANCE_PT = 3;
const CELL_GAP_PT = 18;
const COLUMN_BAND_TOLERANCE_PT = 25;
const MAX_TABLE_CHUNK_CHARS = 3500;
const MAX_TEXT_CHUNK_CHARS = 2000;
const TEXT_CHUNK_OVERLAP_CHARS = 300;

function groupItemsIntoRows(items: PdfTextItem[]): PageRow[] {
  const nonEmpty = items.filter((it) => it.str.trim().length > 0);
  if (nonEmpty.length === 0) {
    return [];
  }

  // Sort top-to-bottom (y desc), then left-to-right (x asc)
  const sorted = [...nonEmpty].sort((a, b) => {
    if (Math.abs(b.y - a.y) > Y_TOLERANCE_PT) {
      return b.y - a.y;
    }
    return a.x - b.x;
  });

  const rawRows: { y: number; items: PdfTextItem[] }[] = [];
  for (const item of sorted) {
    const lastRow = rawRows[rawRows.length - 1];
    if (lastRow && Math.abs(item.y - lastRow.y) <= Y_TOLERANCE_PT) {
      lastRow.items.push(item);
    } else {
      rawRows.push({ y: item.y, items: [item] });
    }
  }

  return rawRows.map((row) => {
    const rowItems = [...row.items].sort((a, b) => a.x - b.x);
    const cells: RowCell[] = [];

    for (const item of rowItems) {
      const itemText = item.str.trim();
      const itemEnd = item.x + Math.max(item.width, 0);
      const prevCell = cells[cells.length - 1];

      if (!prevCell) {
        cells.push({ text: itemText, xStart: item.x, xEnd: itemEnd });
        continue;
      }

      const gap = item.x - prevCell.xEnd;
      if (gap >= CELL_GAP_PT) {
        cells.push({ text: itemText, xStart: item.x, xEnd: itemEnd });
      } else {
        const joiner = gap > 1.5 ? ' ' : '';
        prevCell.text = `${prevCell.text}${joiner}${itemText}`.trim();
        prevCell.xEnd = Math.max(prevCell.xEnd, itemEnd);
      }
    }

    const plainText = cells.map((c) => c.text).join(' ').trim();
    return { y: row.y, cells, plainText };
  });
}

function rowsShareColumnBands(a: PageRow, b: PageRow): boolean {
  if (a.cells.length < 2 || b.cells.length < 2) {
    return false;
  }
  let matches = 0;
  for (const cellA of a.cells) {
    const hasMatch = b.cells.some(
      (cellB) => Math.abs(cellA.xStart - cellB.xStart) <= COLUMN_BAND_TOLERANCE_PT,
    );
    if (hasMatch) {
      matches += 1;
    }
  }
  return matches >= 2;
}

function clusterColumnBands(rows: PageRow[]): number[] {
  const allX = rows
    .flatMap((r) => r.cells.map((c) => c.xStart))
    .sort((a, b) => a - b);

  const bands: number[] = [];
  for (const x of allX) {
    const last = bands[bands.length - 1];
    if (last === undefined || x - last > COLUMN_BAND_TOLERANCE_PT) {
      bands.push(x);
    }
  }
  return bands;
}

function escapeMarkdownCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
}

function formatMarkdownRow(cells: string[]): string {
  return `| ${cells.map(escapeMarkdownCell).join(' | ')} |`;
}

function buildTableChunks(rows: PageRow[], pageNumber: number): DocumentChunk[] {
  const bands = clusterColumnBands(rows);
  const colCount = bands.length;

  const matrix: string[][] = rows.map((row) => {
    const cols = new Array<string>(colCount).fill('');
    for (const cell of row.cells) {
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < bands.length; i += 1) {
        const dist = Math.abs(cell.xStart - (bands[i] ?? 0));
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = i;
        }
      }
      cols[bestIdx] = cols[bestIdx]
        ? `${cols[bestIdx]} ${cell.text}`.trim()
        : cell.text;
    }
    return cols;
  });

  const headerRow = matrix[0] ?? [];
  const headerLine = formatMarkdownRow(headerRow);
  const separatorLine = `| ${headerRow.map(() => '---').join(' | ')} |`;
  const dataLines = matrix.slice(1).map(formatMarkdownRow);

  return splitMarkdownTableLines(
    headerLine,
    separatorLine,
    dataLines,
    pageNumber,
  );
}

/**
 * Emits a Markdown table as one chunk, or splits oversized tables by row
 * while repeating the header and separator rows in each piece.
 */
export function splitMarkdownTableLines(
  headerLine: string,
  separatorLine: string,
  dataLines: string[],
  pageNumber: number,
): DocumentChunk[] {
  const fullTable = [headerLine, separatorLine, ...dataLines].join('\n');
  if (fullTable.length <= MAX_TABLE_CHUNK_CHARS) {
    return [
      {
        pageStart: pageNumber,
        pageEnd: pageNumber,
        kind: 'table',
        text: fullTable,
      },
    ];
  }

  // Split large tables by rows while repeating header + separator
  const chunks: DocumentChunk[] = [];
  const prefix = `${headerLine}\n${separatorLine}`;
  let currentLines: string[] = [headerLine, separatorLine];
  let currentLen = prefix.length;

  for (const line of dataLines) {
    const addedLen = 1 + line.length;
    if (
      currentLines.length > 2 &&
      currentLen + addedLen > MAX_TABLE_CHUNK_CHARS
    ) {
      chunks.push({
        pageStart: pageNumber,
        pageEnd: pageNumber,
        kind: 'table',
        text: currentLines.join('\n'),
      });
      currentLines = [headerLine, separatorLine, line];
      currentLen = prefix.length + addedLen;
    } else {
      currentLines.push(line);
      currentLen += addedLen;
    }
  }

  if (currentLines.length > 2) {
    chunks.push({
      pageStart: pageNumber,
      pageEnd: pageNumber,
      kind: 'table',
      text: currentLines.join('\n'),
    });
  }

  return chunks;
}

export function flushProseSegments(segments: ProseSegment[]): DocumentChunk[] {
  if (segments.length === 0) {
    return [];
  }

  // Expand any oversized single segment so every piece fits <= MAX_TEXT_CHUNK_CHARS
  const normalized: ProseSegment[] = [];
  for (const seg of segments) {
    const trimmed = seg.text.trim();
    if (trimmed.length === 0) {
      continue;
    }
    if (trimmed.length <= MAX_TEXT_CHUNK_CHARS) {
      normalized.push({ pageNumber: seg.pageNumber, text: trimmed });
    } else {
      const step = MAX_TEXT_CHUNK_CHARS - TEXT_CHUNK_OVERLAP_CHARS;
      for (let start = 0; start < trimmed.length; start += step) {
        const slice = trimmed.slice(start, start + MAX_TEXT_CHUNK_CHARS).trim();
        if (slice.length > 0) {
          normalized.push({ pageNumber: seg.pageNumber, text: slice });
        }
        if (start + MAX_TEXT_CHUNK_CHARS >= trimmed.length) {
          break;
        }
      }
    }
  }

  if (normalized.length === 0) {
    return [];
  }

  const chunks: DocumentChunk[] = [];
  let windowSegs: ProseSegment[] = [];
  let windowLen = 0;

  for (const seg of normalized) {
    const addedLen = (windowSegs.length > 0 ? 1 : 0) + seg.text.length;
    if (
      windowSegs.length > 0 &&
      windowLen + addedLen > MAX_TEXT_CHUNK_CHARS
    ) {
      chunks.push({
        pageStart: windowSegs[0]!.pageNumber,
        pageEnd: windowSegs[windowSegs.length - 1]!.pageNumber,
        kind: 'text',
        text: windowSegs.map((s) => s.text).join('\n'),
      });

      // Carry trailing segments up to TEXT_CHUNK_OVERLAP_CHARS as overlap
      const overlapSegs: ProseSegment[] = [];
      let overlapLen = 0;
      for (let i = windowSegs.length - 1; i >= 0; i -= 1) {
        const candidate = windowSegs[i]!;
        const nextLen =
          overlapLen + (overlapSegs.length > 0 ? 1 : 0) + candidate.text.length;
        if (overlapSegs.length > 0 && nextLen > TEXT_CHUNK_OVERLAP_CHARS) {
          break;
        }
        overlapSegs.unshift(candidate);
        overlapLen = nextLen;
        if (overlapLen >= TEXT_CHUNK_OVERLAP_CHARS) {
          break;
        }
      }

      windowSegs = [...overlapSegs, seg];
      windowLen = windowSegs.reduce(
        (acc, s, idx) => acc + (idx > 0 ? 1 : 0) + s.text.length,
        0,
      );
    } else {
      windowSegs.push(seg);
      windowLen += addedLen;
    }
  }

  if (windowSegs.length > 0) {
    chunks.push({
      pageStart: windowSegs[0]!.pageNumber,
      pageEnd: windowSegs[windowSegs.length - 1]!.pageNumber,
      kind: 'text',
      text: windowSegs.map((s) => s.text).join('\n'),
    });
  }

  return chunks;
}

/**
 * Converts parsed PDF pages into page-aware text and table chunks,
 * keeping tables intact as Markdown without splitting across chunks.
 */
export function chunkParsedPages(pages: ParsedPdfPage[]): DocumentChunk[] {
  const chunks: DocumentChunk[] = [];
  let proseBuffer: ProseSegment[] = [];

  for (const page of pages) {
    const rows = groupItemsIntoRows(page.items);
    let idx = 0;

    while (idx < rows.length) {
      const currentRow = rows[idx]!;
      const nextRow = rows[idx + 1];

      if (nextRow && rowsShareColumnBands(currentRow, nextRow)) {
        // Flush accumulated prose before emitting table chunk
        if (proseBuffer.length > 0) {
          chunks.push(...flushProseSegments(proseBuffer));
          proseBuffer = [];
        }

        const tableRows: PageRow[] = [currentRow, nextRow];
        idx += 2;
        while (idx < rows.length) {
          const candidate = rows[idx]!;
          const prevTableRow = tableRows[tableRows.length - 1]!;
          if (rowsShareColumnBands(prevTableRow, candidate)) {
            tableRows.push(candidate);
            idx += 1;
          } else {
            break;
          }
        }

        chunks.push(...buildTableChunks(tableRows, page.pageNumber));
      } else {
        if (currentRow.plainText.length > 0) {
          proseBuffer.push({
            pageNumber: page.pageNumber,
            text: currentRow.plainText,
          });
        }
        idx += 1;
      }
    }
  }

  if (proseBuffer.length > 0) {
    chunks.push(...flushProseSegments(proseBuffer));
  }

  return chunks;
}
