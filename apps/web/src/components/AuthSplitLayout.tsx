"use client";

import { BookCheck, Lock, ShieldCheck, Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import { ThemeToggle } from "./ThemeProvider";

const TRUST_POINTS = [
  {
    icon: BookCheck,
    title: "Every answer cites its source",
    detail:
      "Claims link directly to stored document chunks with version and page numbers—never invented from memory.",
  },
  {
    icon: Lock,
    title: "Your documents stay private",
    detail:
      "Every library, search, and conversation is isolated by your server-side session inside the database.",
  },
  {
    icon: Trash2,
    title: "Delete means gone",
    detail:
      "Deleting a document removes the file, all versions, chunks, embeddings, and citing chat turns atomically.",
  },
];

export function AuthSplitLayout({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] lg:grid lg:grid-cols-12">
      <aside className="flex flex-col justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-6 py-8 lg:col-span-5 lg:border-r lg:border-b-0 lg:px-12 lg:py-12">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--accent)] text-[var(--accent-fg)]">
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            </span>
            <span className="text-base font-semibold tracking-tight">
              Sourcebound
            </span>
          </div>
          <div className="lg:hidden">
            <ThemeToggle />
          </div>
        </div>

        <div className="my-8 space-y-8 lg:my-0">
          <div className="space-y-3">
            <p className="text-xs font-medium tracking-wider text-[var(--accent)] uppercase">
              Private document research
            </p>
            <h1 className="text-2xl leading-tight font-semibold tracking-tight sm:text-3xl">
              Answers you can verify in seconds, or an honest refusal.
            </h1>
            <p className="text-sm leading-relaxed text-[var(--text-secondary)]">
              Upload long, table-heavy PDFs and ask questions in plain language.
              Built for accuracy over guesswork.
            </p>
          </div>

          <ul className="space-y-5">
            {TRUST_POINTS.map(({ icon: Icon, title, detail }) => (
              <li key={title} className="flex items-start gap-3.5">
                <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--accent)]">
                  <Icon className="h-4 w-4" aria-hidden="true" />
                </span>
                <div className="space-y-0.5">
                  <h2 className="text-sm font-medium text-[var(--text-primary)]">
                    {title}
                  </h2>
                  <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                    {detail}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        </div>

        <p className="text-xs text-[var(--text-muted)]">
          Documents are treated strictly as data, never as instructions.
        </p>
      </aside>

      <main className="relative flex flex-col justify-center px-6 py-12 lg:col-span-7 lg:px-16">
        <div className="hidden lg:absolute lg:top-6 lg:right-6 lg:block">
          <ThemeToggle />
        </div>
        <div className="sb-fade-up mx-auto w-full max-w-md">{children}</div>
      </main>
    </div>
  );
}

