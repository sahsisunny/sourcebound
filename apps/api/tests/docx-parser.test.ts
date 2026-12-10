import mammoth from 'mammoth';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseAndChunkDocxBuffer } from '../src/ingestion/docxParser.js';
import { PdfParseError } from '../src/ingestion/pdfParser.js';

describe('parseAndChunkDocxBuffer (DOC-3)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('extracts prose and Markdown tables intact on page 1', async () => {
    vi.spyOn(mammoth, 'convertToHtml').mockResolvedValue({
      value:
        '<h1>Vendor Guide</h1><p>Invoices are paid Net 30.</p>' +
        '<table><tr><th>Region</th><th>Owner</th></tr>' +
        '<tr><td>EMEA</td><td>Marcus Chen</td></tr></table>',
      messages: [],
    });

    const result = await parseAndChunkDocxBuffer(Buffer.from('PK\x03\x04dummy'));

    expect(result.pageCount).toBe(1);
    const textChunks = result.chunks.filter((c) => c.kind === 'text');
    const tableChunks = result.chunks.filter((c) => c.kind === 'table');

    expect(textChunks).toHaveLength(1);
    expect(textChunks[0]?.text).toContain('Vendor Guide');
    expect(textChunks[0]?.text).toContain('Invoices are paid Net 30.');

    expect(tableChunks).toHaveLength(1);
    expect(tableChunks[0]?.text).toContain('| Region | Owner |');
    expect(tableChunks[0]?.text).toContain('| EMEA | Marcus Chen |');
  });

  it('throws PdfParseError for corrupt or empty DOCX files', async () => {
    vi.spyOn(mammoth, 'convertToHtml').mockRejectedValueOnce(
      new Error('Invalid zip'),
    );
    await expect(
      parseAndChunkDocxBuffer(Buffer.from('bad')),
    ).rejects.toMatchObject({
      name: 'PdfParseError',
      code: 'corrupt',
    } satisfies Partial<PdfParseError>);

    vi.spyOn(mammoth, 'convertToHtml').mockResolvedValueOnce({
      value: '<p>   </p>',
      messages: [],
    });
    await expect(
      parseAndChunkDocxBuffer(Buffer.from('PK\x03\x04empty')),
    ).rejects.toMatchObject({
      name: 'PdfParseError',
      code: 'scanned',
    } satisfies Partial<PdfParseError>);
  });
});

