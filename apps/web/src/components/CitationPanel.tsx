"use client";

import { FileText, X } from "lucide-react";
import { useEffect } from "react";
import type { Citation } from "../lib/api";

interface CitationPanelProps {
  citation: Citation | null;
  citationIndex: number | null;
  onClose: () => void;
}

function formatPageRange(pageStart: number, pageEnd: number): string {
  return pageStart === pageEnd
    ? `Page ${pageStart}`
    : `Pages ${pageStart}–${pageEnd}`;
}

export function CitationPanel({
  citation,
  citationIndex,
  onClose,
}: CitationPanelProps) {
  useEffect(() => {
    if (!citation) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [citation, onClose]);

  if (!citation) {
    return null;
  }

  return (
    <aside
      aria-label="Source citation"
      className="flex h-full flex-col bg-[var(--bg-surface)]"
    >
      <div className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[var(--accent)] text-xs font-semibold text-[var(--accent-fg)]">
            {citationIndex ?? 1}
          </span>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-[var(--text-primary)]">
              {citation.documentName}
            </h2>
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-[var(--text-secondary)]">
              <span className="font-mono">v{citation.versionNumber}</span>
              <span aria-hidden="true">·</span>
              <span>{formatPageRange(citation.pageStart, citation.pageEnd)}</span>
              {citation.superseded ? (
                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-medium text-[var(--status-warn)]">
                  Superseded
                </span>
              ) : null}
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Close citation panel"
          className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-5">
        <div className="mb-2.5 flex items-center gap-1.5 text-xs font-medium text-[var(--text-muted)] uppercase">
          <FileText className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Exact source snippet</span>
        </div>

        <blockquote className="rounded-xl border border-[var(--border-subtle)] border-l-4 border-l-[var(--accent)] bg-[var(--bg-subtle)] p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap text-[var(--text-primary)]">
          {citation.snippet}
        </blockquote>

        {citation.superseded ? (
          <p className="mt-4 rounded-lg border border-amber-400/40 bg-amber-500/10 p-3 text-xs leading-relaxed text-[var(--status-warn)]">
            A newer version of this document is now active. This citation comes
            from an earlier version.
          </p>
        ) : null}
      </div>
    </aside>
  );
}

