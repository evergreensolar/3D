"use client";
// Toasts for the whole app: toast.success / toast.error / toast.info, and toast.undo for "delete later with Undo"
// (the row goes at once, a dark note says "Slot removed · Undo" with a thin countdown line, and the real request is
// only sent when the time runs out or the page is left). No React context: any client component can call `toast`,
// and one <ToastHost /> in the root layout draws them. The list logic is in toast-store.ts (unit-tested).
import { useEffect, useSyncExternalStore } from "react";
import { createToastStore, EMPTY_TOASTS, type ToastItem, type ToastStore, type UndoOptions } from "./toast-store";

const g = globalThis as unknown as { __evgToasts?: ToastStore; __evgToastsLeave?: boolean };

function store(): ToastStore {
  g.__evgToasts ??= createToastStore();
  // leaving the page (closing the tab, reloading, a full page load, the phone switching apps): send what is pending
  if (typeof window !== "undefined" && !g.__evgToastsLeave) {
    g.__evgToastsLeave = true;
    const flush = () => g.__evgToasts?.dispatch({ type: "flush" });
    addEventListener("pagehide", flush);
    addEventListener("beforeunload", flush);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flush(); });
  }
  return g.__evgToasts;
}

export const toast = {
  success: (message: string, opts?: { ms?: number }) => store().show("success", message, opts?.ms),
  error: (message: string, opts?: { ms?: number }) => store().show("error", message, opts?.ms),
  info: (message: string, opts?: { ms?: number }) => store().show("info", message, opts?.ms),
  /**
   * "<Thing> deleted · Undo". Hide the thing yourself first; `onUndo` puts it back, `onCommit` sends the real request
   * (exactly once; use `keepalive: true` on the fetch so it still goes out when the page is being closed).
   */
  undo: (message: string, opts: UndoOptions = {}) => store().undo(message, opts),
  dismiss: (id: number) => store().dispatch({ type: "dismiss", id }),
};

const Icon = ({ kind }: { kind: ToastItem["kind"] }) => {
  if (kind === "success") return (
    <svg viewBox="0 0 20 20" className="evg-toast-icon is-success" aria-hidden="true"><circle cx="10" cy="10" r="9" fill="currentColor" /><path className="evg-toast-tick" d="M5.8 10.4l2.7 2.7 5.7-5.9" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
  );
  if (kind === "error") return (
    <svg viewBox="0 0 20 20" className="evg-toast-icon is-error" aria-hidden="true"><circle cx="10" cy="10" r="9" fill="currentColor" /><path d="M10 5.6v5.4" stroke="#fff" strokeWidth="2" strokeLinecap="round" /><circle cx="10" cy="14.2" r="1.2" fill="#fff" /></svg>
  );
  if (kind === "undo") return (
    <svg viewBox="0 0 20 20" className="evg-toast-icon is-undo" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M4 6h12M8 6V4.5h4V6M5.5 6l.8 10h7.4l.8-10M8.6 9v4.5M11.4 9v4.5" /></svg>
  );
  return (
    <svg viewBox="0 0 20 20" className="evg-toast-icon is-info" aria-hidden="true"><circle cx="10" cy="10" r="9" fill="currentColor" /><circle cx="10" cy="6.2" r="1.2" fill="#fff" /><path d="M10 9v5.2" stroke="#fff" strokeWidth="2" strokeLinecap="round" /></svg>
  );
};

function Toast({ t, s }: { t: ToastItem; s: ToastStore }) {
  const closing = t.closingAt != null;
  const pause = () => s.dispatch({ type: "pause", id: t.id });
  const resume = () => s.dispatch({ type: "resume", id: t.id });
  return (
    <div
      className={`evg-toast is-${t.kind}`}
      data-closing={closing || undefined}
      data-paused={t.deadline == null && !closing ? true : undefined}
      data-outcome={t.outcome}
      data-toast={t.kind}
      style={{ "--toast-ms": `${t.ms}ms` } as React.CSSProperties}
      // reading it or reaching the button with the keyboard stops the clock
      onPointerEnter={pause} onPointerLeave={resume}
      onFocus={pause} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) resume(); }}
    >
      <Icon kind={t.kind} />
      <span className="evg-toast-msg">{t.message}</span>
      {t.kind === "undo" ? (
        <button type="button" className="evg-toast-undo" disabled={closing} aria-label={`${t.undoLabel ?? "Undo"}: ${t.message}`}
          onClick={() => s.dispatch({ type: "undo", id: t.id })}>
          <svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M7.5 5.5L4 9l3.5 3.5" /><path d="M4.5 9H12a4 4 0 010 8h-2" /></svg>
          {t.undoLabel ?? "Undo"}
        </button>
      ) : (
        <button type="button" className="evg-toast-close" disabled={closing} aria-label="Dismiss" onClick={() => s.dispatch({ type: "dismiss", id: t.id })}>
          <svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M6 6l8 8M14 6l-8 8" /></svg>
        </button>
      )}
      {t.kind === "undo" && <span className="evg-toast-timer" aria-hidden="true" />}
    </div>
  );
}

/** Draws the toasts. Mounted once, in the root layout. */
export function ToastHost() {
  const s = store();
  const { items } = useSyncExternalStore(s.subscribe, s.getState, () => EMPTY_TOASTS);
  // a page that stays open for a long time behind other tabs still gets its ticks once it is visible again
  useEffect(() => {
    const onVis = () => { if (document.visibilityState === "visible") s.dispatch({ type: "tick" }); };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [s]);
  const errors = items.filter((t) => t.kind === "error");
  const notes = items.filter((t) => t.kind !== "error");
  // two live regions that are always on the page (so screen readers hear what is added): errors interrupt, the rest wait
  return (
    <div className="evg-toasts" data-toasts>
      <div role="status" aria-live="polite" className="evg-toast-list">
        {notes.map((t) => <Toast key={t.id} t={t} s={s} />)}
      </div>
      <div role="alert" aria-live="assertive" className="evg-toast-list">
        {errors.map((t) => <Toast key={t.id} t={t} s={s} />)}
      </div>
    </div>
  );
}
