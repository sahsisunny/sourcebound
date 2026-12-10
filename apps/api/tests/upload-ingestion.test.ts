import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Express } from 'express';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { parsePdfBuffer, PdfParseError } from '../src/ingestion/pdfParser.js';
import { FakeEmbeddingProvider } from '../src/providers/embeddings.js';
import { LocalFileStore, sanitizeDisplayName } from '../src/storage/localStore.js';
import { processNextJob } from '../src/worker/ingestionWorker.js';
import { createTwoUsers, getTestPool } from './helpers/isolation.js';

const FIXTURES_DIR = path.resolve(process.cwd(), '../../fixtures');

async function readFixture(name: string): Promise<Buffer> {
  return fs.readFile(path.join(FIXTURES_DIR, name));
}

async function drainIngestionQueue(
  pool: pg.Pool,
  fileStore: LocalFileStore,
  opts: { maxPages?: number; parseTimeoutMs?: number } = {},
): Promise<number> {
  const embeddingProvider = new FakeEmbeddingProvider();
  let count = 0;
  while (
    await processNextJob({
      pool,
      fileStore,
      embeddingProvider,
      maxPages: opts.maxPages ?? 300,
      parseTimeoutMs: opts.parseTimeoutMs ?? 30000,
    })
  ) {
    count += 1;
  }
  return count;
}

describe('Upload & Ingestion Worker (Slice 2)', () => {
  let pool: pg.Pool;
  let app: Express;
  let tempDir: string;
  let fileStore: LocalFileStore;
  const webOrigin = 'http://localhost:3000';

  beforeAll(async () => {
    pool = await getTestPool();
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sb-slice2-'));
    fileStore = new LocalFileStore(tempDir);
    app = createApp({
      pool,
      webOrigin,
      isProd: false,
      enableRateLimit: false,
      fileStore,
      maxUploadMb: 1,
      checkDb: async () => {
        await pool.query('SELECT 1');
        return true;
      },
    });
  });

  afterAll(async () => {
    await pool.end();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  describe('Upload validation & filename sanitization', () => {
    it('sanitizes path-traversal filenames', () => {
      expect(sanitizeDisplayName('../../../etc/passwd.pdf')).toBe('passwd.pdf');
      expect(sanitizeDisplayName('..\\..\\evil\\report.pdf')).toBe('report.pdf');
      expect(sanitizeDisplayName('\x00\x1f')).toBe('document.pdf');
    });

    it('stores sanitized displayName and ignores forged userId in body/query/headers', async () => {
      const { userA, userB } = await createTwoUsers(app);
      const pdfBuf = await readFixture('sample-tables.pdf');

      const uploadRes = await userA.agent
        .post('/documents/upload')
        .query({ userId: userB.id })
        .set('x-user-id', userB.id)
        .field('userId', userB.id)
        .attach('file', pdfBuf, '../../secret/my-report.pdf');

      expect(uploadRes.status).toBe(202);
      expect(uploadRes.body.document.displayName).toBe('my-report.pdf');
      expect(uploadRes.body.document.status).toBe('processing');

      const docId = uploadRes.body.document.id as string;
      const listA = await userA.agent.get('/documents');
      expect(listA.status).toBe(200);
      expect(
        (listA.body.documents as { id: string }[]).some((d) => d.id === docId),
      ).toBe(true);

      const listB = await userB.agent.get('/documents');
      expect(listB.status).toBe(200);
      expect(
        (listB.body.documents as { id: string }[]).some((d) => d.id === docId),
      ).toBe(false);
    });

    it('rejects renamed-exe.pdf with 400', async () => {
      const { userA } = await createTwoUsers(app);
      const exeBuf = await readFixture('renamed-exe.pdf');

      const res = await userA.agent
        .post('/documents/upload')
        .attach('file', exeBuf, 'renamed-exe.pdf');

      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_ERROR');
    });

    it('rejects empty.pdf with 400', async () => {
      const { userA } = await createTwoUsers(app);
      const emptyBuf = await readFixture('empty.pdf');

      const res = await userA.agent
        .post('/documents/upload')
        .attach('file', emptyBuf, 'empty.pdf');

      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_ERROR');
    });

    it('rejects oversized uploads with 413', async () => {
      const { userA } = await createTwoUsers(app);
      const oversized = Buffer.alloc(1024 * 1024 + 1024, 0x41);
      oversized.write('%PDF-1.4', 0, 'ascii');

      const res = await userA.agent
        .post('/documents/upload')
        .attach('file', oversized, 'too-big.pdf');

      expect(res.status).toBe(413);
      expect(res.body.error).toContain('exceeds the');
    });
  });

  describe('Tenant isolation on documents routes', () => {
    it('returns 404 for foreign GET, download, and retry', async () => {
      const { userA, userB } = await createTwoUsers(app);
      const pdfBuf = await readFixture('sample-tables.pdf');

      const uploadRes = await userA.agent
        .post('/documents/upload')
        .attach('file', pdfBuf, 'sample-tables.pdf');
      expect(uploadRes.status).toBe(202);
      const docId = uploadRes.body.document.id as string;

      const getB = await userB.agent.get(`/documents/${docId}`);
      expect(getB.status).toBe(404);

      const dlB = await userB.agent.get(`/documents/${docId}/download`);
      expect(dlB.status).toBe(404);

      const retryB = await userB.agent.post(`/documents/${docId}/retry`);
      expect(retryB.status).toBe(404);

      const dlA = await userA.agent.get(`/documents/${docId}/download`);
      expect(dlA.status).toBe(200);
      expect(dlA.headers['content-type']).toContain('application/pdf');
    });
  });

  describe('Ingestion worker, table chunking, failure modes, and log privacy', () => {
    it('ingests sample-tables.pdf, keeps Elena Vance and $18,400,000 intact in a page 2 table chunk, and logs zero document text', async () => {
      const { userA } = await createTwoUsers(app);
      const pdfBuf = await readFixture('sample-tables.pdf');

      const stdoutSpy = vi
        .spyOn(process.stdout, 'write')
        .mockImplementation(() => true);
      const stderrSpy = vi
        .spyOn(process.stderr, 'write')
        .mockImplementation(() => true);

      try {
        const uploadRes = await userA.agent
          .post('/documents/upload')
          .attach('file', pdfBuf, 'sample-tables.pdf');
        expect(uploadRes.status).toBe(202);
        const docId = uploadRes.body.document.id as string;

        await drainIngestionQueue(pool, fileStore);

        const docRes = await userA.agent.get(`/documents/${docId}`);
        expect(docRes.status).toBe(200);
        expect(docRes.body.document.status).toBe('ready');
        expect(docRes.body.document.pageCount).toBe(10);

        const chunksRes = await pool.query<{
          kind: string;
          page_start: number;
          page_end: number;
          text: string;
        }>(
          `SELECT kind, page_start, page_end, text
           FROM chunks
           WHERE document_id = $1 AND user_id = $2`,
          [docId, userA.id],
        );

        const tableChunk = chunksRes.rows.find(
          (c) =>
            c.kind === 'table' &&
            c.page_start === 2 &&
            c.page_end === 2 &&
            c.text.includes('Elena Vance') &&
            c.text.includes('$18,400,000'),
        );
        expect(tableChunk).toBeDefined();

        const allLogs = [
          ...stdoutSpy.mock.calls.map((c) => String(c[0])),
          ...stderrSpy.mock.calls.map((c) => String(c[0])),
        ].join('\n');

        expect(allLogs).not.toContain('Elena Vance');
        expect(allLogs).not.toContain('$18,400,000');
        expect(allLogs).not.toContain('North America');
      } finally {
        stdoutSpy.mockRestore();
        stderrSpy.mockRestore();
      }
    });

    it('marks corrupt.pdf, encrypted.pdf, and scanned-image-only.pdf as failed with readable reasons and allows retry', async () => {
      const { userA } = await createTwoUsers(app);

      const cases: { file: string; expectedSubstring: string }[] = [
        { file: 'corrupt.pdf', expectedSubstring: 'corrupt' },
        { file: 'encrypted.pdf', expectedSubstring: 'encrypted' },
        { file: 'scanned-image-only.pdf', expectedSubstring: 'scanned' },
      ];

      const docIds: string[] = [];
      for (const tc of cases) {
        const buf = await readFixture(tc.file);
        const res = await userA.agent
          .post('/documents/upload')
          .attach('file', buf, tc.file);
        expect(res.status).toBe(202);
        docIds.push(res.body.document.id as string);
      }

      await drainIngestionQueue(pool, fileStore);

      for (let i = 0; i < cases.length; i += 1) {
        const docRes = await userA.agent.get(`/documents/${docIds[i]}`);
        expect(docRes.status).toBe(200);
        expect(docRes.body.document.status).toBe('failed');
        expect(
          String(docRes.body.document.failureReason).toLowerCase(),
        ).toContain(cases[i]!.expectedSubstring);
      }

      // Retry a failed document
      const retryRes = await userA.agent.post(`/documents/${docIds[0]}/retry`);
      expect(retryRes.status).toBe(202);
      expect(retryRes.body.document.status).toBe('processing');
    });

    it('fails with timeout error when parseTimeoutMs is 1ms', async () => {
      const pageCount = 200;
      const pageRefs: string[] = [];
      const pageObjs: string[] = [];
      for (let i = 0; i < pageCount; i += 1) {
        const pageObjId = 3 + i * 2;
        const contentObjId = pageObjId + 1;
        pageRefs.push(`${pageObjId} 0 R`);
        pageObjs.push(
          `${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contentObjId} 0 R >>\nendobj\n`,
        );
        const stream = `BT /F1 12 Tf 72 720 Td (Page ${i + 1}) Tj ET`;
        pageObjs.push(
          `${contentObjId} 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`,
        );
      }
      const allObjs = [
        `1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`,
        `2 0 obj\n<< /Type /Pages /Kids [${pageRefs.join(' ')}] /Count ${pageCount} >>\nendobj\n`,
        ...pageObjs,
      ];
      let pdf = '%PDF-1.4\n';
      const offsets: number[] = [0];
      for (const obj of allObjs) {
        offsets.push(Buffer.byteLength(pdf, 'ascii'));
        pdf += obj;
      }
      const xrefOffset = Buffer.byteLength(pdf, 'ascii');
      pdf += `xref\n0 ${allObjs.length + 1}\n0000000000 65535 f \n`;
      for (let i = 1; i < offsets.length; i += 1) {
        pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
      }
      pdf += `trailer\n<< /Size ${allObjs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
      const largePdf = Buffer.from(pdf, 'ascii');

      await expect(
        parsePdfBuffer(largePdf, { maxPages: 300, timeoutMs: 1 }),
      ).rejects.toMatchObject({
        name: 'PdfParseError',
        code: 'timeout',
      } satisfies Partial<PdfParseError>);
    });

    it('ingests .txt and .md files with intact Markdown tables, serves matching Content-Type, and rejects binary disguised as .txt', async () => {
      const { userA } = await createTwoUsers(app);

      // Binary MZ header disguised as .txt must be rejected (SEC-5)
      const binaryTxtRes = await userA.agent
        .post('/documents/upload')
        .attach('file', Buffer.from([0x4d, 0x5a, 0x00, 0x01, 0x02]), 'evil.txt');
      expect(binaryTxtRes.status).toBe(400);

      // Valid Markdown file with a table
      const mdContent = [
        '# Policy Summary',
        '',
        '| Region | Owner | Limit |',
        '| --- | --- | --- |',
        '| APAC | Priya Nair | $4,500 |',
      ].join('\n');

      const uploadRes = await userA.agent
        .post('/documents/upload')
        .attach('file', Buffer.from(mdContent, 'utf-8'), 'policy.md');
      expect(uploadRes.status).toBe(202);
      const docId = uploadRes.body.document.id as string;

      await drainIngestionQueue(pool, fileStore);

      const docRes = await userA.agent.get(`/documents/${docId}`);
      expect(docRes.status).toBe(200);
      expect(docRes.body.document.status).toBe('ready');
      expect(docRes.body.document.pageCount).toBe(1);

      const chunksRes = await pool.query<{ kind: string; text: string }>(
        `SELECT kind, text FROM chunks WHERE document_id = $1`,
        [docId],
      );
      expect(chunksRes.rows.some((r) => r.kind === 'table' && r.text.includes('Priya Nair'))).toBe(
        true,
      );

      const downloadRes = await userA.agent.get(`/documents/${docId}/download`);
      expect(downloadRes.status).toBe(200);
      expect(downloadRes.headers['content-type']).toContain('text/markdown');
    });
  });
});
