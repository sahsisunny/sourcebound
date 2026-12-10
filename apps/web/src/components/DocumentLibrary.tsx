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
  listDocuments,
  retryDocument,
  uploadDocument,
} from "../lib/api";

export interface DocumentLibraryProps {
  onReadyCountChange?: (count: number) => void;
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
}: DocumentLibraryProps) {
  const fileInputId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  const hasProcessing = documents.some((doc) => doc.status === "processing");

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

  async function handleUploadFile(file: File) {
    setError(null);
    setUploading(true);

    try {
      const created = await uploadDocument(file);
      setDocuments((prev) => [
        created,
        ...prev.filter((doc) => doc.id !== created.id),
      ]);
    } catch (err: unknown) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError("Unable to upload document. Please try again.");
      }
    } finally {
      setUploading(false);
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
            className="rounded-md bg-stone-900 px-4 py-2 text-sm font-medium text-stone-50 transition-colors hover:bg-stone-800 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {uploading ? "Uploading…" : "Upload PDF"}
          </button>
        </div>
      </div>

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

                    {doc.status === "failed" ? (
                      <p className="mt-1 text-xs text-red-700">
                        {doc.failureReason ?? "Document processing failed."}
                      </p>
                    ) : null}
                  </div>

                  <div className="flex items-center gap-2">
                    <span
                      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${badge.className}`}
                    >
                      {badge.label}
                    </span>

                    {doc.status === "failed" ? (
                      <button
                        type="button"
                        onClick={() => void handleRetry(doc.id)}
                        disabled={retryingId === doc.id}
                        className="rounded-md border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium text-stone-800 transition-colors hover:bg-stone-100 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {retryingId === doc.id ? "Retrying…" : "Retry"}
                      </button>
                    ) : null}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
