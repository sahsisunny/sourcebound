"use client";

import {
  type ChangeEvent,
  type DragEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  ApiError,
  type DocumentItem,
  deleteDocument,
  listDocuments,
  retryDocument,
  uploadDocument,
  uploadNewVersion,
} from "../lib/api";

export interface DocumentLibraryProps {
  onReadyCountChange?: (count: number) => void;
  onDocumentDeleted?: () => void;
}

const POLL_INTERVAL_MS = 1500;

const STATUS_BADGE_STYLES: Record<
  DocumentItem["status"],
  { label: string; className: string }
> = {
  processing: {
    label: "Processing",
    className: "bg-amber-50 text-amber-800 border-amber-200",
  },
  ready: {
    label: "Ready",
    className: "bg-emerald-50 text-emerald-800 border-emerald-200",
  },
  failed: {
    label: "Failed",
    className: "bg-red-50 text-red-800 border-red-200",
  },
};

/**
 * Displays the user's document library, PDF upload dropzone, and ingestion status.
 */
export function DocumentLibrary({
  onReadyCountChange,
  onDocumentDeleted,
}: DocumentLibraryProps) {
  const fileInputId = useId();
  const versionFileInputId = useId();
  const deleteDialogTitleId = useId();
  const deleteDialogDescId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const versionFileInputRef = useRef<HTMLInputElement | null>(null);
  const versionTargetDocIdRef = useRef<string | null>(null);

  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [uploadingVersionId, setUploadingVersionId] = useState<string | null>(
    null,
  );
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDeleteDoc, setConfirmDeleteDoc] = useState<DocumentItem | null>(
    null,
  );
  const [isDragging, setIsDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [duplicateConflict, setDuplicateConflict] = useState<{
    file: File;
    existingDocumentId?: string;
  } | null>(null);

  useEffect(() => {
    if (!confirmDeleteDoc && !duplicateConflict) {
      return;
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") {
        return;
      }
      if (confirmDeleteDoc && deletingId === null) {
        setConfirmDeleteDoc(null);
      } else if (duplicateConflict && !uploading) {
        setDuplicateConflict(null);
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [confirmDeleteDoc, deletingId, duplicateConflict, uploading]);

  useEffect(() => {
    const readyCount = documents.filter((doc) => doc.status === "ready").length;
    onReadyCountChange?.(readyCount);
  }, [documents, onReadyCountChange]);

  useEffect(() => {
    let active = true;

    listDocuments()
      .then((docs) => {
        if (active) {
          setDocuments(docs);
        }
      })
      .catch((err: unknown) => {
        if (active) {
          setError(
            err instanceof ApiError
              ? err.message
              : "Failed to load documents.",
          );
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, []);

  const hasProcessing = documents.some(
    (doc) =>
      Boolean(doc.isUpdating) ||
      doc.status === "processing" ||
      doc.latestStatus === "processing",
  );

  useEffect(() => {
    if (!hasProcessing) {
      return;
    }

    let active = true;
    let inFlight = false;

    const intervalId = setInterval(() => {
      if (inFlight) {
        return;
      }
      inFlight = true;
      listDocuments()
        .then((docs) => {
          if (active) {
            setDocuments(docs);
          }
        })
        .catch(() => {
          // Keep polling on transient failures while processing.
        })
        .finally(() => {
          inFlight = false;
        });
    }, POLL_INTERVAL_MS);

    return () => {
      active = false;
      clearInterval(intervalId);
    };
  }, [hasProcessing]);

  async function handleUploadFile(file: File, mode?: "replace" | "keep_both") {
    setError(null);
    setDuplicateConflict(null);
    setUploading(true);

    try {
      const created = await uploadDocument(file, mode);
      setDocuments((prev) => [
        created,
        ...prev.filter((doc) => doc.id !== created.id),
      ]);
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
        });
      } else if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError("Unable to upload document. Please try again.");
      }
    } finally {
      setUploading(false);
    }
  }

  async function handleUploadNewVersion(documentId: string, file: File) {
    setError(null);
    setDuplicateConflict(null);
    setUploadingVersionId(documentId);

    try {
      const updated = await uploadNewVersion(documentId, file);
      setDocuments((prev) =>
        prev.map((doc) => (doc.id === updated.id ? updated : doc)),
      );
    } catch (err: unknown) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError("Unable to upload new version. Please try again.");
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
    event.target.value = "";
    const targetDocId = versionTargetDocIdRef.current;
    versionTargetDocIdRef.current = null;
    if (!file || !targetDocId) {
      return;
    }
    void handleUploadNewVersion(targetDocId, file);
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    if (!uploading) {
      setIsDragging(true);
    }
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDragging(false);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDragging(false);
    if (uploading) {
      return;
    }
    const file = event.dataTransfer.files?.[0];
    if (!file) {
      return;
    }
    void handleUploadFile(file);
  }

  async function handleRetry(id: string) {
    setError(null);
    setRetryingId(id);

    try {
      await retryDocument(id);
      const updated = await listDocuments();
      setDocuments(updated);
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
      const updated = await listDocuments();
      setDocuments(updated);
      setConfirmDeleteDoc(null);
      onDocumentDeleted?.();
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
    <section aria-labelledby="document-library-heading" className="space-y-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1
          id="document-library-heading"
          className="text-xl font-semibold tracking-tight text-stone-900"
        >
          Documents
        </h1>
        <p className="text-xs text-stone-500">
          PDF files only · Max 25 MB · Max 300 pages
        </p>
      </div>

      <div
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={`rounded-lg border border-dashed p-6 text-center transition-colors ${
          isDragging
            ? "border-stone-900 bg-stone-100"
            : "border-stone-300 bg-white"
        }`}
      >
        <label htmlFor={fileInputId} className="sr-only">
          Choose a PDF file to upload
        </label>
        <input
          id={fileInputId}
          ref={fileInputRef}
          type="file"
          accept=".pdf,application/pdf"
          disabled={uploading}
          onChange={handleFileChange}
          className="sr-only"
        />

        <p className="text-sm text-stone-700">
          Drag and drop a PDF here, or choose a file from your computer.
        </p>
        <p className="mt-1 text-xs text-stone-500">
          PDF files only · Max 25 MB · Max 300 pages
        </p>

        <div className="mt-4">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
            className="rounded-md bg-stone-900 px-4 py-2 text-sm font-medium text-stone-50 transition-colors hover:bg-stone-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {uploading ? "Uploading…" : "Upload PDF"}
          </button>
        </div>
      </div>

      {duplicateConflict ? (
        <div
          role="alertdialog"
          aria-label="Duplicate document name"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950"
        >
          <p className="min-w-0 flex-1">
            A document named &apos;{duplicateConflict.file.name}&apos; already
            exists. Replace it with a new version, or keep both?
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={uploading}
              onClick={() =>
                void handleUploadFile(duplicateConflict.file, "replace")
              }
              className="rounded-md bg-stone-900 px-3 py-1.5 text-xs font-medium text-stone-50 transition-colors hover:bg-stone-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900 disabled:cursor-not-allowed disabled:opacity-60"
            >
              Replace existing
            </button>
            <button
              type="button"
              disabled={uploading}
              onClick={() =>
                void handleUploadFile(duplicateConflict.file, "keep_both")
              }
              className="rounded-md border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-800 transition-colors hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900 disabled:cursor-not-allowed disabled:opacity-60"
            >
              Keep both
            </button>
            <button
              type="button"
              disabled={uploading}
              onClick={() => setDuplicateConflict(null)}
              className="rounded-md px-2.5 py-1.5 text-xs font-medium text-stone-600 transition-colors hover:bg-amber-100 hover:text-stone-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900 disabled:cursor-not-allowed disabled:opacity-60"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      <label htmlFor={versionFileInputId} className="sr-only">
        Choose a PDF file to upload as a new version
      </label>
      <input
        id={versionFileInputId}
        ref={versionFileInputRef}
        type="file"
        accept=".pdf,application/pdf"
        disabled={uploadingVersionId !== null}
        onChange={handleVersionFileChange}
        className="sr-only"
      />

      {error ? (
        <div
          role="alert"
          className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
        >
          {error}
        </div>
      ) : null}

      {loading ? (
        <p className="text-sm text-stone-500">Loading documents…</p>
      ) : documents.length === 0 ? (
        <div className="rounded-lg border border-stone-200 bg-white p-8 text-center">
          <p className="text-sm text-stone-600">
            No documents yet. Upload a PDF above to get started.
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-stone-200 rounded-lg border border-stone-200 bg-white">
          {documents.map((doc) => {
            const badge = STATUS_BADGE_STYLES[doc.status];
            return (
              <li key={doc.id} className="px-4 py-3.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium text-stone-900">
                        {doc.displayName}
                      </span>
                      <span className="text-xs text-stone-500">
                        v{doc.versionNumber}
                      </span>
                    </div>

                    {doc.status === "ready" && doc.pageCount !== null ? (
                      <p className="mt-0.5 text-xs text-stone-500">
                        {doc.pageCount}{" "}
                        {doc.pageCount === 1 ? "page" : "pages"}
                      </p>
                    ) : null}

                    {doc.latestStatus === "failed" &&
                    doc.activeVersionNumber != null ? (
                      <p className="mt-1 text-xs text-red-700">
                        Latest version failed:{" "}
                        {doc.failureReason ?? "Document processing failed."}{" "}
                        (keeping v{doc.activeVersionNumber} active)
                      </p>
                    ) : doc.status === "failed" ? (
                      <p className="mt-1 text-xs text-red-700">
                        {doc.failureReason ?? "Document processing failed."}
                      </p>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {doc.isUpdating ? (
                      <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-800">
                        Updating
                      </span>
                    ) : null}

                    <span
                      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${badge.className}`}
                    >
                      {badge.label}
                    </span>

                    <button
                      type="button"
                      onClick={() => {
                        versionTargetDocIdRef.current = doc.id;
                        versionFileInputRef.current?.click();
                      }}
                      disabled={
                        uploading ||
                        uploadingVersionId === doc.id ||
                        Boolean(doc.isUpdating) ||
                        doc.status === "processing" ||
                        doc.latestStatus === "processing"
                      }
                      className="rounded-md border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium text-stone-800 transition-colors hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {uploadingVersionId === doc.id
                        ? "Uploading…"
                        : "Upload new version"}
                    </button>

                    {doc.status === "failed" ? (
                      <button
                        type="button"
                        onClick={() => void handleRetry(doc.id)}
                        disabled={retryingId === doc.id || deletingId === doc.id}
                        className="rounded-md border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium text-stone-800 transition-colors hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {retryingId === doc.id ? "Retrying…" : "Retry"}
                      </button>
                    ) : null}

                    <button
                      type="button"
                      onClick={() => setConfirmDeleteDoc(doc)}
                      disabled={deletingId === doc.id}
                      className="rounded-md border border-red-200 bg-white px-2.5 py-1 text-xs font-medium text-red-700 transition-colors hover:bg-red-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {confirmDeleteDoc ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/40 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby={deleteDialogTitleId}
            aria-describedby={deleteDialogDescId}
            className="w-full max-w-md rounded-lg border border-stone-200 bg-white p-6 shadow-lg"
          >
            <h2
              id={deleteDialogTitleId}
              className="text-base font-semibold text-stone-900"
            >
              Delete document
            </h2>
            <p
              id={deleteDialogDescId}
              className="mt-2 text-sm text-stone-600"
            >
              Delete &apos;{confirmDeleteDoc.displayName}&apos;? This is
              permanent and will remove the file, all versions, and any chat
              answers citing it.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteDoc(null)}
                disabled={deletingId !== null}
                className="rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm font-medium text-stone-800 transition-colors hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900 disabled:cursor-not-allowed disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDelete()}
                disabled={deletingId !== null}
                className="rounded-md bg-red-600 px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-red-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {deletingId !== null ? "Deleting…" : "Delete permanently"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
