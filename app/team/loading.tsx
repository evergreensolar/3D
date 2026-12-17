// Shown the moment a team link is clicked, while the server builds the page (the menu stays in place). The loading bar
// at the top comes from components/ui/ActivityIndicator.tsx.
export default function Loading() {
  return (
    <main className="mx-auto max-w-7xl px-4 pt-6 pb-16 sm:px-6 sm:pt-8" aria-busy="true" aria-label="Loading" data-team-loading>
      <div className="animate-pulse">
        <div className="h-3 w-40 rounded bg-slate-200" />
        <div className="mt-3 h-8 w-72 max-w-full rounded-lg bg-slate-200" />
        <div className="mt-2 h-3 w-96 max-w-full rounded bg-slate-100" />
        <div className="mt-6 grid gap-4 sm:grid-cols-3">
          {[0, 1, 2].map((i) => <div key={i} className="h-24 rounded-2xl bg-slate-100" />)}
        </div>
        <div className="mt-5 space-y-3">
          {[0, 1, 2, 3, 4].map((i) => <div key={i} className="h-12 rounded-xl bg-slate-100" />)}
        </div>
      </div>
    </main>
  );
}
