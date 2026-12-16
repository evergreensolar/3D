"use client";
// The "page not found" screen: says which address was asked for (long codes hidden, so a screenshot is safe to
// share) and offers the likely ways on, in Bengali and English.
import { usePathname } from "next/navigation";

/** The address with every long code (link token, id) cut to its first 4 characters. */
export function safePath(p: string): string {
  return p.split("/").map((s) => (s.length > 12 ? `${s.slice(0, 4)}…` : s)).join("/").slice(0, 80) || "/";
}

export function NotFoundBody() {
  const path = usePathname() ?? "/";
  const kind = /^\/(q|p|d|quote)\//.test(path) ? "link" : /^\/(field|survey-app)/.test(path) ? "survey" : /^\/team/.test(path) ? "team" : "other";
  return (
    <main className="flex min-h-[100dvh] items-center justify-center bg-slate-50 p-6">
      <div className="w-full max-w-md rounded-2xl bg-white p-6 text-center shadow ring-1 ring-black/5">
        <div className="text-4xl font-bold text-brand-700">404</div>
        <h1 className="mt-2 text-lg font-semibold text-slate-800">এই পাতাটা পাওয়া গেল না</h1>
        <p className="text-sm text-slate-500">This page could not be found.</p>
        <p className="mt-3 break-all rounded-lg bg-slate-100 px-3 py-1.5 font-mono text-xs text-slate-600" data-nf-path>{safePath(path)}</p>
        {kind === "link" && (
          <p className="mt-3 text-sm text-slate-600">লিঙ্কটা পুরোনো বা ভুল হতে পারে। যিনি পাঠিয়েছেন তাঁর কাছ থেকে নতুন লিঙ্ক চেয়ে নিন।<br /><span className="text-slate-400">The link may be old or mistyped: ask for a fresh one.</span></p>
        )}
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          {(kind === "survey" || kind === "other") && <a href="/survey-app" className="rounded-xl bg-brand-600 px-4 py-2 text-sm font-semibold text-white">📋 Survey app</a>}
          {(kind === "team" || kind === "other") && <a href="/team" className="rounded-xl bg-slate-800 px-4 py-2 text-sm font-semibold text-white">Team sign-in</a>}
          {kind === "survey" && <a href="/field/login" className="rounded-xl bg-slate-100 px-4 py-2 text-sm font-semibold text-slate-700">Field sign-in</a>}
        </div>
      </div>
    </main>
  );
}
