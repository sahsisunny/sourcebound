"use client";

import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { ChatWorkspace } from "../components/ChatWorkspace";
import { DocumentLibrary } from "../components/DocumentLibrary";
import {
  ApiError,
  type AuthUser,
  deleteAccount,
  getMe,
  logout,
} from "../lib/api";

export default function HomePage() {
  const deleteAccountTitleId = useId();
  const deleteAccountDescId = useId();

  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [signingOut, setSigningOut] = useState(false);
  const [chatRefreshKey, setChatRefreshKey] = useState(0);
  const [confirmDeleteAccount, setConfirmDeleteAccount] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [deleteAccountError, setDeleteAccountError] = useState<string | null>(
    null,
  );

  useEffect(() => {
    let active = true;

    getMe()
      .then((currentUser) => {
        if (active) {
          setUser(currentUser);
        }
      })
      .catch(() => {
        if (active) {
          setUser(null);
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

  useEffect(() => {
    if (!confirmDeleteAccount) {
      return;
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !deletingAccount) {
        setConfirmDeleteAccount(false);
        setDeleteAccountError(null);
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [confirmDeleteAccount, deletingAccount]);

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await logout();
      setUser(null);
    } finally {
      setSigningOut(false);
    }
  }

  async function handleDeleteAccount() {
    setDeleteAccountError(null);
    setDeletingAccount(true);
    try {
      await deleteAccount();
      setConfirmDeleteAccount(false);
      setUser(null);
    } catch (err: unknown) {
      setDeleteAccountError(
        err instanceof ApiError
          ? err.message
          : "Unable to delete account. Please try again.",
      );
    } finally {
      setDeletingAccount(false);
    }
  }

  if (loading) {
    return (
      <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center px-6 py-16">
        <p className="text-sm text-stone-500">Loading…</p>
      </main>
    );
  }

  if (!user) {
    return (
      <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center px-6 py-16">
        <header className="space-y-3">
          <h1 className="text-3xl font-semibold tracking-tight text-stone-900">
            Sourcebound
          </h1>
          <p className="text-base text-stone-600">
            Private, grounded answers from your documents
          </p>
        </header>

        <nav
          aria-label="Primary"
          className="mt-8 flex flex-wrap items-center gap-3"
        >
          <Link
            href="/login"
            className="rounded-md bg-stone-900 px-4 py-2 text-sm font-medium text-stone-50 transition-colors hover:bg-stone-800"
          >
            Sign in
          </Link>
          <Link
            href="/signup"
            className="rounded-md border border-stone-300 bg-white px-4 py-2 text-sm font-medium text-stone-800 transition-colors hover:bg-stone-100"
          >
            Create account
          </Link>
        </nav>
      </main>
    );
  }

  return (
    <div className="mx-auto min-h-screen max-w-6xl px-6 py-8">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-stone-200 pb-4">
        <span className="text-lg font-semibold tracking-tight text-stone-900">
          Sourcebound
        </span>

        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm text-stone-600">{user.email}</span>
          <button
            type="button"
            onClick={handleSignOut}
            disabled={signingOut || deletingAccount}
            className="rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm font-medium text-stone-800 transition-colors hover:bg-stone-100 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {signingOut ? "Signing out..." : "Sign out"}
          </button>
          <button
            type="button"
            onClick={() => {
              setDeleteAccountError(null);
              setConfirmDeleteAccount(true);
            }}
            disabled={signingOut || deletingAccount}
            className="rounded-md border border-red-200 bg-white px-3 py-1.5 text-sm font-medium text-red-700 transition-colors hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-60"
          >
            Delete account
          </button>
        </div>
      </header>

      <main className="mt-8 grid grid-cols-1 gap-8 lg:grid-cols-12">
        <div className="lg:col-span-5">
          <DocumentLibrary
            onDocumentDeleted={() => setChatRefreshKey((prev) => prev + 1)}
          />
        </div>
        <div className="lg:col-span-7">
          <ChatWorkspace refreshKey={chatRefreshKey} />
        </div>
      </main>

      {confirmDeleteAccount ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/40 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby={deleteAccountTitleId}
            aria-describedby={deleteAccountDescId}
            className="w-full max-w-md rounded-lg border border-stone-200 bg-white p-6 shadow-lg"
          >
            <h2
              id={deleteAccountTitleId}
              className="text-base font-semibold text-stone-900"
            >
              Delete account
            </h2>
            <p
              id={deleteAccountDescId}
              className="mt-2 text-sm text-stone-600"
            >
              Delete your account ({user.email})? This is permanent and will
              remove your account, all uploaded documents, versions, and chat
              history.
            </p>
            {deleteAccountError ? (
              <div
                role="alert"
                className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
              >
                {deleteAccountError}
              </div>
            ) : null}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setConfirmDeleteAccount(false);
                  setDeleteAccountError(null);
                }}
                disabled={deletingAccount}
                className="rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm font-medium text-stone-800 transition-colors hover:bg-stone-100 disabled:cursor-not-allowed disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteAccount()}
                disabled={deletingAccount}
                className="rounded-md bg-red-600 px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {deletingAccount ? "Deleting…" : "Delete permanently"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
