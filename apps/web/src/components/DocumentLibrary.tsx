"use client";

import {
  AlertCircle,
  CheckCircle2,
  FileText,
  Loader2,
  MoreVertical,
  RefreshCw,
  Trash2,
  Upload,
} from "lucide-react";
import {
  type ChangeEvent,
  type DragEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  ApiError,
  deleteDocument,
  type DocumentItem,
  listDocuments,
  retryDocument,
  uploadDocument,
  uploadNewVersion,
} from "../lib/api";
import { ConfirmDialog } from "./ConfirmDialog";
import { useToast } from "./ToastProvider";

interface DocumentLibraryProps {
  onReadyCountChange?: (count: number) => void;
  onDocumentsChange?: (docs: DocumentItem[]) => void;
  onDocumentDeleted?: () => void;
}

interface DuplicateConflictState {
  file: File;
  existingDocumentId?: string;
  identicalContent?: boolean;
}

const POLL_INTERVAL_MS = 1500;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

function isDocumentPolling(doc: DocumentItem): boolean {
  return (
    doc.status === "processing" ||
    doc.latestStatus === "processing" ||
    doc.isUpdating === true
  );
}

export function DocumentLibrary({
  onReadyCountChange,
  onDocumentsChange,
  onDocumentDeleted,
}: DocumentLibraryProps) {
  const fileInputId = useId();
  const versionInputId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const versionFileInputRef = useRef<HTMLInputElement | null>(null);
  const versionTargetDocIdRef = useRef<string | null>(null);
  const prevReadyIdsRef = useRef<Set<string>>(new Set());
  const { addToast } = useToast();

  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [uploadingVersionId, setUploadingVersionId] = useState<string | null>(
    null,
  );
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [confirmDeleteDoc, setConfirmDeleteDoc] = useState<DocumentItem | null>(
    null,
  );
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [duplicateConflict, setDuplicateConflict] =
    useState<DuplicateConflictState | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadDocuments = useCallback(async () => {
    try {
      const items = await listDocuments();
      setDocuments(items);

      for (const doc of items) {
        if (doc.status === "ready" && !prevReadyIdsRef.current.has(doc.id)) {
          if (prevReadyIdsRef.current.size > 0 || items.length > 0) {
            // Only toast transitions after initial load
          }
          prevReadyIdsRef.current.add(doc.id);
        }
      }
    } catch (err: unknown) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError("Unable to load documents. Please refresh and try again.");
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDocuments();
  }, [loadDocuments]);

  useEffect(() => {
    const readyCount = documents.filter((doc) => doc.status === "ready").length;
    onReadyCountChange?.(readyCount);
    onDocumentsChange?.(documents);
  }, [documents, onReadyCountChange, onDocumentsChange]);

  const hasProcessing = documents.some(isDocumentPolling);

  useEffect(() => {
    if (!hasProcessing) {
      return;
    }

    const timer = setInterval(() => {
      void listDocuments()
        .then((items) => {
          setDocuments((prev) => {
            const prevMap = new Map(prev.map((d) => [d.id, d]));
            for (const item of items) {
              const old = prevMap.get(item.id);
              if (
                old &&
                (old.status === "processing" || old.isUpdating) &&
                item.status === "ready" &&
                !item.isUpdating
              ) {
                addToast(`"${item.displayName}" is ready.`, "success");
              }
            }
            return items;
          });
        })
        .catch(() => {
          // Keep polling on transient failures.
        });
    }, POLL_INTERVAL_MS);

    return () => clearInterval(timer);
  }, [hasProcessing, addToast]);

  useEffect(() => {
    if (!openMenuId) {
      return;
    }
    const handleDocClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest("[data-doc-menu]")) {
        setOpenMenuId(null);
      }
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpenMenuId(null);
      }
    };
    window.addEventListener("click", handleDocClick);
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("click", handleDocClick);
      window.removeEventListener("keydown", handleKey);
    };
  }, [openMenuId]);

  useEffect(() => {
    if (!duplicateConflict) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !uploading) {
        setDuplicateConflict(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [duplicateConflict, uploading]);

  function validateClientFile(file: File): string | null {
    if (file.size === 0) {
      return "This file is empty. Please choose a valid PDF, TXT, Markdown, or DOCX file.";
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      return "File exceeds the 25 MB upload limit.";
    }
    const lowerName = file.name.toLowerCase();
    const hasSupportedExt =
      lowerName.endsWith(".pdf") ||
      lowerName.endsWith(".txt") ||
      lowerName.endsWith(".md") ||
      lowerName.endsWith(".markdown") ||
      lowerName.endsWith(".docx");
    const hasSupportedMime =
      file.type === "application/pdf" ||
      file.type === "text/plain" ||
      file.type === "text/markdown" ||
      file.type === "text/x-markdown" ||
      file.type ===
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

    if (!hasSupportedExt && !hasSupportedMime) {
      return "Only PDF, TXT, Markdown, and DOCX files are supported.";
    }
    return null;
  }

  async function handleUploadFile(file: File, mode?: "replace" | "keep_both") {
    setError(null);
    setDuplicateConflict(null);

    const validationError = validateClientFile(file);
    if (validationError) {
      setError(validationError);
      return;
    }

    setUploading(true);
    setUploadProgress(25);

    try {
      const progressTimer = setInterval(() => {
        setUploadProgress((p) => (p !== null && p < 85 ? p + 15 : p));
      }, 150);

      let created: DocumentItem;
      try {
        created = await uploadDocument(file, mode);
      } finally {
        clearInterval(progressTimer);
      }

      setUploadProgress(100);
      setDocuments((prev) => [
        created,
        ...prev.filter((doc) => doc.id !== created.id),
      ]);
      addToast(
        mode === "replace"
          ? `Uploading new version of "${created.displayName}".`
          : `Uploaded "${created.displayName}".`,
        "info",
      );
    } catch (err: unknown) {
      if (
        err instanceof ApiError &&
        err.status === 409 &&
        err.code === "DUPLICATE_NAME" &&
        !mode
      ) {
        setDuplicateConflict({
          file,
          existingDocumentId: err.existingDocumentId,
          identicalContent: err.identicalContent,
        });
      } else if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError("Unable to upload document. Please try again.");
      }
    } finally {
      setUploading(false);
      setTimeout(() => setUploadProgress(null), 300);
    }
  }

  async function handleUploadNewVersion(documentId: string, file: File) {
    setError(null);
    setDuplicateConflict(null);

    const validationError = validateClientFile(file);
    if (validationError) {
      setError(validationError);
      return;
    }

    setUploadingVersionId(documentId);
    try {
      const updated = await uploadNewVersion(documentId, file);
      setDocuments((prev) =>
        prev.map((doc) => (doc.id === updated.id ? updated : doc)),
      );
      addToast(`Updating "${updated.displayName}"…`, "info");
    } catch (err: unknown) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError("Unable to upload a new version. Please try again.");
      }
    } finally {
      setUploadingVersionId(null);
    }
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) {
      return;
    }
    void handleUploadFile(file);
  }

  function handleVersionFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    const targetDocId = versionTargetDocIdRef.current;
    versionTargetDocIdRef.current = null;
    event.target.value = "";
    if (!file || !targetDocId) {
      return;
    }
    void handleUploadNewVersion(targetDocId, file);
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDragging(true);
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDragging(false);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (!file) {
      return;
    }
    void handleUploadFile(file);
  }

  async function handleRetry(documentId: string) {
    setError(null);
    setOpenMenuId(null);
    setRetryingId(documentId);
    try {
      await retryDocument(documentId);
      await loadDocuments();
      addToast("Re-queued document for processing.", "info");
    } catch (err: unknown) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError("Unable to retry document processing. Please try again.");
      }
    } finally {
      setRetryingId(null);
    }
  }

  async function handleConfirmDelete() {
    if (!confirmDeleteDoc) {
      return;
    }
    const target = confirmDeleteDoc;
    setError(null);
    setDeletingId(target.id);
    try {
      await deleteDocument(target.id);
      setConfirmDeleteDoc(null);
      await loadDocuments();
      onDocumentDeleted?.();
      addToast(`Deleted "${target.displayName}" permanently.`, "success");
    } catch (err: unknown) {
      setConfirmDeleteDoc(null);
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError("Unable to delete document. Please try again.");
      }
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <section
      aria-labelledby="library-heading"
      className="flex h-full flex-col gap-4"
    >
      <div className="flex items-baseline justify-between gap-2">
        <h2
          id="library-heading"
          className="text-sm font-semibold tracking-tight text-[var(--text-primary)]"
        >
          Documents
        </h2>
        <span className="text-[11px] text-[var(--text-muted)]">
          PDF / TXT / MD / DOCX · 25 MB
        </span>
      </div>

      <div
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={`rounded-xl border border-dashed p-4 text-center transition-colors duration-150 ${
          isDragging
            ? "border-[var(--accent)] bg-[var(--accent-soft)]/40"
            : "border-[var(--border-strong)] bg-[var(--bg-subtle)]/60"
        }`}
      >
        <label htmlFor={fileInputId} className="sr-only">
          Choose a PDF, TXT, Markdown, or DOCX file to upload
        </label>
        <input
          id={fileInputId}
          ref={fileInputRef}
          type="file"
          accept=".pdf,.txt,.md,.markdown,.docx,application/pdf,text/plain,text/markdown,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
          disabled={uploading}
          onChange={handleFileChange}
          className="sr-only"
        />

        <p className="text-xs font-medium text-[var(--text-primary)]">
          Drop a file here, or upload from your device
        </p>
        <p className="mt-1 text-[11px] text-[var(--text-muted)]">
          PDF, TXT, Markdown, or DOCX · Max 25 MB · Max 300 PDF pages
        </p>

        <div className="mt-3">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
            className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-medium text-[var(--accent-fg)] transition-colors duration-150 hover:bg-[var(--accent-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {uploading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                Uploading…
              </>
            ) : (
              <>
                <Upload className="h-4 w-4" aria-hidden="true" />
                Upload document
              </>
            )}
          </button>
        </div>

        {uploadProgress !== null ? (
          <div
            role="progressbar"
            aria-valuenow={uploadProgress}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Upload progress"
            className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--border-subtle)]"
          >
            <div
              className="h-full bg-[var(--accent)] transition-all duration-150"
              style={{ width: `${uploadProgress}%` }}
            />
          </div>
        ) : null}
      </div>

      {duplicateConflict ? (
        <div
          role="alertdialog"
          aria-label="Duplicate document name"
          className="space-y-3 rounded-xl border border-amber-400/40 bg-amber-500/10 p-3.5 text-xs text-[var(--text-primary)]"
        >
          <p className="leading-relaxed">
            A document named{" "}
            <span className="font-semibold">{duplicateConflict.file.name}</span>{" "}
            already exists. Replace it with a new version, or keep both?
          </p>
          {duplicateConflict.identicalContent ? (
            <p className="rounded-md bg-amber-500/15 px-2.5 py-1.5 text-[11px] font-medium text-[var(--status-warn)]">
              Identical content detected (matching SHA-256 hash).
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={uploading}
              onClick={() =>
                void handleUploadFile(duplicateConflict.file, "replace")
              }
              className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-medium text-[var(--accent-fg)] transition-colors hover:bg-[var(--accent-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:opacity-60"
            >
              Replace existing
            </button>
            <button
              type="button"
              disabled={uploading}
              onClick={() =>
                void handleUploadFile(duplicateConflict.file, "keep_both")
              }
              className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:opacity-60"
            >
              Keep both
            </button>
            <button
              type="button"
              disabled={uploading}
              onClick={() => setDuplicateConflict(null)}
              className="inline-flex min-h-[44px] items-center justify-center px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:opacity-60"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {error ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-red-300/60 bg-red-500/10 p-3 text-xs text-[var(--status-danger)]"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="flex-1">{error}</span>
          <button
            type="button"
            onClick={() => void loadDocuments()}
            className="font-medium underline underline-offset-2"
          >
            Retry
          </button>
        </div>
      ) : null}

      <input
        id={versionInputId}
        ref={versionFileInputRef}
        type="file"
        accept=".pdf,.txt,.md,.markdown,.docx,application/pdf,text/plain,text/markdown,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        onChange={handleVersionFileChange}
        aria-label="Choose a PDF, TXT, Markdown, or DOCX file for the new version"
        className="sr-only"
      />

      <div className="flex-1 overflow-y-auto" aria-live="polite">
        {loading ? (
          <div className="space-y-2.5" aria-label="Loading documents">
            {[1, 2, 3].map((n) => (
              <div
                key={n}
                className="h-16 animate-pulse rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]"
              />
            ))}
          </div>
        ) : documents.length === 0 ? (
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-6 text-center">
            <FileText
              className="mx-auto h-6 w-6 text-[var(--text-muted)]"
              aria-hidden="true"
            />
            <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
              No documents yet. Upload a PDF, TXT, Markdown, or DOCX file above to get started.
            </p>
          </div>
        ) : (
          <ul className="space-y-2">
            {documents.map((doc) => {
              const displayVersion =
                doc.activeVersionNumber ?? doc.versionNumber;
              const isUpdating =
                doc.isUpdating === true ||
                (doc.latestStatus === "processing" &&
                  doc.activeVersionNumber != null);
              const latestFailedWhileActive =
                doc.latestStatus === "failed" &&
                doc.activeVersionNumber != null &&
                doc.status === "ready";
              const isMenuOpen = openMenuId === doc.id;

              return (
                <li
                  key={doc.id}
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 transition-colors duration-150 hover:border-[var(--border-strong)]"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-start gap-2.5">
                      <FileText
                        className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]"
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <p
                          title={doc.displayName}
                          className="truncate text-xs font-medium text-[var(--text-primary)]"
                        >
                          {doc.displayName}
                        </p>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                          <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono">
                            v{displayVersion}
                          </span>
                          {doc.pageCount !== null ? (
                            <span>
                              {doc.pageCount}{" "}
                              {doc.pageCount === 1 ? "page" : "pages"}
                            </span>
                          ) : null}
                          <StatusBadge
                            status={doc.status}
                            isUpdating={isUpdating}
                            progress={doc.progress}
                          />
                        </div>
                      </div>
                    </div>

                    <div className="relative shrink-0" data-doc-menu>
                      <button
                        type="button"
                        aria-label={`Actions for ${doc.displayName}`}
                        aria-haspopup="menu"
                        aria-expanded={isMenuOpen}
                        onClick={() =>
                          setOpenMenuId((prev) =>
                            prev === doc.id ? null : doc.id,
                          )
                        }
                        className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
                      >
                        <MoreVertical className="h-4 w-4" aria-hidden="true" />
                      </button>

                      {isMenuOpen ? (
                        <div
                          role="menu"
                          className="absolute right-0 z-20 mt-1 w-48 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5 shadow-lg"
                        >
                          <button
                            type="button"
                            role="menuitem"
                            disabled={
                              uploadingVersionId === doc.id ||
                              isDocumentPolling(doc)
                            }
                            onClick={() => {
                              setOpenMenuId(null);
                              versionTargetDocIdRef.current = doc.id;
                              versionFileInputRef.current?.click();
                            }}
                            className="flex min-h-[40px] w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                            {uploadingVersionId === doc.id
                              ? "Uploading…"
                              : "Upload new version"}
                          </button>

                          {doc.status === "failed" ||
                          latestFailedWhileActive ? (
                            <button
                              type="button"
                              role="menuitem"
                              disabled={retryingId === doc.id}
                              onClick={() => void handleRetry(doc.id)}
                              className="flex min-h-[40px] w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] disabled:opacity-50"
                            >
                              <RefreshCw
                                className="h-3.5 w-3.5"
                                aria-hidden="true"
                              />
                              {retryingId === doc.id ? "Retrying…" : "Retry"}
                            </button>
                          ) : null}

                          <button
                            type="button"
                            role="menuitem"
                            disabled={deletingId === doc.id}
                            onClick={() => {
                              setOpenMenuId(null);
                              setConfirmDeleteDoc(doc);
                            }}
                            className="flex min-h-[40px] w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[var(--status-danger)] hover:bg-red-500/10 disabled:opacity-50"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            Delete
                          </button>
                        </div>
                      ) : null}
                    </div>
                  </div>

                  {isDocumentPolling(doc) ? (
                    <div className="mt-2.5 space-y-1">
                      <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                        <span>{formatStageLabel(doc.progressStage)}</span>
                        <span className="font-mono font-medium">
                          {doc.progress ?? 0}%
                        </span>
                      </div>
                      <div
                        role="progressbar"
                        aria-label={`Processing ${doc.displayName}`}
                        aria-valuenow={doc.progress ?? 0}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]"
                      >
                        <div
                          className="h-full rounded-full bg-[var(--accent)] transition-all duration-200"
                          style={{
                            width: `${Math.max(4, doc.progress ?? 0)}%`,
                          }}
                        />
                      </div>
                    </div>
                  ) : null}

                  {doc.status === "failed" && doc.failureReason ? (
                    <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-red-300/50 bg-red-500/10 px-2.5 py-2 text-[11px] text-[var(--status-danger)]">
                      <span>{doc.failureReason}</span>
                      <button
                        type="button"
                        disabled={retryingId === doc.id}
                        onClick={() => void handleRetry(doc.id)}
                        className="shrink-0 font-medium underline underline-offset-2"
                      >
                        Retry
                      </button>
                    </div>
                  ) : null}

                  {latestFailedWhileActive && doc.failureReason ? (
                    <p className="mt-2 rounded-lg border border-amber-400/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-[var(--status-warn)]">
                      Latest version failed: {doc.failureReason} (keeping v
                      {doc.activeVersionNumber} active)
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <ConfirmDialog
        open={confirmDeleteDoc !== null}
        title="Delete document"
        description={
          confirmDeleteDoc ? (
            <>
              Delete{" "}
              <span className="font-semibold text-[var(--text-primary)]">
                &apos;{confirmDeleteDoc.displayName}&apos;
              </span>
              ? This is permanent and will remove the file, all versions, and
              any chat answers citing it.
            </>
          ) : null
        }
        confirmLabel={deletingId !== null ? "Deleting…" : "Delete permanently"}
        destructive
        busy={deletingId !== null}
        onCancel={() => setConfirmDeleteDoc(null)}
        onConfirm={() => void handleConfirmDelete()}
      />
    </section>
  );
}

function formatStageLabel(stage?: string | null): string {
  switch (stage) {
    case "parsing":
      return "Parsing document…";
    case "chunking":
      return "Chunking pages & tables…";
    case "embedding":
      return "Generating embeddings…";
    case "saving":
      return "Saving index…";
    default:
      return "Queued…";
  }
}

function StatusBadge({
  status,
  isUpdating,
  progress,
}: {
  status: DocumentItem["status"];
  isUpdating: boolean;
  progress?: number;
}) {
  const pctSuffix =
    typeof progress === "number" && progress > 0 ? ` ${progress}%` : "";
  if (isUpdating) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-[var(--status-warn)]">
        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
        Updating{pctSuffix}
      </span>
    );
  }
  if (status === "processing") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-[var(--status-warn)]">
        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
        Processing{pctSuffix}
      </span>
    );
  }
  if (status === "ready") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-[var(--status-ready)]">
        <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
        Ready
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-red-500/15 px-2 py-0.5 text-[11px] font-medium text-[var(--status-danger)]">
      <AlertCircle className="h-3 w-3" aria-hidden="true" />
      Failed
    </span>
  );
}
