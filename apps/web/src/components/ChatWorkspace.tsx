"use client";

import {
  type FormEvent,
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
  getConversation,
  listConversations,
  streamChat,
} from "../lib/api";
import { SafeMarkdown } from "./SafeMarkdown";

const REFUSAL_MESSAGE = "I couldn't find this in your documents.";

function formatPageRange(pageStart: number, pageEnd: number): string {
  return pageStart === pageEnd ? `${pageStart}` : `${pageStart}-${pageEnd}`;
}

function isRefusalMessage(message: ChatMessage, isStreaming: boolean): boolean {
  if (message.role !== "assistant" || isStreaming) {
    return false;
  }
  return message.content.trim() === REFUSAL_MESSAGE;
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === "AbortError") ||
    (err instanceof Error && err.name === "AbortError")
  );
}

export interface ChatWorkspaceProps {
  refreshKey?: number;
}

/**
 * Interactive chat workspace with streaming answers, stop control,
 * clickable citation chips, and a citation inspection panel.
 */
export function ChatWorkspace({ refreshKey = 0 }: ChatWorkspaceProps) {
  const questionInputId = useId();
  const conversationSelectId = useId();
  const abortControllerRef = useRef<AbortController | null>(null);
  const activeConversationIdRef = useRef<string | null>(null);

  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<
    string | null
  >(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [question, setQuestion] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [loadingConversation, setLoadingConversation] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedCitation, setSelectedCitation] = useState<{
    citation: Citation;
    index: number;
  } | null>(null);

  activeConversationIdRef.current = activeConversationId;

  useEffect(() => {
    if (!selectedCitation) {
      return;
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setSelectedCitation(null);
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [selectedCitation]);

  useEffect(() => {
    let active = true;

    listConversations()
      .then(async (list) => {
        if (!active) {
          return;
        }
        setConversations(list);

        if (refreshKey === 0) {
          return;
        }

        setSelectedCitation(null);
        const currentId = activeConversationIdRef.current;
        if (!currentId) {
          return;
        }

        if (!list.some((conv) => conv.id === currentId)) {
          setActiveConversationId(null);
          setMessages([]);
          return;
        }

        try {
          const detail = await getConversation(currentId);
          if (active) {
            setMessages(detail.messages);
          }
        } catch {
          if (active) {
            setActiveConversationId(null);
            setMessages([]);
          }
        }
      })
      .catch(() => {
        // Ignore initial conversation list errors if none exist yet.
      });

    return () => {
      active = false;
      abortControllerRef.current?.abort();
    };
  }, [refreshKey]);

  async function handleSelectConversation(id: string) {
    if (!id) {
      setActiveConversationId(null);
      setMessages([]);
      setSelectedCitation(null);
      setError(null);
      return;
    }

    setError(null);
    setSelectedCitation(null);
    setLoadingConversation(true);

    try {
      const detail = await getConversation(id);
      setActiveConversationId(detail.id);
      setMessages(detail.messages);
    } catch (err: unknown) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Unable to load conversation.",
      );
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
    setSelectedCitation(null);
    setError(null);
  }

  function handleStop() {
    abortControllerRef.current?.abort();
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = question.trim();
    if (!trimmed || streaming) {
      return;
    }

    setError(null);
    setSelectedCitation(null);
    setQuestion("");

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

    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      await streamChat({
        question: trimmed,
        conversationId: activeConversationId ?? undefined,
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
          setActiveConversationId(payload.conversationId);
          setMessages((prev) =>
            prev.map((msg) =>
              msg.id === assistantMessageId
                ? {
                    ...msg,
                    id: payload.messageId,
                    content: payload.answer ?? msg.content,
                    citations: payload.citations,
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
      } else if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError("Unable to get an answer. Please try again.");
      }
    } finally {
      setStreaming(false);
      abortControllerRef.current = null;
    }
  }

  return (
    <section
      aria-labelledby="chat-workspace-heading"
      className="flex flex-col space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2
          id="chat-workspace-heading"
          className="text-xl font-semibold tracking-tight text-stone-900"
        >
          Ask your documents
        </h2>

        <div className="flex items-center gap-2">
          {conversations.length > 0 ? (
            <>
              <label htmlFor={conversationSelectId} className="sr-only">
                Saved conversations
              </label>
              <select
                id={conversationSelectId}
                value={activeConversationId ?? ""}
                onChange={(e) => void handleSelectConversation(e.target.value)}
                disabled={streaming || loadingConversation}
                className="max-w-[12rem] rounded-md border border-stone-300 bg-white px-2.5 py-1 text-xs text-stone-700 focus:border-stone-900 focus:outline-none"
              >
                <option value="">New conversation</option>
                {conversations.map((conv) => (
                  <option key={conv.id} value={conv.id}>
                    {conv.title}
                  </option>
                ))}
              </select>
            </>
          ) : null}

          <button
            type="button"
            onClick={handleNewChat}
            className="rounded-md border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium text-stone-700 transition-colors hover:bg-stone-100"
          >
            New chat
          </button>
        </div>
      </div>

      <div className="flex min-h-[24rem] flex-col justify-between rounded-lg border border-stone-200 bg-white">
        <div
          aria-live="polite"
          className="flex-1 space-y-4 overflow-y-auto p-4"
        >
          {loadingConversation ? (
            <p className="text-sm text-stone-500">Loading conversation…</p>
          ) : messages.length === 0 ? (
            <div className="flex h-full min-h-[14rem] items-center justify-center text-center">
              <p className="max-w-sm text-sm text-stone-500">
                Ask a plain-language question about your uploaded PDFs. Every
                answer is grounded in your documents and includes clickable
                citations.
              </p>
            </div>
          ) : (
            messages.map((msg, msgIndex) => {
              const isLast = msgIndex === messages.length - 1;
              const isStreamingThis = streaming && isLast && msg.role === "assistant";

              if (msg.role === "user") {
                return (
                  <div key={msg.id} className="flex justify-end">
                    <div className="max-w-[85%] rounded-lg bg-stone-900 px-3.5 py-2.5 text-sm text-stone-50">
                      {msg.content}
                    </div>
                  </div>
                );
              }

              const refusal = isRefusalMessage(msg, isStreamingThis);

              return (
                <div key={msg.id} className="flex justify-start">
                  <div
                    className={
                      refusal
                        ? "max-w-[92%] rounded-lg border border-stone-200 bg-stone-50 px-4 py-3 text-sm text-stone-500 italic"
                        : "max-w-[92%] rounded-lg border border-stone-200 bg-white px-4 py-3 text-sm text-stone-800"
                    }
                  >
                    {msg.content.length > 0 ? (
                      refusal ? (
                        <div className="space-y-1">
                          <p>{msg.content}</p>
                          <p className="text-xs not-italic text-stone-400">
                            Try rephrasing your question or uploading the relevant PDF.
                          </p>
                        </div>
                      ) : (
                        <SafeMarkdown content={msg.content} />
                      )
                    ) : isStreamingThis ? (
                      <p className="text-xs text-stone-400">Searching documents…</p>
                    ) : null}

                    {msg.citations.length > 0 ? (
                      <div className="mt-3 flex flex-wrap gap-1.5 border-t border-stone-100 pt-2.5">
                        {msg.citations.map((citation, idx) => {
                          const isSelected =
                            selectedCitation?.citation.chunkId ===
                              citation.chunkId &&
                            selectedCitation.index === idx;
                          return (
                            <button
                              key={`${msg.id}-${citation.chunkId}-${idx}`}
                              type="button"
                              onClick={() =>
                                setSelectedCitation(
                                  isSelected
                                    ? null
                                    : { citation, index: idx },
                                )
                              }
                              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium transition-colors ${
                                isSelected
                                  ? "border-stone-900 bg-stone-900 text-stone-50"
                                  : "border-stone-200 bg-stone-50 text-stone-700 hover:border-stone-400 hover:bg-stone-100"
                              }`}
                            >
                              <span>[{idx + 1}]</span>
                              <span className="max-w-[10rem] truncate">
                                {citation.documentName}
                              </span>
                              <span className="text-[11px] opacity-80">
                                v{citation.versionNumber} p.
                                {formatPageRange(
                                  citation.pageStart,
                                  citation.pageEnd,
                                )}
                              </span>
                              {citation.superseded ? (
                                <span
                                  className={`rounded px-1 py-0.5 text-[10px] font-medium ${
                                    isSelected
                                      ? "bg-amber-400/20 text-amber-200"
                                      : "bg-amber-100 text-amber-800"
                                  }`}
                                >
                                  Superseded
                                </span>
                              ) : null}
                            </button>
                          );
                        })}
                      </div>
                    ) : null}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {error ? (
          <div
            role="alert"
            className="mx-4 mb-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
          >
            {error}
          </div>
        ) : null}

        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="border-t border-stone-200 p-3"
        >
          <label htmlFor={questionInputId} className="sr-only">
            Ask a question about your documents
          </label>
          <div className="flex items-center gap-2">
            <input
              id={questionInputId}
              type="text"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask a question about your documents…"
              aria-label="Ask a question about your documents"
              disabled={streaming}
              className="min-w-0 flex-1 rounded-md border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 placeholder:text-stone-400 focus:border-stone-900 focus:outline-none disabled:bg-stone-50"
            />
            {streaming ? (
              <button
                type="button"
                onClick={handleStop}
                className="rounded-md border border-stone-300 bg-white px-4 py-2 text-sm font-medium text-stone-800 transition-colors hover:bg-stone-100"
              >
                Stop
              </button>
            ) : (
              <button
                type="submit"
                disabled={question.trim().length === 0}
                className="rounded-md bg-stone-900 px-4 py-2 text-sm font-medium text-stone-50 transition-colors hover:bg-stone-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Send
              </button>
            )}
          </div>
        </form>
      </div>

      {selectedCitation ? (
        <aside
          aria-label="Citation details"
          className="rounded-lg border border-stone-200 bg-stone-50 p-4"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center rounded bg-stone-900 px-1.5 py-0.5 text-xs font-medium text-stone-50">
                  [{selectedCitation.index + 1}]
                </span>
                <span className="text-sm font-semibold text-stone-900">
                  {selectedCitation.citation.documentName}
                </span>
                <span className="text-xs text-stone-600">
                  v{selectedCitation.citation.versionNumber}
                </span>
                <span className="text-xs text-stone-600">
                  {selectedCitation.citation.pageStart ===
                  selectedCitation.citation.pageEnd
                    ? `Page ${selectedCitation.citation.pageStart}`
                    : `Pages ${selectedCitation.citation.pageStart}–${selectedCitation.citation.pageEnd}`}
                </span>
                {selectedCitation.citation.superseded ? (
                  <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-800">
                    Superseded
                  </span>
                ) : null}
              </div>
            </div>

            <button
              type="button"
              onClick={() => setSelectedCitation(null)}
              aria-label="Close citation panel"
              className="rounded px-2 py-0.5 text-xs font-medium text-stone-500 hover:bg-stone-200 hover:text-stone-800"
            >
              Close
            </button>
          </div>

          <blockquote className="mt-3 whitespace-pre-wrap rounded-md border border-stone-200 bg-white p-3 text-xs leading-relaxed text-stone-700">
            {selectedCitation.citation.snippet}
          </blockquote>
        </aside>
      ) : null}
    </section>
  );
}
