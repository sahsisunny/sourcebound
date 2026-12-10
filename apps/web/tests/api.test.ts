import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  apiFetch,
  getMe,
  listDocuments,
  login,
  logout,
  retryDocument,
  signup,
  uploadDocument,
} from "../src/lib/api";

describe("api client", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("includes credentials and parses JSON responses", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await apiFetch<{ ok: boolean }>("/health");

    expect(result).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost:4000/health",
      expect.objectContaining({
        credentials: "include",
      }),
    );
  });

  it("throws ApiError with parsed JSON error message on failure", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: "Invalid email or password" }), {
        status: 401,
        statusText: "Unauthorized",
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(login("a@example.com", "wrongpass")).rejects.toEqual(
      expect.objectContaining({
        name: "ApiError",
        status: 401,
        message: "Invalid email or password",
      }),
    );
  });

  it("returns null from getMe on 401 and user on 200", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ user: { id: "u-1", email: "a@example.com" } }),
          { status: 200 },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    await expect(getMe()).resolves.toBeNull();
    await expect(getMe()).resolves.toEqual({
      id: "u-1",
      email: "a@example.com",
    });
  });

  it("supports signup and logout", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "u-2", email: "b@example.com" }), {
          status: 201,
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(signup("b@example.com", "password123")).resolves.toEqual({
      id: "u-2",
      email: "b@example.com",
    });
    await expect(logout()).resolves.toBeUndefined();
  });

  it("exposes ApiError instanceof check", () => {
    const err = new ApiError(400, "Bad request");
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(400);
    expect(err.message).toBe("Bad request");
  });

  it("lists documents from array or wrapped payload", async () => {
    const doc = {
      id: "doc-1",
      displayName: "report.pdf",
      versionNumber: 1,
      status: "ready",
      failureReason: null,
      pageCount: 12,
      createdAt: "2026-12-10T10:00:00.000Z",
    };

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify([doc]), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ documents: [doc] }), { status: 200 }),
      );
    vi.stubGlobal("fetch", fetchMock);

    await expect(listDocuments()).resolves.toEqual([doc]);
    await expect(listDocuments()).resolves.toEqual([doc]);
    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost:4000/documents",
      expect.objectContaining({
        method: "GET",
        credentials: "include",
      }),
    );
  });

  it("uploads a PDF using FormData without a manual Content-Type header", async () => {
    const doc = {
      id: "doc-2",
      displayName: "contract.pdf",
      versionNumber: 1,
      status: "processing",
      failureReason: null,
      pageCount: null,
      createdAt: "2026-12-10T10:05:00.000Z",
    };

    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ document: doc }), { status: 202 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const file = new File(["%PDF-1.4"], "contract.pdf", {
      type: "application/pdf",
    });

    await expect(uploadDocument(file)).resolves.toEqual(doc);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("include");
    expect(init.body).toBeInstanceOf(FormData);
    expect((init.headers as Headers).has("Content-Type")).toBe(false);
  });

  it("retries a failed document", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(retryDocument("doc-3")).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost:4000/documents/doc-3/retry",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
      }),
    );
  });
});
