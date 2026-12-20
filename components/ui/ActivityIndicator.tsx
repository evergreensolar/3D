"use client";
// One loading signal for the whole app: a thin animated bar at the top while something the person asked for is on its
// way from the server (a page, the back button, a save, a button that calls the server), and after a moment a small
// "Loading from the server…" badge with a turning sun. Requests the page makes on its own (autosave, status polling,
// logs, prefetching, the 3D download with its own progress) do not count: only requests that start shortly after a
// click, Enter, a form submit or the back button do — and requests that follow on from those (save, then open the page).
// The button that was pressed shows its own request too (spinner, then a tick or a shake): ButtonFeedback.ts.
// A clicked link shows it is on its way at once, and the bar then starts at once too: NavFeedback.ts.
import { Suspense, useEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { feedbackFor, installButtonFeedback, renewPress } from "./ButtonFeedback";
import { barDelayMs, NAV_RESET_MS, installNavFeedback, navigating, navRecently, noteRscRequest, pageArrived, rscKind, subscribeNav } from "./NavFeedback";

/**
 * Requests that never show the loader: they run by themselves (autosave, polling, background queues) or have their own
 * progress display. Found by going through every automatic request in the app; `methods` limits a rule to those.
 */
export const QUIET_REQUESTS: { re: RegExp; methods?: string[] }[] = [
  { re: /^\/_next\// },
  { re: /^\/draco\// },
  { re: /^\/api\/health$/ },
  { re: /^\/api\/files\// }, // 3D model / file downloads: the viewer shows MB and time itself
  { re: /^\/api\/team\/objects\/[^/]+\/model$/ }, // studio object models (download)
  { re: /^\/api\/cq\/(structure-model|scene-model)$/ }, // quote 3D models (download)
  { re: /^\/api\/team\/viewer-log$/ },
  { re: /^\/api\/team\/speedtest/ }, // the network test shows each step itself
  { re: /^\/api\/team\/uploads\// }, // model upload parts: the upload shows its own progress
  { re: /^\/api\/team\/projects\/[^/]+\/draft$/, methods: ["PUT"] }, // Design Studio autosave
  { re: /^\/api\/team\/versions\/[^/]+$/, methods: ["GET"] }, // processing status poll
  { re: /^\/api\/team\/versions\/[^/]+\/process(\/(complete|fail))?$/ }, // in-browser processing: claim, heartbeat, result
  { re: /^\/api\/team\/library\/[^/]+$/, methods: ["PATCH"] }, // steel list worked out in the background
  { re: /^\/api\/survey-app\/drafts$/ }, // survey app draft autosave
  { re: /^\/api\/survey-app\/submissions\/[^/]+$/, methods: ["GET"] }, // survey send loop: status poll
  { re: /^\/api\/survey-app\/submissions\/[^/]+\/files\// }, // survey photo / video upload queue
  { re: /^\/api\/q\/[^/]+\/(price|preview)$/ }, // quote re-price while choosing (own "checking" display)
  { re: /^\/api\/cq\/quotes\/[^/]+\/price$/ },
];

const INTENT_MS = 1500; // a request this soon after a click / key / back counts as asked for
const FOLLOW_MS = 600; // …and so does one that starts this soon after a counted one ends (save → open page)
const BADGE_AFTER_MS = 900; // (the bar: barDelayMs in NavFeedback.ts — at once for a page, 120 ms for the rest)

type Listener = (busy: number) => void;
const g = globalThis as unknown as {
  __evgActivity?: { busy: number; lastIntent: number; lastEnd: number; listeners: Set<Listener>; extra: RegExp[] };
};

function state() {
  g.__evgActivity ??= { busy: 0, lastIntent: 0, lastEnd: 0, listeners: new Set(), extra: [] };
  return g.__evgActivity;
}
function emit() { const s = state(); s.listeners.forEach((l) => l(s.busy)); }
function begin() { state().busy++; emit(); }
function end() { const s = state(); s.busy = Math.max(0, s.busy - 1); s.lastEnd = performance.now(); emit(); }

/** Marks a moment the person asked for something (used by the click / key / back listeners). */
function intent() { state().lastIntent = performance.now(); }

/** Keeps the loader away from more request paths (a page with its own background calls can add them). */
export function quietRequests(...patterns: RegExp[]) { state().extra.push(...patterns); }

/** Shows the loader around any promise the page wants to mark as waiting on the server (e.g. a long calculation). */
export async function withLoader<T>(p: Promise<T>): Promise<T> {
  begin();
  try { return await p; } finally { end(); }
}

function headerOf(h: HeadersInit | undefined, name: string): string | null {
  if (!h) return null;
  if (h instanceof Headers) return h.get(name);
  if (Array.isArray(h)) return h.find(([k]) => k.toLowerCase() === name)?.[1] ?? null;
  const k = Object.keys(h).find((x) => x.toLowerCase() === name);
  return k ? (h as Record<string, string>)[k] : null;
}

/** Whether a request is one the person is waiting for. */
function counts(input: RequestInfo | URL, init?: RequestInit): boolean {
  try {
    const req = input instanceof Request ? input : null;
    const url = new URL(req ? req.url : String(input), location.href);
    // blob: URLs report this site as their origin but are read from memory
    if (url.origin !== location.origin || (url.protocol !== "http:" && url.protocol !== "https:")) return false;
    const headers = init?.headers ?? req?.headers;
    if (headerOf(headers, "next-router-prefetch") || headerOf(headers, "next-router-segment-prefetch")) return false; // Next.js prefetch
    if (headerOf(headers, "rsc") && init?.priority === "low") return false; // Next.js full prefetch
    if (init?.keepalive || req?.keepalive) return false; // logs sent on the way out
    const s = state();
    const method = (init?.method ?? req?.method ?? "GET").toUpperCase();
    if (QUIET_REQUESTS.some((q) => q.re.test(url.pathname) && (!q.methods || q.methods.includes(method)))) return false;
    if (s.extra.some((re) => re.test(url.pathname))) return false;
    const now = performance.now();
    return now - s.lastIntent < INTENT_MS || s.busy > 0 || now - s.lastEnd < FOLLOW_MS;
  } catch {
    return false;
  }
}

function install() {
  const w = window as unknown as { __evgFetchWrapped?: boolean };
  if (w.__evgFetchWrapped) return;
  w.__evgFetchWrapped = true;
  const original = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const header = (n: string) => headerOf(init?.headers ?? (input instanceof Request ? input.headers : undefined), n);
    const counted = counts(input, init);
    // Next.js page requests: which page is loading, and whether it is a navigation (bar at once, pending link)
    let rscDone: ((failed: boolean) => void) | null = null;
    let kind: ReturnType<typeof rscKind> = "none";
    try {
      const target = new URL(input instanceof Request ? input.url : String(input), location.href);
      kind = target.origin !== location.origin ? "none" : rscKind({
        rsc: !!header("rsc"), action: !!header("next-action"), prefetchHeader: !!(header("next-router-prefetch") || header("next-router-segment-prefetch")),
        priority: init?.priority ?? null, target: target.href, here: location.href,
      });
      rscDone = noteRscRequest(kind, target.href, counted);
    } catch { /* never in the way of a request */ }
    if (!counted) {
      if (!rscDone) return original(input, init);
      const q = original(input, init);
      q.then((r) => rscDone?.(!r.ok), (e) => rscDone?.(!isAbort(e)));
      return q;
    }
    begin();
    // the button the person pressed shows this request (spinner, then ✓ or a shake) — see ButtonFeedback.ts
    const fb = feedbackFor(input, init, header, INTENT_MS, kind);
    let p: Promise<Response>;
    try { p = original(input, init); } catch (e) { end(); fb?.(undefined, e); rscDone?.(true); throw e; }
    p.then((r) => { end(); fb?.(r); rscDone?.(!r.ok); }, (e) => { end(); fb?.(undefined, e); rscDone?.(!isAbort(e)); });
    return p;
  };
  installButtonFeedback();
  installNavFeedback();
  // "Delete this?" → OK: answering a confirm() / prompt() is asking for what follows, however long the answer took
  // (the native dialog swallows the click on OK, so without this a slow "yes" showed no loader and no button state);
  // only for a dialog opened by a press: one that pops up by itself long after the last click changes nothing
  const answered = <A extends unknown[], R>(f: (...a: A) => R, yes: (r: R) => boolean) => (...a: A): R => {
    const opened = performance.now();
    const asked = opened - state().lastIntent < INTENT_MS;
    const r = f(...a);
    if (asked && yes(r)) { intent(); renewPress(opened, INTENT_MS); }
    return r;
  };
  window.confirm = answered(window.confirm.bind(window), (r) => r === true);
  window.prompt = answered(window.prompt.bind(window), (r) => r != null);
  // Enter / Space on a button or link; typing in a text box is not asking the server (Enter there submits the form)
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const t = e.target as HTMLElement | null;
    if (t && (t.isContentEditable || t.tagName === "TEXTAREA" || (t.tagName === "INPUT" && !/^(button|submit|checkbox|radio)$/.test((t as HTMLInputElement).type)))) return;
    intent();
  };
  addEventListener("pointerdown", intent, true);
  addEventListener("click", intent, true);
  addEventListener("submit", intent, true);
  addEventListener("keydown", onKey, true);
  addEventListener("popstate", intent);
}

function isAbort(e: unknown) { return !!e && typeof e === "object" && (e as { name?: unknown }).name === "AbortError"; }

/** Tells NavFeedback when the page shown changed (pathname or search): the navigation has arrived. */
function PageWatcher() {
  const pathname = usePathname();
  const search = useSearchParams()?.toString() ?? "";
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    pageArrived();
  }, [pathname, search]);
  return null;
}

export function ActivityIndicator() {
  const [busy, setBusy] = useState(0);
  // a navigation is on its way (a link was followed, or a button opened a page): until the new page is here, it
  // fails, or 20 s pass (NavFeedback.ts)
  const [nav, setNav] = useState(false);
  // a page request failed: Next.js now loads that page in full (a browser navigation), so the bar keeps running
  // until this page is left (or NAV_RESET_MS)
  const [fallback, setFallback] = useState(false);
  const [phase, setPhase] = useState<"idle" | "bar" | "badge" | "slow" | "done">("idle");
  const since = useRef(0);

  useEffect(() => {
    install();
    const s = state();
    const l: Listener = (n) => setBusy(n);
    s.listeners.add(l);
    setBusy(s.busy);
    setNav(navigating());
    const off = subscribeNav((on, end) => { setNav(on); setFallback(!on && end === "failed"); });
    return () => { s.listeners.delete(l); off(); };
  }, []);

  // a navigation clicked while a request was already waiting: show the bar now
  useEffect(() => { if (nav) setPhase((p) => (p === "idle" || p === "done" ? "bar" : p)); }, [nav]);

  useEffect(() => {
    if (!fallback) return;
    const t = setTimeout(() => setFallback(false), NAV_RESET_MS);
    return () => clearTimeout(t);
  }, [fallback]);

  const active = busy > 0 || nav || fallback;
  useEffect(() => {
    if (active) {
      since.current = performance.now();
      const timers = [
        setTimeout(() => setPhase("bar"), barDelayMs(navRecently())),
        setTimeout(() => setPhase("badge"), BADGE_AFTER_MS),
        setTimeout(() => setPhase("slow"), 8000),
      ];
      return () => timers.forEach(clearTimeout);
    }
    // finished: run the bar to the end, then fade (only if it was showing)
    setPhase((p) => (p === "idle" ? "idle" : "done"));
    const t = setTimeout(() => setPhase("idle"), 380);
    return () => clearTimeout(t);
  }, [active]);

  useEffect(() => {
    const el = document.documentElement;
    el.classList.toggle("evg-busy", phase === "bar" || phase === "badge" || phase === "slow");
    if (phase === "idle") el.removeAttribute("aria-busy"); else el.setAttribute("aria-busy", "true");
  }, [phase]);

  const showBadge = phase === "badge" || phase === "slow";
  return (
    <>
      <Suspense fallback={null}><PageWatcher /></Suspense>
      {phase !== "idle" && (
        <div className={`evg-activity-bar ${phase === "done" ? "is-done" : ""}`} role="progressbar" aria-label="Loading" data-activity-bar>
          <div className="evg-activity-glow" />
        </div>
      )}
      {showBadge && (
        <div className="evg-activity-badge" role="status" aria-live="polite" data-activity-badge>
          <svg viewBox="0 0 24 24" className="evg-activity-sun" aria-hidden="true">
            <circle cx="12" cy="12" r="4.2" fill="currentColor" />
            {Array.from({ length: 8 }, (_, i) => (
              <rect key={i} x="11.2" y="1.6" width="1.6" height="4" rx="0.8" fill="currentColor" transform={`rotate(${i * 45} 12 12)`} opacity={0.35 + (i % 4) * 0.2} />
            ))}
          </svg>
          <span>{phase === "slow" ? "Still loading — the server is slow to answer…" : "Loading from the server…"}</span>
        </div>
      )}
    </>
  );
}
