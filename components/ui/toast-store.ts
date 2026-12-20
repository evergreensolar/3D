// Toasts: the small notes at the bottom of the screen ("Saved", "Could not save", "Slot removed · Undo").
// Pure logic only (no React, no DOM) so it can be unit-tested: a reducer that adds / expires / closes toasts and keeps
// at most MAX_TOASTS on screen, and a tiny store around it with an injectable clock. The React host lives in Toast.tsx.
//
// "Delete later with Undo": an undo toast stands for an action that has NOT been sent yet. It ends in exactly one of two
// ways — Undo (the onUndo callback) or commit (the onCommit callback: time ran out, it was pushed off the stack, it was
// closed, or the page is being left). The reducer only ever reports one of them, once, for each toast.

export type ToastKind = "success" | "error" | "info" | "undo";

export const MAX_TOASTS = 3;
/** How long a closed toast stays in the list so its exit animation can play. */
export const EXIT_MS = 220;
export const DEFAULT_MS: Record<ToastKind, number> = { success: 3500, info: 4500, error: 7000, undo: 6000 };

export interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
  /** Full time on screen (the countdown line runs over this). */
  ms: number;
  /** When it runs out; null while paused (pointer over it / keyboard focus in it). */
  deadline: number | null;
  /** Time left when paused. */
  left: number;
  /** Set once it is closing (exit animation); it is removed EXIT_MS later. */
  closingAt: number | null;
  outcome?: "undone" | "committed" | "dismissed" | "expired";
  /** Text of the Undo button (for Bengali / Hindi pages). */
  undoLabel?: string;
}

export interface ToastState { items: ToastItem[] }

export type ToastAction =
  | { type: "add"; id: number; kind: ToastKind; message: string; ms?: number; undoLabel?: string; now: number }
  | { type: "undo"; id: number; now: number }
  | { type: "dismiss"; id: number; now: number }
  | { type: "tick"; now: number }
  | { type: "pause"; id: number; now: number }
  | { type: "resume"; id: number; now: number }
  /** The page is being left: send every pending undo action now. */
  | { type: "flush"; now: number };

export type ToastEffect = { type: "commit" | "undo"; id: number };

export const EMPTY_TOASTS: ToastState = { items: [] };

const isOpen = (t: ToastItem) => t.closingAt == null;

function close(t: ToastItem, now: number, outcome: NonNullable<ToastItem["outcome"]>, effects: ToastEffect[]): ToastItem {
  if (t.kind === "undo") effects.push({ type: outcome === "undone" ? "undo" : "commit", id: t.id });
  return { ...t, closingAt: now, deadline: null, outcome };
}

/** One step of the toast list. Returns the new list and the callbacks to run (each undo toast gives exactly one). */
export function reduceToasts(state: ToastState, a: ToastAction): { state: ToastState; effects: ToastEffect[] } {
  const effects: ToastEffect[] = [];
  let items = state.items;
  const map = (id: number, f: (t: ToastItem) => ToastItem) => items.map((t) => (t.id === id ? f(t) : t));

  switch (a.type) {
    case "add": {
      if (items.some((t) => t.id === a.id)) break;
      const ms = Math.max(1000, a.ms ?? DEFAULT_MS[a.kind]);
      items = [...items, { id: a.id, kind: a.kind, message: a.message, ms, deadline: a.now + ms, left: ms, closingAt: null, undoLabel: a.undoLabel }];
      // too many: close the oldest plain note first; an undo note is only pushed off (= sent) when all are undo notes
      while (items.filter(isOpen).length > MAX_TOASTS) {
        const open = items.filter(isOpen);
        const victim = open.find((t) => t.kind !== "undo") ?? open[0];
        items = items.map((t) => (t.id === victim.id ? close(t, a.now, t.kind === "undo" ? "committed" : "dismissed", effects) : t));
      }
      break;
    }
    case "undo":
      items = map(a.id, (t) => (isOpen(t) && t.kind === "undo" ? close(t, a.now, "undone", effects) : t));
      break;
    case "dismiss":
      items = map(a.id, (t) => (isOpen(t) ? close(t, a.now, t.kind === "undo" ? "committed" : "dismissed", effects) : t));
      break;
    case "tick":
      items = items
        .map((t) => (isOpen(t) && t.deadline != null && t.deadline <= a.now ? close(t, a.now, t.kind === "undo" ? "committed" : "expired", effects) : t))
        .filter((t) => t.closingAt == null || t.closingAt + EXIT_MS > a.now);
      break;
    case "pause":
      items = map(a.id, (t) => (isOpen(t) && t.deadline != null ? { ...t, left: Math.max(0, t.deadline - a.now), deadline: null } : t));
      break;
    case "resume":
      items = map(a.id, (t) => (isOpen(t) && t.deadline == null ? { ...t, deadline: a.now + t.left } : t));
      break;
    case "flush":
      items = items.map((t) => (isOpen(t) && t.kind === "undo" ? close(t, a.now, "committed", effects) : t));
      break;
  }
  return { state: items === state.items ? state : { items }, effects };
}

/** When the list next needs a "tick" (a toast runs out or finishes closing); null = nothing to wait for. */
export function nextWake(state: ToastState): number | null {
  let w: number | null = null;
  for (const t of state.items) {
    const at = t.closingAt != null ? t.closingAt + EXIT_MS : t.deadline;
    if (at != null && (w == null || at < w)) w = at;
  }
  return w;
}

// ---- a small store around the reducer (no React; the clock can be swapped for tests) ----

export interface ToastClock {
  now(): number;
  setTimeout(f: () => void, ms: number): unknown;
  clearTimeout(h: unknown): void;
}

export interface UndoOptions {
  /** Put the thing back (show the row again). */
  onUndo?: () => void;
  /** Send the real request. Runs once: when time runs out, the note is closed or pushed off, or the page is left. */
  onCommit?: (info: { leaving: boolean }) => void | Promise<unknown>;
  ms?: number;
  undoLabel?: string;
}

export interface ToastStore {
  getState(): ToastState;
  subscribe(l: () => void): () => void;
  show(kind: Exclude<ToastKind, "undo">, message: string, ms?: number): number;
  undo(message: string, opts?: UndoOptions): number;
  dispatch(a: DistributiveOmit<ToastAction, "now">): void;
}
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

const realClock: ToastClock = {
  now: () => Date.now(),
  setTimeout: (f, ms) => setTimeout(f, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export function createToastStore(clock: ToastClock = realClock, onError: (e: unknown) => void = (e) => console.error("[toast]", e)): ToastStore {
  let state = EMPTY_TOASTS;
  let seq = 0;
  let timer: unknown = null;
  let leaving = false;
  const listeners = new Set<() => void>();
  const callbacks = new Map<number, UndoOptions>();

  const run = (e: ToastEffect) => {
    const cb = callbacks.get(e.id);
    callbacks.delete(e.id); // once
    if (!cb) return;
    try {
      if (e.type === "undo") cb.onUndo?.();
      else {
        const r = cb.onCommit?.({ leaving });
        if (r && typeof (r as Promise<unknown>).then === "function") (r as Promise<unknown>).catch(onError);
      }
    } catch (err) { onError(err); }
  };

  const schedule = () => {
    if (timer != null) { clock.clearTimeout(timer); timer = null; }
    const w = nextWake(state);
    if (w == null) return;
    timer = clock.setTimeout(() => { timer = null; dispatch({ type: "tick" }); }, Math.max(0, w - clock.now()) + 5);
  };

  function dispatch(a: DistributiveOmit<ToastAction, "now">) {
    if (a.type === "flush") leaving = true;
    const r = reduceToasts(state, { ...a, now: clock.now() } as ToastAction);
    const changed = r.state !== state;
    state = r.state;
    if (changed) { schedule(); listeners.forEach((l) => l()); }
    r.effects.forEach(run);
    leaving = false;
  }

  return {
    getState: () => state,
    subscribe(l) { listeners.add(l); return () => { listeners.delete(l); }; },
    show(kind, message, ms) { const id = ++seq; dispatch({ type: "add", id, kind, message, ms }); return id; },
    undo(message, opts = {}) {
      const id = ++seq;
      callbacks.set(id, opts);
      dispatch({ type: "add", id, kind: "undo", message, ms: opts.ms, undoLabel: opts.undoLabel });
      return id;
    },
    dispatch,
  };
}
