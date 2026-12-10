"use client";

import {
  AlertCircle,
  BookOpen,
  ChevronDown,
  Clock,
  FileSearch,
  History,
  Layers,
  MessageSquarePlus,
  Send,
  Square,
} from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  ApiError,
  type ChatMessage,
  type Citation,
  type ConversationSummary,
  type DocumentItem,
  getConversation,
  listConversations,
  streamChat,
} from "../lib/api";
import { SafeMarkdown } from "./SafeMarkdown";

interface ChatWorkspaceProps {
  refreshKey?: number;
  documents?: DocumentItem[];
  selectedCitationId?: string | null;
  onSelectCitation?: (citation: Citation, index: number) => void;
}

const REFUSAL_TEXT = "I couldn't find this in your documents.";

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}

function formatShortPageRange(pageStart: number, pageEnd: number): string {
  return pageStart === pageEnd ? `p.${pageStart}` : `p.${pageStart}-${pageEnd}`;
}

function formatDuration(ms: number): string {
  if (ms < 1000) {
    return `${ms}ms`;
  }
  return `${(ms / 1000).toFixed(1)}s`;
}

export function ChatWorkspace({
  refreshKey,
  documents = [],
  selectedCitationId = null,
  onSelectCitation,
}: ChatWorkspaceProps) {
  const questionInputId = useId();
  const scopeSelectId = useId();
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const userScrolledUpRef = useRef(false);
  const streamStartRef = useRef<number>(0);

  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<
    string | null
  >(null);
  const [selectedDocId, setSelectedDocId] = useState<string>("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [question, setQuestion] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [loadingConversation, setLoadingConversation] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const readyDocuments = documents.filter((d) => d.status === "ready");

  const loadConversations = useCallback(async () => {
    try {
      const items = await listConversations();
      setConversations(items);
    } catch {
      // Non-fatal if conversation history cannot load initially.
    }
  }, []);

  useEffect(() => {
    void loadConversations();
  }, [loadConversations]);

  useEffect(() => {
    if (refreshKey === undefined || refreshKey === 0) {
      return;
    }

    let cancelled = false;
    void listConversations()
      .then((items) => {
        if (cancelled) {
          return;
        }
        setConversations(items);
        if (
          activeConversationId &&
          !items.some((conv) => conv.id === activeConversationId)
        ) {
          setActiveConversationId(null);
          setMessages([]);
          return;
        }
        if (activeConversationId) {
          void getConversation(activeConversationId)
            .then((detail) => {
              if (!cancelled) {
                setMessages(detail.messages);
              }
            })
            .catch(() => {
              if (!cancelled) {
                setActiveConversationId(null);
                setMessages([]);
              }
            });
        }
      })
      .catch(() => {
        // Non-fatal refresh failure.
      });

    return () => {
      cancelled = true;
    };
  }, [refreshKey, activeConversationId]);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el || userScrolledUpRef.current) {
      return;
    }
    el.scrollTop = el.scrollHeight;
  }, [messages]);

  function handleMessagesScroll() {
    const el = scrollContainerRef.current;
    if (!el) {
      return;
    }
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    userScrolledUpRef.current = distanceFromBottom > 64;
  }

  function resizeTextarea() {
    const el = textareaRef.current;
    if (!el) {
      return;
    }
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }

  async function handleSelectConversation(id: string) {
    if (!id) {
      handleNewChat();
      return;
    }
    setError(null);
    setLoadingConversation(true);
    userScrolledUpRef.current = false;
    try {
      const detail = await getConversation(id);
      setActiveConversationId(detail.id);
      setMessages(detail.messages);
    } catch (err: unknown) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError("Unable to load conversation.");
      }
    } finally {
      setLoadingConversation(false);
    }
  }

  function handleNewChat() {
    if (streaming) {
      abortControllerRef.current?.abort();
    }
    setActiveConversationId(null);
    setMessages([]);
    setError(null);
    userScrolledUpRef.current = false;
  }

  function handleStop() {
    abortControllerRef.current?.abort();
  }

  async function submitQuestion() {
    const trimmed = question.trim();
    if (!trimmed || streaming) {
      return;
    }

    setError(null);
    setQuestion("");
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }
    userScrolledUpRef.current = false;

    const now = new Date().toISOString();
    const userMessageId = `local-user-${Date.now()}`;
    const assistantMessageId = `local-assistant-${Date.now()}`;

    const userMessage: ChatMessage = {
      id: userMessageId,
      role: "user",
      content: trimmed,
      citations: [],
      createdAt: now,
    };

    const assistantPlaceholder: ChatMessage = {
      id: assistantMessageId,
      role: "assistant",
      content: "",
      citations: [],
      createdAt: now,
    };

    setMessages((prev) => [...prev, userMessage, assistantPlaceholder]);
    setStreaming(true);
    streamStartRef.current = performance.now();

    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      await streamChat({
        question: trimmed,
        conversationId: activeConversationId ?? undefined,
        documentId: selectedDocId || undefined,
        signal: controller.signal,
        onToken: (token) => {
          setMessages((prev) =>
            prev.map((msg) =>
              msg.id === assistantMessageId
                ? { ...msg, content: msg.content + token }
                : msg,
            ),
          );
        },
        onDone: (payload) => {
          const elapsedMs =
            payload.durationMs ??
            Math.max(1, Math.round(performance.now() - streamStartRef.current));
          setActiveConversationId(payload.conversationId);
          setMessages((prev) =>
            prev.map((msg) =>
              msg.id === assistantMessageId
                ? {
                    ...msg,
                    id: payload.messageId,
                    content: payload.answer ?? msg.content,
                    citations: payload.citations,
                    durationMs: elapsedMs,
                  }
                : msg,
            ),
          );
          void listConversations()
            .then((list) => {
              setConversations(list);
            })
            .catch(() => {
              // Non-fatal if conversation refresh fails.
            });
        },
      });
    } catch (err: unknown) {
      if (isAbortError(err) || controller.signal.aborted) {
        // Keep partial streamed response on user-initiated stop.
      } else {
        setMessages((prev) =>
          prev.filter((msg) => msg.id !== assistantMessageId),
        );
        if (err instanceof ApiError) {
          setError(err.message);
        } else {
          setError("Unable to get an answer. Please try again.");
        }
      }
    } finally {
      setStreaming(false);
      abortControllerRef.current = null;
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submitQuestion();
  }

  function handleTextareaKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void submitQuestion();
    }
  }

  return (
    <section
      aria-labelledby="chat-heading"
      className="flex h-full min-h-0 flex-col bg-[var(--bg-canvas)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5 sm:px-6">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-[var(--accent-soft)] text-[var(--accent)]">
              <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
            </span>
            <h2
              id="chat-heading"
              className="text-sm font-semibold tracking-tight text-[var(--text-primary)]"
            >
              Research chat
            </h2>
          </div>

          {readyDocuments.length > 0 ? (
            <div className="relative flex items-center">
              <label htmlFor={scopeSelectId} className="sr-only">
                Document scope
              </label>
              <Layers
                className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--text-muted)]"
                aria-hidden="true"
              />
              <select
                id={scopeSelectId}
                value={selectedDocId}
                onChange={(e) => setSelectedDocId(e.target.value)}
                disabled={streaming}
                className="min-h-[36px] max-w-[200px] appearance-none rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] py-1 pr-8 pl-8 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/20 disabled:opacity-60"
              >
                <option value="">All ready documents</option>
                {readyDocuments.map((doc) => (
                  <option key={doc.id} value={doc.id}>
                    {doc.displayName}
                  </option>
                ))}
              </select>
              <ChevronDown
                className="pointer-events-none absolute right-2.5 h-3.5 w-3.5 text-[var(--text-muted)]"
                aria-hidden="true"
              />
            </div>
          ) : null}
        </div>

        <div className="flex items-center gap-2">
          {conversations.length > 0 ? (
            <div className="relative flex items-center">
              <History
                className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--text-muted)]"
                aria-hidden="true"
              />
              <select
                aria-label="Select conversation"
                value={activeConversationId ?? ""}
                onChange={(event) =>
                  void handleSelectConversation(event.target.value)
                }
                className="min-h-[36px] max-w-[180px] appearance-none rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-1 pr-8 pl-8 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/20"
              >
                <option value="">Current chat</option>
                {conversations.map((conv) => (
                  <option key={conv.id} value={conv.id}>
                    {conv.title}
                  </option>
                ))}
              </select>
              <ChevronDown
                className="pointer-events-none absolute right-2.5 h-3.5 w-3.5 text-[var(--text-muted)]"
                aria-hidden="true"
              />
            </div>
          ) : null}
          <button
            type="button"
            onClick={handleNewChat}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] shadow-2xs transition-colors hover:bg-[var(--bg-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
          >
            <MessageSquarePlus
              className="h-3.5 w-3.5 text-[var(--accent)]"
              aria-hidden="true"
            />
            New chat
          </button>
        </div>
      </div>

      <div
        ref={scrollContainerRef}
        onScroll={handleMessagesScroll}
        aria-live="polite"
        className="flex-1 overflow-y-auto px-4 py-6 sm:px-6"
      >
        <div className="mx-auto max-w-3xl space-y-5">
          {loadingConversation ? (
            <div className="space-y-4" aria-label="Loading conversation">
              <div className="ml-auto h-10 w-2/3 animate-pulse rounded-xl bg-[var(--bg-subtle)]" />
              <div className="h-24 w-4/5 animate-pulse rounded-xl bg-[var(--bg-surface)]" />
            </div>
          ) : messages.length === 0 ? (
            <div className="mx-auto my-10 max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-7 text-center shadow-xs">
              <span className="mx-auto inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                <BookOpen className="h-5 w-5" aria-hidden="true" />
              </span>
              <h3 className="mt-3 text-sm font-semibold text-[var(--text-primary)]">
                Ask a question grounded in your library
              </h3>
              <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                Every claim is backed by a clickable citation showing the exact
                document, version, and page. If the answer isn&apos;t in your
                PDFs, Sourcebound says so plainly.
              </p>
            </div>
          ) : (
            messages.map((msg, idx) => {
              const isLastStreamingAssistant =
                streaming &&
                msg.role === "assistant" &&
                idx === messages.length - 1;
              const isRefusal =
                msg.role === "assistant" && msg.content.trim() === REFUSAL_TEXT;

              if (msg.role === "user") {
                return (
                  <div key={msg.id} className="flex justify-end">
                    <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-[var(--accent)] px-4 py-2.5 text-sm leading-relaxed text-[var(--accent-fg)] shadow-xs">
                      {msg.content}
                    </div>
                  </div>
                );
              }

              if (isRefusal) {
                const selectedScopeDoc = readyDocuments.find(
                  (d) => d.id === selectedDocId,
                );
                return (
                  <div key={msg.id} className="flex justify-start">
                    <div className="max-w-[90%] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-4 py-3.5">
                      <div className="flex items-start gap-2.5">
                        <FileSearch
                          className="mt-0.5 h-4 w-4 shrink-0 text-[var(--text-secondary)]"
                          aria-hidden="true"
                        />
                        <div>
                          <p className="text-sm font-medium text-[var(--text-primary)]">
                            {REFUSAL_TEXT}
                          </p>
                          <p className="mt-1 text-xs text-[var(--text-secondary)]">
                            {selectedScopeDoc
                              ? `Searched only in "${selectedScopeDoc.displayName}". Try searching all documents or rephrasing your question.`
                              : "Searched across all ready documents. Try rephrasing your question or uploading the relevant PDF."}
                          </p>
                          {selectedScopeDoc ? (
                            <button
                              type="button"
                              disabled={streaming}
                              onClick={() => setSelectedDocId("")}
                              className="mt-2.5 inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-canvas)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:opacity-50"
                            >
                              <Layers className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
                              Search all documents
                            </button>
                          ) : null}
                          {typeof msg.durationMs === "number" ? (
                            <p className="mt-2 inline-flex items-center gap-1 font-mono text-[11px] text-[var(--text-muted)]">
                              <Clock className="h-3 w-3" aria-hidden="true" />
                              <span>{formatDuration(msg.durationMs)}</span>
                            </p>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              }

              return (
                <div key={msg.id} className="flex justify-start">
                  <div className="max-w-[92%] space-y-3 rounded-2xl rounded-bl-sm border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-4 shadow-xs">
                    {msg.content ? (
                      <div className="text-sm leading-relaxed text-[var(--text-primary)]">
                        <SafeMarkdown content={msg.content} />
                        {isLastStreamingAssistant ? (
                          <span className="sb-caret" aria-hidden="true" />
                        ) : null}
                      </div>
                    ) : (
                      <p className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
                        <span className="sb-caret" aria-hidden="true" />
                        Searching your documents…
                      </p>
                    )}

                    {msg.citations.length > 0 ||
                    typeof msg.durationMs === "number" ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {msg.citations.length > 0 ? (
                            <span className="mr-1 text-[11px] font-medium text-[var(--text-muted)]">
                              Sources:
                            </span>
                          ) : null}
                          {msg.citations.map((cit, citIndex) => {
                            const isSelected =
                              selectedCitationId === cit.chunkId;
                            return (
                              <button
                                key={`${cit.chunkId}-${citIndex}`}
                                type="button"
                                title={`${cit.documentName} (v${cit.versionNumber}, ${formatShortPageRange(cit.pageStart, cit.pageEnd)}) — ${cit.snippet.slice(0, 160)}`}
                                aria-label={`Source ${citIndex + 1}: ${cit.documentName}, version ${cit.versionNumber}, ${formatShortPageRange(cit.pageStart, cit.pageEnd)}`}
                                onClick={() =>
                                  onSelectCitation?.(cit, citIndex + 1)
                                }
                                className={`inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] ${
                                  isSelected
                                    ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:border-[var(--border-strong)]"
                                }`}
                              >
                                <span className="font-mono font-semibold text-[var(--accent)]">
                                  [{citIndex + 1}]
                                </span>
                                <span className="max-w-[150px] truncate font-medium">
                                  {cit.documentName}
                                </span>
                                <span className="font-mono text-[var(--text-secondary)]">
                                  v{cit.versionNumber}
                                </span>
                                <span className="text-[var(--text-secondary)]">
                                  {formatShortPageRange(
                                    cit.pageStart,
                                    cit.pageEnd,
                                  )}
                                </span>
                                {cit.superseded ? (
                                  <span className="rounded bg-amber-500/15 px-1 py-0.5 text-[10px] font-medium text-[var(--status-warn)]">
                                    Superseded
                                  </span>
                                ) : null}
                              </button>
                            );
                          })}
                        </div>

                        {typeof msg.durationMs === "number" ? (
                          <span
                            title="Response time"
                            className="inline-flex items-center gap-1 font-mono text-[11px] text-[var(--text-muted)]"
                          >
                            <Clock className="h-3 w-3" aria-hidden="true" />
                            <span>{formatDuration(msg.durationMs)}</span>
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {error ? (
        <div className="mx-auto w-full max-w-3xl px-4 pb-2 sm:px-6">
          <div
            role="alert"
            className="flex items-center gap-2 rounded-lg border border-red-300/60 bg-red-500/10 px-3 py-2 text-xs text-[var(--status-danger)]"
          >
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        </div>
      ) : null}

      <form
        onSubmit={handleSubmit}
        className="border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 sm:px-6"
      >
        <div className="mx-auto flex max-w-3xl items-end gap-2.5">
          <label htmlFor={questionInputId} className="sr-only">
            Ask a question about your documents
          </label>
          <textarea
            id={questionInputId}
            ref={textareaRef}
            rows={1}
            value={question}
            onChange={(event) => {
              setQuestion(event.target.value);
              resizeTextarea();
            }}
            onKeyDown={handleTextareaKeyDown}
            placeholder="Ask a question about your documents…"
            aria-label="Ask a question about your documents"
            disabled={streaming}
            className="max-h-40 min-h-[44px] flex-1 resize-none rounded-xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/25 disabled:opacity-60"
          />

          {streaming ? (
            <button
              type="button"
              onClick={handleStop}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] px-4 py-2 text-sm font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
            >
              <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
              Stop
            </button>
          ) : (
            <button
              type="submit"
              disabled={!question.trim()}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--accent-fg)] transition-colors duration-150 hover:bg-[var(--accent-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Send className="h-4 w-4" aria-hidden="true" />
              Send
            </button>
          )}
        </div>
        <div className="mx-auto mt-1.5 flex max-w-3xl flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
          <span>Enter to send · Shift+Enter for new line</span>
          <span
            data-testid="composer-scope-pill"
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]"
          >
            <Layers className="h-3 w-3 text-[var(--accent)]" aria-hidden="true" />
            <span className="max-w-[200px] truncate">
              Scope:{" "}
              {readyDocuments.find((d) => d.id === selectedDocId)
                ?.displayName ?? "All ready documents"}
            </span>
            {selectedDocId ? (
              <button
                type="button"
                onClick={() => setSelectedDocId("")}
                aria-label="Clear document scope"
                className="ml-0.5 rounded px-1 text-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
              >
                ×
              </button>
            ) : null}
          </span>
        </div>
      </form>
    </section>
  );
}
