import { getApiBaseUrl } from "./config";

export interface AuthUser {
  id: string;
  email: string;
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
