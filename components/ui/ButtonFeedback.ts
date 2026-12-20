// The pressed button shows what is happening. Installed once, for the whole app, by ActivityIndicator (it already
// wraps window.fetch): no page has to change anything. When the person presses a button (mouse, touch, Enter, Space,
// or a form submit — then the form's submit button) and a request that the loader counts starts within the same
// "intent" window, that request belongs to the button:
//   - while it runs: aria-busy="true", data-fb="busy" (and data-state="busy" if the element has no data-state of its
//     own); after SPIN_AFTER_MS a small spinner inside the button, a slight dim, no pointer presses (keeps width: the
//     spinner sits in the padding, or over a dimmed icon on small buttons);
//   - when every request of the press has ended: all answered 2xx/3xx and at least one changed something
//     (POST/PUT/PATCH/DELETE…) -> data-fb="done" (green tick + soft green pulse); any 4xx/5xx or network failure ->
//     data-fb="failed" (gentle shake + rose ring); reads only (GET) or a cancelled request -> back to normal at once.
//     The result shows for SHOW_RESULT_MS, then every attribute is put back as it was. The button text never changes.
//   - a button that opens another page (router.push / replace, also after its own save: save → open the page) stays
//     busy until the new page is here, then shows its result as above (usually it has left the page with the old one);
//     a page request that fails shakes it; given up after NAV_RESET_MS or on the back button. Links show their own
//     pending state (NavFeedback.ts).
// Not used for: quiet requests (autosave, polling, uploads — QUIET_REQUESTS in ActivityIndicator), page refreshes and
// prefetches (the top bar shows those), elements that left the page meanwhile, and anything inside an
// element carrying the opt-out attribute `data-no-feedback` (e.g. a toolbar that fires many quick requests:
// `<div data-no-feedback>…</div>`). Styles: app/styles/micro-buttons.css.
import { linkOwnsNavigation, navTieKind, pendingLinkAt, subscribeNav, type RscKind } from "./NavFeedback";

/** Elements that count as "a button the person pressed". */
export const PRESSABLE =
  'button, input[type="submit"], input[type="button"], [role="button"], a.btn, a.btn-primary, a.btn-secondary, a.btn-ghost, a.btn-sun';
/** Put this attribute on any element to keep its buttons (and itself) out of the feedback. */
export const OPT_OUT_ATTR = "data-no-feedback";

export const SPIN_AFTER_MS = 150; // quick answers never show a spinner
export const SETTLE_MS = 100; // wait this long after the last request ends: a follow-on request (save → reload) joins
export const SHOW_RESULT_MS = 900; // how long the tick / shake stays
export const RELEASE_AFTER_MS = 15_000; // a request that hangs this long no longer blocks pressing the button again
export const NAV_FOLLOW_MS = 600; // a navigation this soon after the button's own requests ended belongs to it

export type RequestResult = {
  method: string;
  status?: number; // HTTP status when the request was answered
  type?: string; // Response.type ("opaqueredirect" counts as a fine answer)
  failed?: boolean; // the request threw (network down, …)
  aborted?: boolean; // the page cancelled it itself
};
export type Outcome = "done" | "failed" | "none";

/** Whether a request changes something on the server (only those earn a ✓). */
export function isMutating(method: string): boolean {
  return !/^(GET|HEAD|OPTIONS)$/i.test(method || "GET");
}

/** One request's result: answered fine, failed, or cancelled by the page itself. */
export function classifyResult(r: RequestResult): "ok" | "error" | "aborted" {
  if (r.aborted) return "aborted";
  if (r.failed) return "error";
  if (r.type === "opaqueredirect") return "ok";
  const s = r.status ?? 0;
  return s >= 200 && s < 400 ? "ok" : "error";
}

/** What the button shows once all requests of one press have ended. */
export function outcomeOf(results: RequestResult[]): Outcome {
  if (!results.length) return "none";
  const kinds = results.map(classifyResult);
  if (kinds.includes("error")) return "failed";
  return results.some((r, i) => kinds[i] === "ok" && isMutating(r.method)) ? "done" : "none";
}

/** An error thrown by fetch because the page aborted the request. */
export function isAbortError(e: unknown): boolean {
  return !!e && typeof e === "object" && (e as { name?: unknown }).name === "AbortError";
}

/**
 * Which button a request that has just started belongs to: the last pressed one when it was pressed within the
 * intent window, else a button whose requests have just ended (a follow-on request), else none.
 */
export function tieKind(o: { now: number; pressAt: number | null; intentMs: number; settlingSince: number | null; settleMs?: number }): "press" | "settling" | null {
  if (o.pressAt != null && o.now >= o.pressAt && o.now - o.pressAt < o.intentMs) return "press";
  if (o.settlingSince != null && o.now >= o.settlingSince && o.now - o.settlingSince < (o.settleMs ?? SETTLE_MS)) return "settling";
  return null;
}

/** Next.js page navigation / refresh / prefetch (an RSC request); a server action is not one. */
export function isNavigationRequest(header: (name: string) => string | null): boolean {
  return !!header("rsc") && !header("next-action");
}

export type Placement = { mode: "end" | "center" | "none"; size: number; offset: number };

/**
 * Where the spinner / tick goes without moving anything: in the right padding of a wide button, centred over the
 * (dimmed) icon of a small one; inputs cannot hold one.
 */
export function spinnerPlacement(o: { tag: string; width: number; height: number; paddingRight: number }): Placement {
  if (o.tag.toUpperCase() === "INPUT") return { mode: "none", size: 0, offset: 0 };
  if (o.width >= 64 && o.paddingRight >= 12) {
    const size = Math.max(8, Math.min(12, Math.round(o.paddingRight - 6)));
    return { mode: "end", size, offset: Math.max(2, Math.round((o.paddingRight - size) / 2)) };
  }
  const size = Math.max(10, Math.min(16, Math.round(Math.min(o.width, o.height) * 0.45)));
  return { mode: "center", size, offset: 0 };
}

/** The page turned the busy button into another action (e.g. "Stop") and left it enabled: let it be pressed. */
export function shouldRelease(o: { labelBefore: string; labelNow: string; disabled: boolean }): boolean {
  return o.labelBefore.trim() !== o.labelNow.trim() && !o.disabled;
}

// ---------------------------------------------------------------------------------------------------------------
// DOM part (browser only)

type Entry = {
  pending: number;
  results: RequestResult[];
  label: string;
  lastEnd: number;
  ariaBusy: string | null;
  ownState: boolean;
  timers: { spin?: ReturnType<typeof setTimeout>; release?: ReturnType<typeof setTimeout>; settle?: ReturnType<typeof setTimeout>; reset?: ReturnType<typeof setTimeout> };
  obs?: MutationObserver;
  nav?: boolean; // waiting for the page it opened
};

const FB_ATTRS = ["data-fb", "data-fb-spin", "data-fb-mode", "data-fb-own", "data-fb-live", "data-fb-rel"];
const FB_VARS = ["--fb-size", "--fb-off", "--fb-c"];

let press: { el: HTMLElement; at: number } | null = null;
const entries = new Map<HTMLElement, Entry>();

function now() { return performance.now(); }

function pressTarget(t: EventTarget | null): HTMLElement | null {
  const el = (t as Element | null)?.closest?.(PRESSABLE) as HTMLElement | null;
  if (!el || el.closest(`[${OPT_OUT_ATTR}]`)) return null;
  return el;
}
function notePress(t: EventTarget | null) {
  const el = pressTarget(t);
  press = el ? { el, at: now() } : null;
}

/**
 * The person answered "yes" in a confirm()/prompt() opened by the press: the request that follows still belongs to
 * that button, however long they took to answer (the dialog blocks the page, so no other press can come in between).
 */
export function renewPress(openedAt: number, intentMs: number) {
  if (press && dialogFromPress({ openedAt, pressAt: press.at, intentMs })) press.at = now();
}
/** A confirm()/prompt() opened this soon after the press was opened by it (one that pops up later was not). */
export function dialogFromPress(o: { openedAt: number; pressAt: number | null; intentMs: number }): boolean {
  return o.pressAt != null && o.openedAt >= o.pressAt && o.openedAt - o.pressAt < o.intentMs;
}

function isDisabled(el: HTMLElement) {
  return (el as HTMLButtonElement).disabled === true || el.getAttribute("aria-disabled") === "true";
}
function hasOwnSpinner(el: HTMLElement) {
  return !!el.querySelector(".animate-spin, [data-spinner]");
}

/** Measures the element and sets where the spinner / tick goes. */
function place(el: HTMLElement) {
  const cs = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  const p = spinnerPlacement({ tag: el.tagName, width: r.width, height: r.height, paddingRight: parseFloat(cs.paddingRight) || 0 });
  el.setAttribute("data-fb-mode", p.mode);
  if (p.mode === "none") return;
  if (cs.position === "static") el.setAttribute("data-fb-rel", "");
  el.style.setProperty("--fb-size", `${p.size}px`);
  el.style.setProperty("--fb-off", `${p.offset}px`);
  el.style.setProperty("--fb-c", cs.color);
}

function clearTimers(e: Entry) {
  Object.values(e.timers).forEach((t) => t && clearTimeout(t));
  e.timers = {};
}

/** Puts the element back exactly as it was. */
function reset(el: HTMLElement, e: Entry) {
  clearTimers(e);
  e.obs?.disconnect();
  entries.delete(el);
  FB_ATTRS.forEach((a) => el.removeAttribute(a));
  FB_VARS.forEach((v) => el.style.removeProperty(v));
  if (!el.getAttribute("style")) el.removeAttribute("style");
  if (e.ownState) el.removeAttribute("data-state");
  if (e.ariaBusy == null) el.removeAttribute("aria-busy"); else el.setAttribute("aria-busy", e.ariaBusy);
}

function startBusy(el: HTMLElement): Entry {
  const prev = entries.get(el);
  if (prev) {
    // pressed again while it was settling or showing its result
    if (prev.timers.settle) { clearTimeout(prev.timers.settle); prev.timers.settle = undefined; }
    if (prev.timers.reset) {
      clearTimeout(prev.timers.reset); prev.timers.reset = undefined;
      prev.results = [];
      el.setAttribute("data-fb", "busy");
      if (prev.ownState) el.setAttribute("data-state", "busy");
      el.setAttribute("aria-busy", "true");
      armSpinner(el, prev);
    }
    return prev;
  }
  const e: Entry = {
    pending: 0, results: [], label: el.textContent ?? "", lastEnd: 0,
    ariaBusy: el.getAttribute("aria-busy"), ownState: !el.hasAttribute("data-state"), timers: {},
  };
  entries.set(el, e);
  el.setAttribute("aria-busy", "true");
  el.setAttribute("data-fb", "busy");
  if (e.ownState) el.setAttribute("data-state", "busy");
  armSpinner(el, e);
  try {
    e.obs = new MutationObserver(() => {
      if (el.getAttribute("data-fb") !== "busy") return;
      if (shouldRelease({ labelBefore: e.label, labelNow: el.textContent ?? "", disabled: isDisabled(el) })) el.setAttribute("data-fb-live", "");
      el.toggleAttribute("data-fb-own", hasOwnSpinner(el));
    });
    e.obs.observe(el, { childList: true, subtree: true, characterData: true });
  } catch { /* no observer: fine */ }
  return e;
}

function armSpinner(el: HTMLElement, e: Entry) {
  e.timers.spin = setTimeout(() => {
    e.timers.spin = undefined;
    if (!el.isConnected || el.getAttribute("data-fb") !== "busy") return;
    place(el);
    el.toggleAttribute("data-fb-own", hasOwnSpinner(el));
    el.setAttribute("data-fb-spin", "");
  }, SPIN_AFTER_MS);
  e.timers.release = setTimeout(() => {
    e.timers.release = undefined;
    if (el.getAttribute("data-fb") === "busy") el.setAttribute("data-fb-live", "");
  }, RELEASE_AFTER_MS);
}

function settle(el: HTMLElement, e: Entry) {
  e.timers.settle = undefined;
  const outcome = outcomeOf(e.results);
  if (!el.isConnected || outcome === "none") { reset(el, e); return; }
  clearTimers(e);
  e.obs?.disconnect();
  e.obs = undefined;
  ["data-fb-spin", "data-fb-live", "data-fb-own"].forEach((a) => el.removeAttribute(a));
  if (e.ariaBusy == null) el.removeAttribute("aria-busy"); else el.setAttribute("aria-busy", e.ariaBusy);
  if (!el.hasAttribute("data-fb-mode")) place(el);
  el.setAttribute("data-fb", outcome);
  if (e.ownState) el.setAttribute("data-state", outcome);
  e.timers.reset = setTimeout(() => reset(el, e), SHOW_RESULT_MS);
}

function settlingEntry(): { el: HTMLElement; e: Entry } | null {
  let best: { el: HTMLElement; e: Entry } | null = null;
  entries.forEach((e, el) => { if (e.timers.settle && (!best || e.lastEnd > best.e.lastEnd)) best = { el, e }; });
  return best;
}
/** The button whose requests ended last and that is settling or showing its result. */
function endedEntry(): { el: HTMLElement; e: Entry } | null {
  let best: { el: HTMLElement; e: Entry } | null = null;
  entries.forEach((e, el) => { if ((e.timers.settle || e.timers.reset) && (!best || e.lastEnd > best.e.lastEnd)) best = { el, e }; });
  return best;
}
function navEntry(): HTMLElement | null {
  let found: HTMLElement | null = null;
  entries.forEach((e, el) => { if (e.nav) found = el; });
  return found;
}

/** A Next.js navigation (router.push) that a button started: busy until the page is here. */
function navFeedbackFor(intentMs: number): FeedbackDone | null {
  const t = now();
  if (linkOwnsNavigation({ linkAt: pendingLinkAt(), pressAt: press?.at ?? null })) return null;
  const ended = endedEntry();
  const kind = navTieKind({ now: t, pressAt: press?.at ?? null, intentMs, lastEnd: ended?.e.lastEnd ?? null, followMs: NAV_FOLLOW_MS });
  const el = kind === "press" ? press!.el : kind === "follow" ? ended!.el : navEntry();
  if (!el || !el.isConnected || el.closest(`[${OPT_OUT_ATTR}]`) || el.hasAttribute("data-nav")) return null;
  const e = startBusy(el);
  e.nav = true;
  e.pending++;
  let done = false;
  return (res, err) => {
    try {
      if (done) return;
      done = true;
      const aborted = err !== undefined && isAbortError(err);
      const failed = !aborted && (err !== undefined || !res || !res.ok);
      e.results.push(aborted ? { method: "GET", aborted } : failed ? { method: "GET", failed, status: res?.status } : { method: "GET", status: res!.status });
      if (failed || aborted) e.nav = false; // no page is coming: show the result now
      e.pending = Math.max(0, e.pending - 1);
      if (e.pending > 0 || e.nav || entries.get(el) !== e) return;
      e.lastEnd = now();
      e.timers.settle = setTimeout(() => settle(el, e), SETTLE_MS);
    } catch { /* feedback must never break a request */ }
  };
}

export type FeedbackDone = (res?: Response, err?: unknown) => void;

/**
 * Called by the fetch wrapper for a request the loader counts. Returns the function to call when it ends, or null
 * when no button is waiting for it. Never throws.
 */
export function feedbackFor(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  header: (name: string) => string | null,
  intentMs: number,
  rsc?: RscKind,
): FeedbackDone | null {
  try {
    if (isNavigationRequest(header)) return rsc === "navigate" ? navFeedbackFor(intentMs) : null;
    const t = now();
    const s = settlingEntry();
    const kind = tieKind({ now: t, pressAt: press?.at ?? null, intentMs, settlingSince: s?.e.lastEnd ?? null });
    const el = kind === "press" ? press!.el : kind === "settling" ? s!.el : null;
    if (!el || !el.isConnected || el.closest(`[${OPT_OUT_ATTR}]`)) return null;
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const e = startBusy(el);
    e.pending++;
    let ended = false;
    return (res, err) => {
      try {
        if (ended) return;
        ended = true;
        e.results.push(err !== undefined || !res
          ? { method, failed: !isAbortError(err), aborted: isAbortError(err) }
          : { method, status: res.status, type: res.type });
        e.pending = Math.max(0, e.pending - 1);
        if (e.pending > 0 || entries.get(el) !== e) return;
        e.lastEnd = now();
        e.timers.settle = setTimeout(() => settle(el, e), SETTLE_MS);
      } catch { /* feedback must never break a request */ }
    };
  } catch {
    return null;
  }
}

/** Listens for presses (capture phase, never stops or changes the event). Call once. */
export function installButtonFeedback() {
  const w = window as unknown as { __evgButtonFeedback?: boolean };
  if (w.__evgButtonFeedback) return;
  w.__evgButtonFeedback = true;
  const onPointer = (e: Event) => notePress(e.target);
  addEventListener("pointerdown", onPointer, true);
  addEventListener("click", onPointer, true);
  addEventListener("keydown", (e: KeyboardEvent) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const el = pressTarget(e.target);
    if (el && el === e.target) notePress(el);
  }, true);
  // Enter in a text box submits the form: the form's submit button is the one that was "pressed"
  addEventListener("submit", (e: SubmitEvent) => notePress(e.submitter ?? null), true);
  addEventListener("popstate", () => { press = null; });
  // the page a button opened is here (show its result), or will not come (back to normal)
  subscribeNav((active, end) => {
    if (active || !end) return;
    entries.forEach((e, el) => {
      if (!e.nav) return;
      e.nav = false;
      if (end !== "arrived" && end !== "failed") { reset(el, e); return; }
      if (e.pending > 0 || e.timers.settle) return;
      e.lastEnd = now();
      e.timers.settle = setTimeout(() => settle(el, e), SETTLE_MS);
    });
  });
}
