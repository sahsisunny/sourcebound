import Link from "next/link";

export default function HomePage() {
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
          href="/signin"
          className="rounded-md bg-stone-900 px-4 py-2 text-sm font-medium text-stone-50 transition-colors hover:bg-stone-800"
        >
          Sign in
        </Link>
        <Link
          href="/library"
          className="rounded-md border border-stone-300 bg-white px-4 py-2 text-sm font-medium text-stone-800 transition-colors hover:bg-stone-100"
        >
          Library
        </Link>
      </nav>
    </main>
  );
}
