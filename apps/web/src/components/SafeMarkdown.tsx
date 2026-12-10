import React, { Fragment, type ReactNode } from "react";

export interface SafeMarkdownProps {
  content: string;
}

const SAFE_URL_PATTERN = /^https?:\/\//i;

function isSafeHttpUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!SAFE_URL_PATTERN.test(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Renders inline markdown tokens (code, blocked images, http/https links, bold, italic).
 * Raw HTML is never parsed as markup; React escapes all text nodes automatically.
 */
function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  // Order matters: inline code first, then images before links, then bold before italic.
  const tokenPattern =
    /(`[^`]+`|!\[([^\]]*)\]\(([^)]+)\)|\[([^\]]+)\]\(([^)]+)\)|\*\*([^*]+)\*\*|\*([^*]+)\*)/g;

  let lastIndex = 0;
  let matchIndex = 0;
  let match: RegExpExecArray | null = tokenPattern.exec(text);

  while (match !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }

    const fullMatch = match[0];
    const key = `${keyPrefix}-${matchIndex}`;
    matchIndex += 1;

    if (fullMatch.startsWith("`") && fullMatch.endsWith("`")) {
      const codeText = fullMatch.slice(1, -1);
      nodes.push(
        <code
          key={key}
          className="rounded bg-[var(--bg-subtle)] px-1 py-0.5 font-mono text-[0.85em] text-[var(--text-primary)]"
        >
          {codeText}
        </code>,
      );
    } else if (fullMatch.startsWith("![")) {
      const alt = (match[2] ?? "").trim();
      nodes.push(
        <span
          key={key}
          className="inline-block rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-xs text-[var(--text-secondary)]"
        >
          {alt.length > 0 ? `[Image blocked: ${alt}]` : "[Image blocked]"}
        </span>,
      );
    } else if (fullMatch.startsWith("[")) {
      const label = match[4] ?? "";
      const url = (match[5] ?? "").trim();
      if (isSafeHttpUrl(url)) {
        nodes.push(
          <a
            key={key}
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-[var(--accent)] underline underline-offset-2 hover:text-[var(--accent-hover)]"
          >
            {label}
          </a>,
        );
      } else {
        nodes.push(label);
      }
    } else if (fullMatch.startsWith("**") && fullMatch.endsWith("**")) {
      const inner = match[6] ?? "";
      nodes.push(
        <strong key={key} className="font-semibold text-[var(--text-primary)]">
          {renderInline(inner, `${key}-b`)}
        </strong>,
      );
    } else if (fullMatch.startsWith("*") && fullMatch.endsWith("*")) {
      const inner = match[7] ?? "";
      nodes.push(
        <em key={key} className="italic">
          {renderInline(inner, `${key}-i`)}
        </em>,
      );
    } else {
      nodes.push(fullMatch);
    }

    lastIndex = tokenPattern.lastIndex;
    match = tokenPattern.exec(text);
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) {
    trimmed = trimmed.slice(1);
  }
  if (trimmed.endsWith("|")) {
    trimmed = trimmed.slice(0, -1);
  }
  return trimmed.split("|").map((cell) => cell.trim());
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|") || !trimmed.includes("-")) {
    return false;
  }
  const cells = splitTableRow(trimmed);
  return (
    cells.length > 0 &&
    cells.every((cell) => /^:?-{3,}:?$/.test(cell))
  );
}

function isTableHeaderStart(lines: string[], index: number): boolean {
  if (index + 1 >= lines.length) {
    return false;
  }
  const current = lines[index] ?? "";
  const next = lines[index + 1] ?? "";
  return current.includes("|") && isTableSeparatorLine(next);
}

const UNORDERED_LIST_PATTERN = /^\s*[-*+]\s+(.*)$/;
const ORDERED_LIST_PATTERN = /^\s*\d+\.\s+(.*)$/;
const HEADING_PATTERN = /^(#{1,6})\s+(.*)$/;

function isBlockBoundary(lines: string[], index: number): boolean {
  const line = lines[index] ?? "";
  const trimmed = line.trim();
  if (trimmed.length === 0) {
    return true;
  }
  if (trimmed.startsWith("```")) {
    return true;
  }
  if (HEADING_PATTERN.test(trimmed)) {
    return true;
  }
  if (UNORDERED_LIST_PATTERN.test(line) || ORDERED_LIST_PATTERN.test(line)) {
    return true;
  }
  if (isTableHeaderStart(lines, index)) {
    return true;
  }
  return false;
}

function renderHeading(level: number, text: string, key: string): ReactNode {
  const inline = renderInline(text, key);
  switch (level) {
    case 1:
      return (
        <h1 key={key} className="text-base font-semibold text-[var(--text-primary)]">
          {inline}
        </h1>
      );
    case 2:
      return (
        <h2 key={key} className="text-sm font-semibold text-[var(--text-primary)]">
          {inline}
        </h2>
      );
    case 3:
      return (
        <h3 key={key} className="text-sm font-semibold text-[var(--text-primary)]">
          {inline}
        </h3>
      );
    default:
      return (
        <h4 key={key} className="text-sm font-medium text-[var(--text-primary)]">
          {inline}
        </h4>
      );
  }
}

/**
 * Strict Markdown-to-React renderer.
 * Never uses dangerouslySetInnerHTML, never renders raw HTML, and blocks all images.
 */
export function SafeMarkdown({ content }: SafeMarkdownProps) {
  const normalized = content.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const blocks: ReactNode[] = [];

  let i = 0;
  let blockIndex = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    if (trimmed.length === 0) {
      i += 1;
      continue;
    }

    const key = `block-${blockIndex}`;
    blockIndex += 1;

    // Fenced code block
    if (trimmed.startsWith("```")) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
        codeLines.push(lines[i] ?? "");
        i += 1;
      }
      if (i < lines.length) {
        i += 1;
      }
      blocks.push(
        <pre
          key={key}
          className="overflow-x-auto rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3 font-mono text-xs text-[var(--text-primary)]"
        >
          <code>{codeLines.join("\n")}</code>
        </pre>,
      );
      continue;
    }

    // Heading
    const headingMatch = HEADING_PATTERN.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1]?.length ?? 1;
      const headingText = headingMatch[2] ?? "";
      blocks.push(renderHeading(level, headingText, key));
      i += 1;
      continue;
    }

    // Markdown table
    if (isTableHeaderStart(lines, i)) {
      const headerCells = splitTableRow(lines[i] ?? "");
      i += 2; // Skip header and separator
      const bodyRows: string[][] = [];
      while (i < lines.length) {
        const rowLine = lines[i] ?? "";
        if (rowLine.trim().length === 0 || !rowLine.includes("|")) {
          break;
        }
        bodyRows.push(splitTableRow(rowLine));
        i += 1;
      }

      blocks.push(
        <div
          key={key}
          className="overflow-x-auto rounded-md border border-[var(--border-subtle)]"
        >
          <table className="min-w-full border-collapse text-left text-xs">
            <thead className="bg-[var(--bg-subtle)]">
              <tr>
                {headerCells.map((cell, colIdx) => (
                  <th
                    key={`${key}-th-${colIdx}`}
                    className="border-b border-[var(--border-subtle)] px-3 py-2 font-semibold text-[var(--text-primary)]"
                  >
                    {renderInline(cell, `${key}-th-${colIdx}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)] bg-[var(--bg-surface)]">
              {bodyRows.map((row, rowIdx) => (
                <tr key={`${key}-tr-${rowIdx}`}>
                  {headerCells.map((_, colIdx) => (
                    <td
                      key={`${key}-td-${rowIdx}-${colIdx}`}
                      className="px-3 py-2 text-[var(--text-secondary)]"
                    >
                      {renderInline(
                        row[colIdx] ?? "",
                        `${key}-td-${rowIdx}-${colIdx}`,
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Unordered list
    if (UNORDERED_LIST_PATTERN.test(line)) {
      const items: string[] = [];
      while (i < lines.length) {
        const match = UNORDERED_LIST_PATTERN.exec(lines[i] ?? "");
        if (!match) {
          break;
        }
        items.push(match[1] ?? "");
        i += 1;
      }
      blocks.push(
        <ul key={key} className="list-disc space-y-1 pl-5 text-sm text-[var(--text-primary)]">
          {items.map((item, idx) => (
            <li key={`${key}-li-${idx}`}>
              {renderInline(item, `${key}-li-${idx}`)}
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    // Ordered list
    if (ORDERED_LIST_PATTERN.test(line)) {
      const items: string[] = [];
      while (i < lines.length) {
        const match = ORDERED_LIST_PATTERN.exec(lines[i] ?? "");
        if (!match) {
          break;
        }
        items.push(match[1] ?? "");
        i += 1;
      }
      blocks.push(
        <ol
          key={key}
          className="list-decimal space-y-1 pl-5 text-sm text-[var(--text-primary)]"
        >
          {items.map((item, idx) => (
            <li key={`${key}-oli-${idx}`}>
              {renderInline(item, `${key}-oli-${idx}`)}
            </li>
          ))}
        </ol>,
      );
      continue;
    }

    // Paragraph
    const paragraphLines: string[] = [];
    while (i < lines.length && !isBlockBoundary(lines, i)) {
      paragraphLines.push((lines[i] ?? "").trim());
      i += 1;
    }
    blocks.push(
      <p key={key} className="text-sm leading-relaxed text-[var(--text-primary)]">
        {paragraphLines.map((pLine, idx) => (
          <Fragment key={`${key}-p-${idx}`}>
            {idx > 0 ? " " : null}
            {renderInline(pLine, `${key}-p-${idx}`)}
          </Fragment>
        ))}
      </p>,
    );
  }

  return <div className="space-y-3">{blocks}</div>;
}
