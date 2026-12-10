"use client";

import {
  ArrowRight,
  BookCheck,
  CheckCircle2,
  ChevronDown,
  FileSearch,
  FileText,
  Lock,
  LogOut,
  Menu,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { ChatWorkspace } from "../components/ChatWorkspace";
import { CitationPanel } from "../components/CitationPanel";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { DocumentLibrary } from "../components/DocumentLibrary";
import { ThemeToggle } from "../components/ThemeProvider";
import {
  ApiError,
  type AuthUser,
  type Citation,
  deleteAccount,
  type DocumentItem,
  getMe,
  logout,
} from "../lib/api";

export default function HomePage() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [signingOut, setSigningOut] = useState(false);
  const [confirmDeleteAccount, setConfirmDeleteAccount] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [deleteAccountError, setDeleteAccountError] = useState<string | null>(
    null,
  );
  const [chatRefreshKey, setChatRefreshKey] = useState(0);
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [selectedCitation, setSelectedCitation] = useState<{
    citation: Citation;
    index: number;
  } | null>(null);
  const [mobileDocsOpen, setMobileDocsOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);

  useEffect(() => {
    if (!userMenuOpen) {
      return;
    }
    const handleClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest("[data-user-menu]")) {
        setUserMenuOpen(false);
      }
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setUserMenuOpen(false);
      }
    };
    window.addEventListener("click", handleClick);
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("click", handleClick);
      window.removeEventListener("keydown", handleKey);
    };
  }, [userMenuOpen]);

  useEffect(() => {
    let active = true;

    async function loadSession() {
      try {
        const currentUser = await getMe();
        if (active) {
          setUser(currentUser);
        }
      } catch (err) {
        if (active && err instanceof ApiError && err.status === 401) {
          setUser(null);
        } else if (active) {
          setUser(null);
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    }

    void loadSession();
    return () => {
      active = false;
    };
  }, []);

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await logout();
      setUser(null);
      setSelectedCitation(null);
    } finally {
      setSigningOut(false);
    }
  }

  async function handleConfirmDeleteAccount() {
    setDeleteAccountError(null);
    setDeletingAccount(true);
    try {
      await deleteAccount();
      setConfirmDeleteAccount(false);
      setUser(null);
      setSelectedCitation(null);
    } catch (err: unknown) {
      if (err instanceof ApiError) {
        setDeleteAccountError(err.message);
      } else {
        setDeleteAccountError("Unable to delete account. Please try again.");
      }
    } finally {
      setDeletingAccount(false);
    }
  }

  if (loading) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[var(--bg-canvas)] px-6">
        <p className="text-sm text-[var(--text-secondary)]">
          Loading Sourcebound…
        </p>
      </main>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)]">
        <header className="sticky top-0 z-30 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/90 backdrop-blur-md">
          <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
            <Link
              href="/"
              className="flex items-center gap-2.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
            >
              <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent)] text-[var(--accent-fg)]">
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              </span>
              <span className="text-base font-semibold tracking-tight">
                Sourcebound
              </span>
            </Link>

            <div className="flex items-center gap-2 sm:gap-2.5">
              <ThemeToggle />
              <Link
                href="/login"
                className="inline-flex min-h-[38px] items-center justify-center rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] sm:text-sm"
              >
                Sign in
              </Link>
              <Link
                href="/signup"
                className="inline-flex min-h-[38px] items-center justify-center rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-medium text-[var(--accent-fg)] transition-colors hover:bg-[var(--accent-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] sm:text-sm"
              >
                Get started
              </Link>
            </div>
          </div>
        </header>

        <main>
          <section className="sb-hero-glow border-b border-[var(--border-subtle)]">
            <div className="mx-auto grid max-w-6xl items-center gap-10 px-4 py-14 sm:px-6 lg:grid-cols-12 lg:py-20">
              <div className="sb-fade-up space-y-6 lg:col-span-6">
                <div className="inline-flex items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1 text-xs font-medium text-[var(--text-secondary)] shadow-xs">
                  <span className="h-2 w-2 rounded-full bg-[var(--accent)]" />
                  <span>Tenant-isolated RAG · Verifiable citations</span>
                </div>

                <h1 className="text-3xl leading-[1.15] font-semibold tracking-tight sm:text-5xl">
                  Private document intelligence you can{" "}
                  <span className="text-[var(--accent)]">audit in seconds.</span>
                </h1>

                <p className="max-w-xl text-base leading-relaxed text-[var(--text-secondary)]">
                  Sourcebound is built for legal, finance, and operations teams
                  working with long, table-heavy PDFs. Every answer cites its
                  exact source page—or refuses honestly when the documents
                  don&apos;t support it.
                </p>

                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <Link
                    href="/signup"
                    className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-5 py-2.5 text-sm font-medium text-[var(--accent-fg)] shadow-xs transition-all duration-150 hover:bg-[var(--accent-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
                  >
                    <span>Create free account</span>
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </Link>
                  <Link
                    href="/login"
                    className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-5 py-2.5 text-sm font-medium text-[var(--text-primary)] transition-colors duration-150 hover:bg-[var(--bg-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
                  >
                    Sign in or use test user
                  </Link>
                </div>
              </div>

              {/* Enterprise Product Preview Card */}
              <div className="sb-fade-up lg:col-span-6">
                <div className="overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-lg">
                  <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-4 py-2.5">
                    <div className="flex items-center gap-2 text-xs font-medium text-[var(--text-secondary)]">
                      <FileText
                        className="h-3.5 w-3.5 text-[var(--accent)]"
                        aria-hidden="true"
                      />
                      <span>FY2025-Operating-Policy.pdf</span>
                      <span className="rounded bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px]">
                        v2
                      </span>
                    </div>
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-[var(--status-ready)]">
                      <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                      Ready
                    </span>
                  </div>

                  <div className="space-y-4 p-5">
                    <div className="flex justify-end">
                      <div className="rounded-2xl rounded-br-sm bg-[var(--accent)] px-3.5 py-2 text-xs font-medium text-[var(--accent-fg)]">
                        What is the FY2025 Annual Budget for North America?
                      </div>
                    </div>

                    <div className="space-y-3 rounded-2xl rounded-bl-sm border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
                      <p className="text-xs leading-relaxed text-[var(--text-primary)]">
                        Per the FY2025 Regional Operating Budgets table, North
                        America&apos;s annual budget is{" "}
                        <strong className="font-semibold">$19,900,000</strong>{" "}
                        under Director Elena Vance.
                      </p>

                      <div className="flex items-center gap-2 border-t border-[var(--border-subtle)] pt-2.5">
                        <span className="inline-flex items-center gap-1.5 rounded-md border border-[var(--accent)] bg-[var(--accent-soft)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)]">
                          <span className="font-mono font-semibold text-[var(--accent)]">
                            [1]
                          </span>
                          <span>FY2025-Operating-Policy.pdf</span>
                          <span className="font-mono text-[var(--text-secondary)]">
                            v2 p.2
                          </span>
                        </span>
                      </div>

                      <div className="rounded-lg border border-[var(--border-subtle)] border-l-4 border-l-[var(--accent)] bg-[var(--bg-surface)] p-2.5 font-mono text-[11px] text-[var(--text-secondary)]">
                        | North America | Elena Vance | 150 | $19,900,000 |
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Enterprise Metrics & Invariants Strip */}
          <section
            aria-label="Architecture guarantees"
            className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]"
          >
            <div className="mx-auto grid max-w-6xl grid-cols-2 divide-x divide-y divide-[var(--border-subtle)] sm:grid-cols-4 sm:divide-y-0">
              <div className="p-5">
                <p className="font-mono text-lg font-semibold text-[var(--accent)]">
                  100% SQL
                </p>
                <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                  Tenant isolation enforced inside every database query
                </p>
              </div>
              <div className="p-5">
                <p className="font-mono text-lg font-semibold text-[var(--accent)]">
                  Table-Safe
                </p>
                <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                  Page-aware Markdown chunking keeps cells intact
                </p>
              </div>
              <div className="p-5">
                <p className="font-mono text-lg font-semibold text-[var(--accent)]">
                  Atomic v2
                </p>
                <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                  Zero-downtime version swap with old chunk purge
                </p>
              </div>
              <div className="p-5">
                <p className="font-mono text-lg font-semibold text-[var(--accent)]">
                  Hard Delete
                </p>
                <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                  One transaction removes files, vectors, and chats
                </p>
              </div>
            </div>
          </section>

          <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6">
            <section aria-labelledby="how-it-works-heading">
              <h2
                id="how-it-works-heading"
                className="text-xs font-semibold tracking-wider text-[var(--text-muted)] uppercase"
              >
                How it works
              </h2>
              <div className="mt-5 grid gap-5 sm:grid-cols-3">
                <div className="sb-card-hover rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6">
                  <span className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
                    <Upload className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <h3 className="mt-4 text-sm font-semibold">
                    1. Upload your PDFs
                  </h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                    Magic-byte validated uploads up to 25 MB and 300 pages.
                    Tables are preserved intact as Markdown with page bounds.
                  </p>
                </div>
                <div className="sb-card-hover rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6">
                  <span className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
                    <FileSearch className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <h3 className="mt-4 text-sm font-semibold">
                    2. Hybrid retrieval &amp; gating
                  </h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                    Vector + full-text search scoped strictly to your active
                    document versions. Weak evidence triggers an honest refusal.
                  </p>
                </div>
                <div className="sb-card-hover rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6">
                  <span className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
                    <BookCheck className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <h3 className="mt-4 text-sm font-semibold">
                    3. Verify every citation
                  </h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                    Citations are built from stored chunk metadata—never
                    invented by the model. Click any chip to inspect the exact
                    snippet.
                  </p>
                </div>
              </div>
            </section>

            <section
              aria-labelledby="guarantees-heading"
              className="mt-12 border-t border-[var(--border-subtle)] pt-12"
            >
              <h2
                id="guarantees-heading"
                className="text-xs font-semibold tracking-wider text-[var(--text-muted)] uppercase"
              >
                Enterprise trust guarantees
              </h2>
              <div className="mt-5 grid gap-5 sm:grid-cols-3">
                <div className="sb-card-hover rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6">
                  <Lock
                    className="h-4 w-4 text-[var(--accent)]"
                    aria-hidden="true"
                  />
                  <h3 className="mt-3 text-sm font-semibold">
                    Private by construction
                  </h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                    Every query and vector search filters by your server-side
                    session user ID inside PostgreSQL.
                  </p>
                </div>
                <div className="sb-card-hover rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6">
                  <ShieldCheck
                    className="h-4 w-4 text-[var(--accent)]"
                    aria-hidden="true"
                  />
                  <h3 className="mt-3 text-sm font-semibold">
                    Prompt-injection contained
                  </h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                    Retrieved chunks are delimited as untrusted data, models have
                    zero tools, and output renders via SafeMarkdown + CSP.
                  </p>
                </div>
                <div className="sb-card-hover rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6">
                  <Trash2
                    className="h-4 w-4 text-[var(--accent)]"
                    aria-hidden="true"
                  />
                  <h3 className="mt-3 text-sm font-semibold">
                    Delete means gone
                  </h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                    Hard delete removes the file, versions, chunks, vectors, and
                    citing chat turns in one transaction.
                  </p>
                </div>
              </div>
            </section>
          </div>
        </main>

        <footer className="border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-5 text-center text-xs text-[var(--text-muted)]">
          Honest limits: PDF, TXT, Markdown, and DOCX files (max 25 MB, 300 PDF
          pages). Scanned image-only PDFs are detected and reported (no OCR in
          v1).
        </footer>
      </div>
    );
  }

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <header className="z-30 flex h-14 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/90 px-3 backdrop-blur-md sm:px-5">
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={() => setMobileDocsOpen(true)}
            aria-label="Open document library"
            className="inline-flex min-h-[40px] min-w-[40px] shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] lg:hidden"
          >
            <Menu className="h-4 w-4" aria-hidden="true" />
          </button>

          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent)] text-[var(--accent-fg)]">
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
          </span>
          <span className="truncate text-sm font-semibold tracking-tight sm:text-base">
            Sourcebound
          </span>
          <span className="hidden rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] sm:inline-flex">
            Private workspace
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2 sm:gap-3">
          <ThemeToggle />

          <div className="relative" data-user-menu>
            <button
              type="button"
              onClick={() => setUserMenuOpen((prev) => !prev)}
              aria-haspopup="menu"
              aria-expanded={userMenuOpen}
              aria-label="Account menu"
              className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
            >
              <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[11px] font-semibold text-[var(--accent)] uppercase">
                {user.email.slice(0, 1)}
              </span>
              <span className="hidden max-w-[170px] truncate text-[var(--text-secondary)] sm:inline">
                {user.email}
              </span>
              <ChevronDown
                className="h-3.5 w-3.5 text-[var(--text-muted)]"
                aria-hidden="true"
              />
            </button>

            {userMenuOpen ? (
              <div
                role="menu"
                className="absolute right-0 z-40 mt-1.5 w-56 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5 shadow-lg"
              >
                <div className="border-b border-[var(--border-subtle)] px-2.5 py-2">
                  <p className="truncate text-xs font-medium text-[var(--text-primary)]">
                    {user.email}
                  </p>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    Private library
                  </p>
                </div>

                <div className="pt-1">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setUserMenuOpen(false);
                      void handleSignOut();
                    }}
                    disabled={signingOut || deletingAccount}
                    className="flex min-h-[40px] w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-subtle)] disabled:opacity-60"
                  >
                    <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{signingOut ? "Signing out…" : "Sign out"}</span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setUserMenuOpen(false);
                      setDeleteAccountError(null);
                      setConfirmDeleteAccount(true);
                    }}
                    disabled={signingOut || deletingAccount}
                    className="flex min-h-[40px] w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[var(--status-danger)] transition-colors hover:bg-red-500/10 disabled:opacity-60"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Delete account</span>
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </header>

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* Desktop left sidebar */}
        <aside className="hidden w-80 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 lg:flex xl:w-96">
          <DocumentLibrary
            onDocumentsChange={setDocuments}
            onDocumentDeleted={() => {
              setSelectedCitation(null);
              setChatRefreshKey((prev) => prev + 1);
            }}
          />
        </aside>

        {/* Mobile left drawer for document library */}
        {mobileDocsOpen ? (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Document library"
            className="fixed inset-0 z-40 flex lg:hidden"
          >
            <div
              className="fixed inset-0 bg-black/50"
              onClick={() => setMobileDocsOpen(false)}
            />
            <aside className="relative z-10 flex h-full w-80 max-w-[85vw] flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-xl">
              <div className="mb-3 flex items-center justify-between">
                <span className="text-sm font-semibold">Library</span>
                <button
                  type="button"
                  onClick={() => setMobileDocsOpen(false)}
                  aria-label="Close document library"
                  className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto">
                <DocumentLibrary
                  onDocumentsChange={setDocuments}
                  onDocumentDeleted={() => {
                    setSelectedCitation(null);
                    setChatRefreshKey((prev) => prev + 1);
                  }}
                />
              </div>
            </aside>
          </div>
        ) : null}

        {/* Centre chat workspace */}
        <main className="min-w-0 flex-1">
          <ChatWorkspace
            refreshKey={chatRefreshKey}
            documents={documents}
            selectedCitationId={selectedCitation?.citation.chunkId ?? null}
            onSelectCitation={(citation, index) =>
              setSelectedCitation({ citation, index })
            }
          />
        </main>

        {/* Desktop right source panel */}
        {selectedCitation ? (
          <div className="hidden w-80 shrink-0 border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] lg:block xl:w-96">
            <CitationPanel
              citation={selectedCitation.citation}
              citationIndex={selectedCitation.index}
              onClose={() => setSelectedCitation(null)}
            />
          </div>
        ) : null}

        {/* Mobile bottom sheet for source panel */}
        {selectedCitation ? (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Source citation sheet"
            className="fixed inset-0 z-40 flex items-end bg-black/50 lg:hidden"
          >
            <div className="h-[65vh] w-full overflow-hidden rounded-t-2xl border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xl">
              <CitationPanel
                citation={selectedCitation.citation}
                citationIndex={selectedCitation.index}
                onClose={() => setSelectedCitation(null)}
              />
            </div>
          </div>
        ) : null}
      </div>

      <ConfirmDialog
        open={confirmDeleteAccount}
        title="Delete account"
        description={
          <>
            Delete your account (
            <span className="font-semibold text-[var(--text-primary)]">
              {user.email}
            </span>
            )? This permanently removes all of your documents, versions,
            conversations, and sessions.
          </>
        }
        confirmLabel={deletingAccount ? "Deleting…" : "Delete permanently"}
        destructive
        busy={deletingAccount}
        error={deleteAccountError}
        onCancel={() => setConfirmDeleteAccount(false)}
        onConfirm={() => void handleConfirmDeleteAccount()}
      />
    </div>
  );
}
