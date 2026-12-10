import { describe, expect, it } from 'vitest';
import { PdfParseError } from '../src/ingestion/pdfParser.js';
import { parseAndChunkTextBuffer } from '../src/ingestion/textParser.js';

describe('parseAndChunkTextBuffer (DOC-2)', () => {
  it('parses plain text into page 1 text chunks', () => {
    const buf = Buffer.from(
      'Quarterly policy update.\n\nAll vendors must submit invoices within 30 days.',
      'utf-8',
    );
    const result = parseAndChunkTextBuffer(buf);

    expect(result.pageCount).toBe(1);
    expect(result.chunks).toHaveLength(1);
    expect(result.chunks[0]).toMatchObject({
      pageStart: 1,
      pageEnd: 1,
      kind: 'text',
    });
    expect(result.chunks[0]?.text).toContain('Quarterly policy update.');
    expect(result.chunks[0]?.text).toContain('30 days.');
  });

  it('keeps Markdown tables intact as table chunks alongside prose', () => {
    const md = [
      '# Regional Budgets',
      '',
      '| Region | Director | Budget |',
      '| --- | --- | --- |',
      '| North America | Elena Vance | $18,400,000 |',
      '| EMEA | Marcus Chen | $12,100,000 |',
      '',
      'Contact Finance for adjustments.',
    ].join('\n');

    const result = parseAndChunkTextBuffer(Buffer.from(md, 'utf-8'));

    expect(result.pageCount).toBe(1);
    const tableChunks = result.chunks.filter((c) => c.kind === 'table');
    const textChunks = result.chunks.filter((c) => c.kind === 'text');

    expect(tableChunks).toHaveLength(1);
    expect(tableChunks[0]?.text).toContain('| Region | Director | Budget |');
    expect(tableChunks[0]?.text).toContain('Elena Vance');
    expect(tableChunks[0]?.text).toContain('$18,400,000');

    expect(textChunks.length).toBeGreaterThanOrEqual(2);
    expect(textChunks[0]?.text).toContain('# Regional Budgets');
    expect(textChunks[1]?.text).toContain('Contact Finance for adjustments.');
  });

  it('splits oversized Markdown tables by row while repeating the header', () => {
    const rows = Array.from(
      { length: 120 },
      (_, idx) =>
        `| Item-${idx + 1} | Description for item number ${idx + 1} with extra padding | $${idx * 100} |`,
    );
    const md = [
      '| Item | Description | Cost |',
      '| --- | --- | --- |',
      ...rows,
    ].join('\n');

    const result = parseAndChunkTextBuffer(Buffer.from(md, 'utf-8'));
    expect(result.chunks.length).toBeGreaterThan(1);
    for (const chunk of result.chunks) {
      expect(chunk.kind).toBe('table');
      expect(chunk.text.startsWith('| Item | Description | Cost |')).toBe(
        true,
      );
    }
  });

  it('rejects whitespace-only files and invalid UTF-8', () => {
    expect(() =>
      parseAndChunkTextBuffer(Buffer.from('   \n\t  ', 'utf-8')),
    ).toThrowError(PdfParseError);

    const invalidUtf8 = Buffer.from([0xff, 0xfe, 0x00, 0x80]);
    expect(() => parseAndChunkTextBuffer(invalidUtf8)).toThrowError(
      PdfParseError,
    );
  });
});

