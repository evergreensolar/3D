"use client";
// Team pages: show what went wrong (and a retry) instead of a blank "Application error" screen.
import { useEffect } from "react";

export default function TeamError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { console.error(error); }, [error]);
  const stale = /ChunkLoadError|Loading chunk|failed to fetch dynamically imported module/i.test(`${error.name} ${error.message}`);
  return (
    <main className="mx-auto max-w-xl px-6 py-16">
      <div className="card space-y-3 p-6">
        <h1 className="text-lg font-bold text-ink">This page hit a problem</h1>
        <p className="text-sm text-muted">
          {stale
            ? "The site was just updated and this tab still has the old version. Reload the page (Ctrl + Shift + R)."
            : "Try again. If it keeps happening, send a screenshot of this box to the developer."}
        </p>
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-xs text-alert-600 ring-1 ring-slate-200">{error.message || error.name}{error.digest ? `\nref: ${error.digest}` : ""}</pre>
        <div className="flex gap-2">
          <button type="button" onClick={() => reset()} className="btn btn-primary">Try again</button>
          <button type="button" onClick={() => window.location.reload()} className="btn bg-white ring-1 ring-slate-200">Reload page</button>
        </div>
      </div>
    </main>
  );
}
