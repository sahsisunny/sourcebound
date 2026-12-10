import fs from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { extractText, getDocumentProxy } from 'unpdf';
import PDFParser from 'pdf2json';

const FIXTURES_DIR = path.resolve('fixtures');
const FILES = [
  'sample-tables.pdf',
  'scanned-image-only.pdf',
  'prompt-injection.pdf',
  'corrupt.pdf',
  'encrypted.pdf',
];

async function runPdfjs(filePath) {
  const start = performance.now();
  const data = new Uint8Array(await fs.readFile(filePath));
  const loadingTask = pdfjsLib.getDocument({ data, verbosity: 0 });
  try {
    const pdf = await loadingTask.promise;
    const pages = [];
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const tc = await page.getTextContent();
      const items = tc.items
        .filter((it) => 'str' in it && it.str.trim().length > 0)
        .map((it) => ({
          str: it.str,
          x: Math.round(it.transform[4]),
          y: Math.round(it.transform[5]),
        }));
      pages.push({ page: p, itemCount: items.length, sample: items.slice(0, 6) });
    }
    const ms = Math.round(performance.now() - start);
    await loadingTask.destroy();
    return { ok: true, numPages: pdf.numPages, ms, pages: pages.slice(0, 2) };
  } catch (err) {
    return {
      ok: false,
      ms: Math.round(performance.now() - start),
      errorName: err?.name || 'Error',
      errorMessage: err?.message || String(err),
    };
  }
}

async function runUnpdf(filePath) {
  const start = performance.now();
  const data = new Uint8Array(await fs.readFile(filePath));
  try {
    const pdf = await getDocumentProxy(data);
    const { totalPages, text } = await extractText(pdf, { mergePages: false });
    const ms = Math.round(performance.now() - start);
    return {
      ok: true,
      numPages: totalPages,
      ms,
      page2Excerpt: Array.isArray(text) ? (text[1] || '').slice(0, 220) : '',
      page1Len: Array.isArray(text) ? (text[0] || '').trim().length : 0,
    };
  } catch (err) {
    return {
      ok: false,
      ms: Math.round(performance.now() - start),
      errorName: err?.name || 'Error',
      errorMessage: err?.message || String(err),
    };
  }
}

async function runPdf2Json(filePath) {
  const start = performance.now();
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve({ ok: false, ms: Math.round(performance.now() - start), errorMessage: 'Timed out / unsettled parser promise' });
      }
    }, 3000);
    const done = (val) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(val);
      }
    };
    const parser = new PDFParser();
    parser.on('pdfParser_error', (err) => {
      done({
        ok: false,
        ms: Math.round(performance.now() - start),
        errorMessage: err?.parserError ? String(err.parserError) : String(err),
      });
    });
    parser.on('pdfParser_dataReady', (pdfData) => {
      const pages = pdfData?.Pages || [];
      const p2Texts = (pages[1]?.Texts || [])
        .slice(0, 8)
        .map((t) => decodeURIComponent(t.R?.[0]?.T || ''));
      done({
        ok: true,
        numPages: pages.length,
        ms: Math.round(performance.now() - start),
        p1Count: (pages[0]?.Texts || []).length,
        p2Sample: p2Texts,
      });
    });
    Promise.resolve(parser.loadPDF(filePath)).catch((err) => {
      done({
        ok: false,
        ms: Math.round(performance.now() - start),
        errorMessage: String(err),
      });
    });
  });
}

const results = {};
for (const file of FILES) {
  const fp = path.join(FIXTURES_DIR, file);
  results[file] = {
    pdfjsDist: await runPdfjs(fp),
    unpdf: await runUnpdf(fp),
    pdf2json: await runPdf2Json(fp),
  };
}

console.log(JSON.stringify(results, null, 2));
