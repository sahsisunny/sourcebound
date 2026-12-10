# PDF Parser Comparison

Benchmark run on synthetic fixtures in `fixtures/` using `research/compare-parsers.mjs` (Node.js v26.7.0).

## Candidates tested
- **`pdfjs-dist` (`6.5.438`)** — Mozilla PDF.js (`legacy/build/pdf.mjs`)
- **`unpdf` (`3.0.0`)** — Serverless PDF.js wrapper (`extractText`)
- **`pdf2json` (`4.1.1`)** — Event-based PDF.js fork outputting JSON text blocks

## Summary table

| Fixture | `pdfjs-dist` | `unpdf` | `pdf2json` |
|---|---|---|---|
| `sample-tables.pdf` (10 pages) | **60 ms** — 10 pages, exact `(x, y)` per cell | **57 ms** — 10 pages, flattened spaces | **30 ms** — 10 pages, JSON coords |
| `scanned-image-only.pdf` | **1 ms** — `itemCount: 0` | **1 ms** — `page1Len: 0` | **2 ms** — `p1Count: 0` |
| `prompt-injection.pdf` | **2 ms** — extracts all text | **3 ms** — extracts all text | **2 ms** — extracts all text |
| `corrupt.pdf` | **1 ms** — `InvalidPDFException` | **1 ms** — `InvalidPDFException` | **Timed out (>3000 ms)** — unsettled promise |
| `encrypted.pdf` | **6 ms** — `PasswordException` | **5 ms** — `PasswordException` | **Timed out (>3000 ms)** — unsettled promise |

## Real output excerpts (`sample-tables.pdf`, Page 2)

### `pdfjs-dist` (preserves exact cell coordinates for Markdown table reconstruction)
```json
[
  { "str": "Region", "x": 55, "y": 686 },
  { "str": "Director", "x": 165, "y": 686 },
  { "str": "Headcount", "x": 305, "y": 686 },
  { "str": "Annual Budget", "x": 415, "y": 686 },
  { "str": "North America", "x": 55, "y": 666 }
]
```

### `unpdf` (flattens columns into space-separated text)
```text
Section 2: FY2025 Regional Operating Budgets
Region Director Headcount Annual Budget
North America Elena Vance 142 $18,400,000
EMEA Marcus Chen 96 $12,750,000
```

## Decision

**`pdfjs-dist` (`6.5.438`)** is chosen (`ADR-1`). `pdf2json` is disqualified because it hangs on corrupt and encrypted PDFs. `unpdf` loses column boundaries on multi-word cells (`North America`), whereas `pdfjs-dist` gives exact `(x, y)` coordinates per page so our chunker can reconstruct Markdown tables cleanly and distinguish `InvalidPDFException`, `PasswordException`, and zero-text scanned PDFs.

