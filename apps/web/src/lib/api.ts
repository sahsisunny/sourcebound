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
  activeVersionNumber?: number | null;
  latestVersionNumber?: number;
  latestStatus?: "processing" | "ready" | "failed";
  isUpdating?: boolean;
  progress?: number;
  progressStage?: string | null;
}

export interface Citation {
  chunkId: string;
  documentId: string;
  documentName: string;
  versionNumber: number;
  pageStart: number;
  pageEnd: number;
  snippet: string;
  superseded: boolean;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  citations: Citation[];
  createdAt: string;
  durationMs?: number;
}

export interface ConversationSummary {
  id: string;
  title: string;
  createdAt: string;
}

export interface ConversationDetail extends ConversationSummary {
  messages: ChatMessage[];
}

export interface StreamChatDonePayload {
  conversationId: string;
  messageId: string;
  answer?: string;
  citations: Citation[];
  refused?: boolean;
  durationMs?: number;
}

export interface StreamChatOptions {
  question: string;
  conversationId?: string;
  documentId?: string;
  signal?: AbortSignal;
  onToken: (token: string) => void;
  onDone: (payload: StreamChatDonePayload) => void;
}

export interface ApiErrorOptions {
  code?: string;
  existingDocumentId?: string;
  identicalContent?: boolean;
}

/**
 * Error thrown when an API request returns a non-2xx HTTP status.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly existingDocumentId?: string;
  readonly identicalContent?: boolean;

  constructor(status: number, message: string, options?: ApiErrorOptions) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    if (options?.code !== undefined) {
      this.code = options.code;
    }
    if (options?.existingDocumentId !== undefined) {
      this.existingDocumentId = options.existingDocumentId;
    }
    if (options?.identicalContent !== undefined) {
      this.identicalContent = options.identicalContent;
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

interface ParsedErrorPayload {
  message: string;
  code?: string;
  existingDocumentId?: string;
  identicalContent?: boolean;
}

async function parseErrorPayload(
  response: Response,
): Promise<ParsedErrorPayload> {
  const fallback = response.statusText || "Request failed";

  try {
    const data: unknown = await response.json();
    if (isRecord(data)) {
      const message =
        typeof data.error === "string" && data.error.trim().length > 0
          ? data.error
          : typeof data.message === "string" && data.message.trim().length > 0
            ? data.message
            : fallback;
      const code = typeof data.code === "string" ? data.code : undefined;
      const existingDocumentId =
        typeof data.existingDocumentId === "string"
          ? data.existingDocumentId
          : undefined;
      const identicalContent =
        typeof data.identicalContent === "boolean"
          ? data.identicalContent
          : undefined;
      return { message, code, existingDocumentId, identicalContent };
    }
  } catch {
    // Ignore JSON parse failures on non-JSON error responses.
  }

  return { message: fallback };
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
      ...(candidate.activeVersionNumber === null ||
      typeof candidate.activeVersionNumber === "number"
        ? { activeVersionNumber: candidate.activeVersionNumber }
        : {}),
      ...(typeof candidate.latestVersionNumber === "number"
        ? { latestVersionNumber: candidate.latestVersionNumber }
        : {}),
      ...(isDocumentStatus(candidate.latestStatus)
        ? { latestStatus: candidate.latestStatus }
        : {}),
      ...(typeof candidate.isUpdating === "boolean"
        ? { isUpdating: candidate.isUpdating }
        : {}),
      ...(typeof candidate.progress === "number"
        ? { progress: candidate.progress }
        : {}),
      ...(candidate.progressStage === null ||
      typeof candidate.progressStage === "string"
        ? { progressStage: candidate.progressStage }
        : {}),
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
    const parsed = await parseErrorPayload(response);
    throw new ApiError(response.status, parsed.message, {
      code: parsed.code,
      existingDocumentId: parsed.existingDocumentId,
      identicalContent: parsed.identicalContent,
    });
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
 * Permanently deletes the authenticated user's account and all associated data.
 */
export async function deleteAccount(): Promise<void> {
  await apiFetch<void>("/auth/account", { method: "DELETE" });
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
export async function uploadDocument(
  file: File,
  mode?: "replace" | "keep_both",
): Promise<DocumentItem> {
  const formData = new FormData();
  formData.append("file", file);
  if (mode) {
    formData.append("mode", mode);
  }

  const data = await apiFetch<unknown>("/documents/upload", {
    method: "POST",
    body: formData,
  });
  return extractDocumentItem(data);
}

/**
 * Uploads a new version for an existing document.
 */
export async function uploadNewVersion(
  documentId: string,
  file: File,
): Promise<DocumentItem> {
  const formData = new FormData();
  formData.append("file", file);

  const data = await apiFetch<unknown>(
    `/documents/${encodeURIComponent(documentId)}/versions`,
    {
      method: "POST",
      body: formData,
    },
  );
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

/**
 * Permanently deletes a document and all its versions, chunks, and citing answers.
 */
export async function deleteDocument(id: string): Promise<void> {
  await apiFetch<void>(`/documents/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

function extractCitation(payload: unknown): Citation {
  if (
    isRecord(payload) &&
    typeof payload.chunkId === "string" &&
    typeof payload.documentId === "string" &&
    typeof payload.documentName === "string" &&
    typeof payload.versionNumber === "number" &&
    typeof payload.pageStart === "number" &&
    typeof payload.pageEnd === "number" &&
    typeof payload.snippet === "string" &&
    typeof payload.superseded === "boolean"
  ) {
    return {
      chunkId: payload.chunkId,
      documentId: payload.documentId,
      documentName: payload.documentName,
      versionNumber: payload.versionNumber,
      pageStart: payload.pageStart,
      pageEnd: payload.pageEnd,
      snippet: payload.snippet,
      superseded: payload.superseded,
    };
  }

  throw new Error("Invalid citation payload from server");
}

function extractCitations(payload: unknown): Citation[] {
  if (!Array.isArray(payload)) {
    return [];
  }
  return payload.map(extractCitation);
}

function extractChatMessage(payload: unknown): ChatMessage {
  if (
    isRecord(payload) &&
    typeof payload.id === "string" &&
    (payload.role === "user" || payload.role === "assistant") &&
    typeof payload.content === "string" &&
    typeof payload.createdAt === "string"
  ) {
    return {
      id: payload.id,
      role: payload.role,
      content: payload.content,
      citations: extractCitations(payload.citations),
      createdAt: payload.createdAt,
    };
  }

  throw new Error("Invalid chat message response from server");
}

function extractConversationSummary(payload: unknown): ConversationSummary {
  if (
    isRecord(payload) &&
    typeof payload.id === "string" &&
    typeof payload.title === "string" &&
    typeof payload.createdAt === "string"
  ) {
    return {
      id: payload.id,
      title: payload.title,
      createdAt: payload.createdAt,
    };
  }

  throw new Error("Invalid conversation response from server");
}

function extractConversationList(payload: unknown): ConversationSummary[] {
  const candidate =
    isRecord(payload) && Array.isArray(payload.conversations)
      ? payload.conversations
      : payload;

  if (!Array.isArray(candidate)) {
    throw new Error("Invalid conversations list response from server");
  }

  return candidate.map(extractConversationSummary);
}

function extractConversationDetail(payload: unknown): ConversationDetail {
  const candidate =
    isRecord(payload) && isRecord(payload.conversation)
      ? payload.conversation
      : payload;

  const summary = extractConversationSummary(candidate);
  const messagesRaw =
    isRecord(candidate) && Array.isArray(candidate.messages)
      ? candidate.messages
      : isRecord(payload) && Array.isArray(payload.messages)
        ? payload.messages
        : null;

  if (!messagesRaw) {
    throw new Error("Invalid conversation detail response from server");
  }

  return {
    ...summary,
    messages: messagesRaw.map(extractChatMessage),
  };
}

/**
 * Lists saved conversations owned by the authenticated user.
 */
export async function listConversations(): Promise<ConversationSummary[]> {
  const data = await apiFetch<unknown>("/conversations", { method: "GET" });
  return extractConversationList(data);
}

/**
 * Fetches a single conversation and its messages.
 */
export async function getConversation(id: string): Promise<ConversationDetail> {
  const data = await apiFetch<unknown>(
    `/conversations/${encodeURIComponent(id)}`,
    { method: "GET" },
  );
  return extractConversationDetail(data);
}

function parseSseEventBlock(
  block: string,
): { event: string; data: string } | null {
  const lines = block.split(/\r?\n/);
  let event = "message";
  const dataLines: string[] = [];

  for (const line of lines) {
    if (line.startsWith(":") || line.trim().length === 0) {
      continue;
    }
    if (line.startsWith("event:")) {
      event = line.slice("event:".length).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice("data:".length).trimStart());
    }
  }

  if (dataLines.length === 0) {
    return null;
  }

  return { event, data: dataLines.join("\n") };
}

/**
 * Streams a grounded answer from POST /chat via Server-Sent Events.
 */
export async function streamChat({
  question,
  conversationId,
  documentId,
  signal,
  onToken,
  onDone,
}: StreamChatOptions): Promise<void> {
  const url = `${getApiBaseUrl()}/chat`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    },
    credentials: "include",
    signal,
    body: JSON.stringify({
      question,
      ...(conversationId ? { conversationId } : {}),
      ...(documentId ? { documentId } : {}),
    }),
  });

  if (!response.ok) {
    const parsed = await parseErrorPayload(response);
    throw new ApiError(response.status, parsed.message, {
      code: parsed.code,
      existingDocumentId: parsed.existingDocumentId,
      identicalContent: parsed.identicalContent,
    });
  }

  if (!response.body) {
    throw new Error("Streaming response body is unavailable");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const handleBlock = (rawBlock: string): void => {
    const parsed = parseSseEventBlock(rawBlock);
    if (!parsed) {
      return;
    }

    let payload: unknown;
    try {
      payload = JSON.parse(parsed.data);
    } catch {
      if (parsed.event === "token") {
        onToken(parsed.data);
      }
      return;
    }

    const eventType =
      isRecord(payload) && typeof payload.type === "string"
        ? payload.type
        : parsed.event;

    if (eventType === "error") {
      const msg =
        isRecord(payload) && typeof payload.error === "string"
          ? payload.error
          : isRecord(payload) && typeof payload.message === "string"
            ? payload.message
            : "Chat request failed";
      throw new ApiError(500, msg);
    }

    if (eventType === "done") {
      if (
        isRecord(payload) &&
        typeof payload.conversationId === "string" &&
        typeof payload.messageId === "string"
      ) {
        onDone({
          conversationId: payload.conversationId,
          messageId: payload.messageId,
          ...(typeof payload.answer === "string"
            ? { answer: payload.answer }
            : {}),
          citations: extractCitations(payload.citations),
          ...(typeof payload.refused === "boolean"
            ? { refused: payload.refused }
            : {}),
          ...(typeof payload.durationMs === "number"
            ? { durationMs: payload.durationMs }
            : {}),
        });
      }
      return;
    }

    if (isRecord(payload)) {
      if (typeof payload.token === "string") {
        onToken(payload.token);
      } else if (typeof payload.delta === "string") {
        onToken(payload.delta);
      } else if (typeof payload.text === "string") {
        onToken(payload.text);
      }
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() ?? "";

      for (const block of blocks) {
        handleBlock(block);
      }
    }

    buffer += decoder.decode();
    if (buffer.trim().length > 0) {
      handleBlock(buffer);
    }
  } finally {
    reader.releaseLock();
  }
}
