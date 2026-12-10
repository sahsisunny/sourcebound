import { getApiBaseUrl } from "./config";

export interface AuthUser {
  id: string;
  email: string;
}

export interface DocumentItem {
  id: string;
  displayName: string;
  versionNumber: number;
  status: "processing" | "ready" | "failed";
  failureReason: string | null;
  pageCount: number | null;
  createdAt: string;
}

/**
 * Error thrown when an API request returns a non-2xx HTTP status.
 */
export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

async function parseErrorMessage(response: Response): Promise<string> {
  const fallback = response.statusText || "Request failed";

  try {
    const data: unknown = await response.json();
    if (isRecord(data)) {
      if (typeof data.error === "string" && data.error.trim().length > 0) {
        return data.error;
      }
      if (typeof data.message === "string" && data.message.trim().length > 0) {
        return data.message;
      }
    }
  } catch {
    // Ignore JSON parse failures on non-JSON error responses.
  }

  return fallback;
}

function extractAuthUser(payload: unknown): AuthUser {
  const candidate =
    isRecord(payload) && isRecord(payload.user) ? payload.user : payload;

  if (
    isRecord(candidate) &&
    typeof candidate.id === "string" &&
    typeof candidate.email === "string"
  ) {
    return { id: candidate.id, email: candidate.email };
  }

  throw new Error("Invalid user response from server");
}

function isDocumentStatus(
  value: unknown,
): value is DocumentItem["status"] {
  return value === "processing" || value === "ready" || value === "failed";
}

function extractDocumentItem(payload: unknown): DocumentItem {
  const candidate =
    isRecord(payload) && isRecord(payload.document)
      ? payload.document
      : payload;

  if (
    isRecord(candidate) &&
    typeof candidate.id === "string" &&
    typeof candidate.displayName === "string" &&
    typeof candidate.versionNumber === "number" &&
    isDocumentStatus(candidate.status) &&
    (candidate.failureReason === null ||
      typeof candidate.failureReason === "string") &&
    (candidate.pageCount === null || typeof candidate.pageCount === "number") &&
    typeof candidate.createdAt === "string"
  ) {
    return {
      id: candidate.id,
      displayName: candidate.displayName,
      versionNumber: candidate.versionNumber,
      status: candidate.status,
      failureReason: candidate.failureReason,
      pageCount: candidate.pageCount,
      createdAt: candidate.createdAt,
    };
  }

  throw new Error("Invalid document response from server");
}

function extractDocumentList(payload: unknown): DocumentItem[] {
  const candidate =
    isRecord(payload) && Array.isArray(payload.documents)
      ? payload.documents
      : payload;

  if (!Array.isArray(candidate)) {
    throw new Error("Invalid documents list response from server");
  }

  return candidate.map(extractDocumentItem);
}

/**
 * Performs a typed JSON/cookie-authenticated request against the Sourcebound API.
 */
export async function apiFetch<T>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const url = `${getApiBaseUrl()}${normalizedPath}`;
  const headers = new Headers(init?.headers);

  if (
    init?.body !== undefined &&
    !(init.body instanceof FormData) &&
    !headers.has("Content-Type")
  ) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch(url, {
    ...init,
    headers,
    credentials: "include",
  });

  if (!response.ok) {
    throw new ApiError(response.status, await parseErrorMessage(response));
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const text = await response.text();
  if (!text) {
    return undefined as T;
  }

  return JSON.parse(text) as T;
}

/**
 * Returns the currently authenticated user, or null if not signed in.
 */
export async function getMe(): Promise<AuthUser | null> {
  try {
    const data = await apiFetch<unknown>("/auth/me", { method: "GET" });
    return extractAuthUser(data);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      return null;
    }
    throw err;
  }
}

/**
 * Creates a new user account and starts an authenticated session.
 */
export async function signup(
  email: string,
  password: string,
): Promise<AuthUser> {
  const data = await apiFetch<unknown>("/auth/signup", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  return extractAuthUser(data);
}

/**
 * Authenticates an existing user and starts a session.
 */
export async function login(
  email: string,
  password: string,
): Promise<AuthUser> {
  const data = await apiFetch<unknown>("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  return extractAuthUser(data);
}

/**
 * Ends the current user session.
 */
export async function logout(): Promise<void> {
  await apiFetch<void>("/auth/logout", { method: "POST" });
}

/**
 * Lists all documents owned by the authenticated user.
 */
export async function listDocuments(): Promise<DocumentItem[]> {
  const data = await apiFetch<unknown>("/documents", { method: "GET" });
  return extractDocumentList(data);
}

/**
 * Uploads a PDF document for background ingestion.
 */
export async function uploadDocument(file: File): Promise<DocumentItem> {
  const formData = new FormData();
  formData.append("file", file);

  const data = await apiFetch<unknown>("/documents", {
    method: "POST",
    body: formData,
  });
  return extractDocumentItem(data);
}

/**
 * Retries ingestion for a failed document.
 */
export async function retryDocument(id: string): Promise<void> {
  await apiFetch<void>(`/documents/${encodeURIComponent(id)}/retry`, {
    method: "POST",
  });
}
