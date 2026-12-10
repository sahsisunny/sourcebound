"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ChatWorkspace } from "../components/ChatWorkspace";
import { DocumentLibrary } from "../components/DocumentLibrary";
import { type AuthUser, getMe, logout } from "../lib/api";

export default function HomePage() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [signingOut, setSigningOut] = useState(false);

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

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await logout();
      setUser(null);
    } finally {
      setSigningOut(false);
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

        <div className="flex items-center gap-4">
          <span className="text-sm text-stone-600">{user.email}</span>
          <button
            type="button"
            onClick={handleSignOut}
            disabled={signingOut}
            className="rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm font-medium text-stone-800 transition-colors hover:bg-stone-100 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {signingOut ? "Signing out..." : "Sign out"}
          </button>
        </div>
      </header>

      <main className="mt-8 grid grid-cols-1 gap-8 lg:grid-cols-12">
        <div className="lg:col-span-5">
          <DocumentLibrary />
        </div>
        <div className="lg:col-span-7">
          <ChatWorkspace />
        </div>
      </main>
    </div>
  );
}
