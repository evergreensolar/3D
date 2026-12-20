// A click that opens another page is acknowledged at once. Installed once, for the whole app, by ActivityIndicator
// (next to ButtonFeedback.ts): no page has to change anything.
//   - The clicked link (nav item, menu item, card, tab, a Segmented option rendered as a link, a plain <a> or a Next
//     <Link>) gets data-nav="pending" + aria-busy in the same frame: a short press and a dim, and, where it fits, a
//     small spinner (in the right padding of nav items, in the top-right corner of big cards, over the icon of small
//     icon links). Its text and size never change. Only one link is pending at a time: a new click moves it.
//   - It is cleared when the new page is here (pathname or search changed), on the back/forward buttons, when the
//     link leaves the page, when the page request fails, or after NAV_RESET_MS.
//   - A link whose click the page handled itself (preventDefault, no page request follows) is let go after
//     NAV_VERIFY_MS. Next.js <Link> also calls preventDefault, so "a navigation is on its way" is told by the page
//     request (RSC) it starts, or by one for that page already loading (a prefetch).
//   - It also keeps "a navigation is on its way" for the whole app (subscribeNav): the top bar starts at once and
//     stays until the page is here, a button that started a navigation (router.push) stays busy until then, and a
//     Segmented link switch moves its thumb back when the navigation did not happen.
// Opt out: put data-no-feedback on the link or an ancestor. Styles: app/styles/micro-nav.css.
import { OPT_OUT_ATTR, spinnerPlacement } from "./ButtonFeedback";

export const NAV_VERIFY_MS = 400; // a prevented click with no page request by then was not a navigation
export const NAV_RESET_MS = 20_000; // a page that never arrives must not leave anything pending
export const NAV_CHECK_MS = 250; // how often a pending link is checked (still on the page?)
export const BAR_AFTER_MS = 120; // the top bar waits this long for plain requests (quick answers show nothing)
export const NAV_RECENT_MS = 1500; // the rest of a page that has just arrived still counts as the navigation

/** Why a navigation stopped being "on its way". */
export type NavEnd = "arrived" | "failed" | "timeout" | "popstate";

// ---------------------------------------------------------------------------------------------------------------
// Pure logic (unit tested in tests/micro-nav.test.ts)

/** The page a URL shows: path + query, without Next.js's cache-busting `_rsc` value and the #hash. */
export function pageKey(href: string, base?: string): string {
  try {
    const u = new URL(href, base ?? "http://x");
    u.searchParams.delete("_rsc");
    const q = u.searchParams.toString();
    return u.pathname + (q ? `?${q}` : "");
  } catch {
    return href;
  }
}

export type ClickInfo = { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; defaultPrevented: boolean };
export type LinkInfo = { href: string; target?: string | null; download?: boolean; optedOut?: boolean };

/**
 * A same-site link that opens another page here: not a new tab, a download, a file or API address, a mailto:, or
 * only a jump on this page. `here` is the current address.
 */
export function linkNavigates(click: ClickInfo, link: LinkInfo | null, here: string): boolean {
  if (click.defaultPrevented || click.button !== 0 || click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return false;
  if (!link || link.optedOut || (link.target && link.target !== "_self") || link.download) return false;
  try {
    const from = new URL(here);
    const to = new URL(link.href, here);
    if (to.origin !== from.origin || (to.protocol !== "http:" && to.protocol !== "https:")) return false;
    if (/^\/api\//.test(to.pathname) || /\.[a-z0-9]{2,5}$/i.test(to.pathname)) return false; // downloads, files
    return to.pathname !== from.pathname || to.search !== from.search;
  } catch {
    return false;
  }
}

export type RscKind = "none" | "action" | "prefetch" | "navigate" | "refresh";

/**
 * What a request is for Next.js: not an RSC request at all, a server action, a prefetch (header, or the low priority
 * Next.js gives prefetches), a navigation (the page it asks for is not the one shown), or a refresh / the rest of the
 * page that is already shown.
 */
export function rscKind(o: { rsc: boolean; action: boolean; prefetchHeader: boolean; priority?: string | null; target: string; here: string }): RscKind {
  if (!o.rsc) return "none";
  if (o.action) return "action";
  if (o.prefetchHeader || o.priority === "low") return "prefetch";
  return pageKey(o.target) === pageKey(o.here) ? "refresh" : "navigate";
}

/**
 * Whether a clicked link is really navigating. "native": the browser follows it (nobody prevented the click);
 * "router": prevented (Next.js <Link> does that) and a page request has started since the click, or one for the target
 * is loading; "wait": prevented and nothing yet (look again a little later); "no": prevented and still nothing.
 */
export function navEvidence(o: { defaultPrevented: boolean; requestSinceClick: boolean; targetLoading: boolean; final: boolean }): "native" | "router" | "wait" | "no" {
  if (!o.defaultPrevented) return "native";
  if (o.requestSinceClick || o.targetLoading) return "router";
  return o.final ? "no" : "wait";
}

/** The periodic check of a pending link: keep it, or why it ends. */
export function pendingCheck(o: { now: number; since: number; connected: boolean; resetMs?: number }): "keep" | "gone" | "timeout" {
  if (!o.connected) return "gone";
  if (o.now - o.since >= (o.resetMs ?? NAV_RESET_MS)) return "timeout";
  return "keep";
}

/** The top bar: at once for a navigation, after a short wait for a plain request. */
export function barDelayMs(navigating: boolean): number {
  return navigating ? 0 : BAR_AFTER_MS;
}

export type NavPlacement = { mode: "end" | "center" | "corner" | "none"; size: number; offset: number };

/**
 * Where a pending link's spinner goes without moving anything: the top-right corner of a big card, the right padding
 * of a nav item / menu row / pill, over the icon of a small icon link; text links inside a sentence (inline), links
 * with no free ::before/::after, and static links with positioned children get the dim only.
 */
export function navPlacement(o: { tag: string; display: string; width: number; height: number; paddingRight: number; canHold: boolean }): NavPlacement {
  const none: NavPlacement = { mode: "none", size: 0, offset: 0 };
  if (!o.canHold || /^(inline|contents|none)$/.test(o.display)) return none;
  if (o.width >= 180 && o.height >= 72) return { mode: "corner", size: 14, offset: 8 };
  if (o.width >= 64 && o.paddingRight >= 12) return spinnerPlacement(o);
  // a short nav item or pill ("AI"): its right padding still holds a small spinner
  if (o.width >= 48 && o.paddingRight >= 12) return spinnerPlacement({ ...o, width: 64 });
  if (o.width <= 48 && o.height <= 48 && o.width > 0) return spinnerPlacement(o);
  return none;
}

/**
 * Which element shows the spinner: the link itself, or, for an inline link wrapped round one block (a card written
 * as <a><div class="card">…</div></a>), that block (an inline box cannot hold a corner spinner or be pressed).
 */
export function pickHost(o: { display: string; children: number; hasText: boolean; childDisplay?: string }): "self" | "child" {
  if (o.display !== "inline" || o.children !== 1 || o.hasText || !o.childDisplay) return "self";
  return /^(block|flex|grid|flow-root|list-item|table)$/.test(o.childDisplay) ? "child" : "self";
}

/**
 * Which button a navigation request (router.push) belongs to: the one pressed within the intent window, else the
 * one whose own requests ended just before (save, then open the page: it may already show its result).
 */
export function navTieKind(o: { now: number; pressAt: number | null; intentMs: number; lastEnd: number | null; followMs: number }): "press" | "follow" | null {
  if (o.pressAt != null && o.now >= o.pressAt && o.now - o.pressAt < o.intentMs) return "press";
  if (o.lastEnd != null && o.now >= o.lastEnd && o.now - o.lastEnd < o.followMs) return "follow";
  return null;
}

/** A pending link clicked after the last button press owns the navigation request (not the button). */
export function linkOwnsNavigation(o: { linkAt: number | null; pressAt: number | null }): boolean {
  return o.linkAt != null && (o.pressAt == null || o.linkAt >= o.pressAt);
}

// ---------------------------------------------------------------------------------------------------------------
// "A navigation is on its way" (browser only)

type NavListener = (active: boolean, end?: NavEnd) => void;

const nav = {
  active: false,
  since: 0,
  begunAt: -Infinity, // last time a navigation started (or was confirmed again)
  timer: undefined as ReturnType<typeof setTimeout> | undefined,
  lastRequestAt: -1, // last counted navigation request start
  loading: new Map<string, number>(), // page key -> RSC requests in flight (prefetches included)
  listeners: new Set<NavListener>(),
};

function now() { return performance.now(); }
function emit(end?: NavEnd) { nav.listeners.forEach((l) => { try { l(nav.active, end); } catch { /* a listener must not break the others */ } }); }

/** Listen for "a navigation is on its way" (true) and its end (false + why). Returns the unsubscribe function. */
export function subscribeNav(l: NavListener): () => void {
  nav.listeners.add(l);
  return () => { nav.listeners.delete(l); };
}
export function navigating(): boolean { return nav.active; }
/**
 * A navigation is on its way or has just arrived. A page with a loading skeleton (app/team/loading.tsx) changes the
 * address at once and loads the rest right after: the top bar for that still starts at once.
 */
export function navRecently(withinMs = NAV_RECENT_MS): boolean { return nav.active || now() - nav.begunAt < withinMs; }

/** A navigation is on its way (a link was followed, or a page request started after a press). */
export function navBegin() {
  nav.begunAt = now();
  if (nav.timer) clearTimeout(nav.timer);
  nav.timer = setTimeout(() => navEnd("timeout"), NAV_RESET_MS);
  if (nav.active) return;
  nav.active = true;
  nav.since = now();
  emit();
}

/** The navigation ended (the page is here, it failed, it was given up). Also clears the pending link. */
export function navEnd(why: NavEnd) {
  clearLink();
  if (nav.timer) { clearTimeout(nav.timer); nav.timer = undefined; }
  const was = nav.active;
  nav.active = false;
  // "failed" is told even after the address already changed (a loading skeleton): Next.js now loads the page in full
  if (was || why === "arrived" || why === "popstate" || why === "failed") emit(why);
}

/** The new page is shown (pathname or search changed). Called by ActivityIndicator. */
export function pageArrived() { navEnd("arrived"); }

/**
 * Called by the fetch wrapper for every Next.js RSC request: remembers which pages are loading, and for a navigation
 * the person asked for (`counted`) starts "on its way". Returns the function to call when the request ends.
 */
export function noteRscRequest(kind: RscKind, target: string, counted: boolean): ((failed: boolean) => void) | null {
  if (kind !== "navigate" && kind !== "prefetch") return null;
  const key = pageKey(target);
  nav.loading.set(key, (nav.loading.get(key) ?? 0) + 1);
  if (kind === "navigate" && counted) {
    nav.lastRequestAt = now();
    navBegin();
    if (link && !link.verified) verifyLink(true);
  }
  let ended = false;
  return (failed) => {
    if (ended) return;
    ended = true;
    const n = (nav.loading.get(key) ?? 1) - 1;
    if (n > 0) nav.loading.set(key, n); else nav.loading.delete(key);
    // the page could not be loaded: nothing stays pending (Next.js then tries a full page load itself)
    if (failed && kind === "navigate" && counted) navEnd("failed");
  };
}

// ---------------------------------------------------------------------------------------------------------------
// The pending link (browser only)

type Pending = {
  el: HTMLElement;
  at: number;
  key: string; // the page it opens
  from: string; // the page it was clicked on
  ev: MouseEvent;
  verified: boolean;
  host: HTMLElement; // holds the spinner: the link, or the one block inside an inline link
  ariaBusy: string | null;
  timers: { verify?: ReturnType<typeof setTimeout>; check?: ReturnType<typeof setInterval> };
};

const NAV_ATTRS = ["data-nav", "data-nav-spin", "data-nav-mode", "data-nav-pseudo", "data-nav-rel", "data-nav-own-anim"];
const NAV_VARS = ["--nav-size", "--nav-off", "--nav-c"];

let link: Pending | null = null;

/** When the pending link was clicked (null: none). ButtonFeedback leaves that navigation to the link. */
export function pendingLinkAt(): number | null { return link ? link.at : null; }

function freePseudo(el: HTMLElement): "after" | "before" | null {
  const free = (p: string) => { const c = getComputedStyle(el, p).content; return !c || c === "none" || c === "normal"; };
  return free("::after") ? "after" : free("::before") ? "before" : null;
}

/**
 * A static element cannot become position: relative when that would move a positioned child: an absolute child placed
 * against an ancestor outside the link, or a fixed one (the press's transform would hold it). An absolute child inside
 * its own positioned wrapper (a status dot) does not move.
 */
function hasPositionedChild(el: HTMLElement): boolean {
  const all = el.querySelectorAll("*");
  for (let i = 0; i < all.length && i < 60; i++) {
    const c = all[i] as HTMLElement;
    const p = getComputedStyle(c).position;
    if (p === "fixed") return true;
    if (p === "absolute" && !(c.offsetParent && c.offsetParent !== el && el.contains(c.offsetParent))) return true;
  }
  return false;
}

function hostOf(el: HTMLElement): HTMLElement {
  const child = el.firstElementChild as HTMLElement | null;
  const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && !!n.textContent?.trim());
  const which = pickHost({
    display: getComputedStyle(el).display, children: el.children.length, hasText,
    childDisplay: child ? getComputedStyle(child).display : undefined,
  });
  return which === "child" && child ? child : el;
}

/** Measures the link (or the block inside it) and sets where the spinner goes. */
function placeLink(el: HTMLElement) {
  const cs = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  const pseudo = freePseudo(el);
  const isStatic = cs.position === "static";
  const p = navPlacement({
    tag: el.tagName, display: cs.display, width: r.width, height: r.height, paddingRight: parseFloat(cs.paddingRight) || 0,
    canHold: !!pseudo && !(isStatic && hasPositionedChild(el)),
  });
  // its own animation (an entrance pop) is left alone: the press would replace it and it would play again afterwards
  // (read before data-nav-mode is set: the computed style is live)
  if (cs.animationName && cs.animationName !== "none") el.setAttribute("data-nav-own-anim", "");
  el.setAttribute("data-nav-mode", p.mode);
  if (p.mode === "none" || !pseudo) return;
  el.setAttribute("data-nav-pseudo", pseudo);
  if (isStatic) el.setAttribute("data-nav-rel", "");
  el.style.setProperty("--nav-size", `${p.size}px`);
  el.style.setProperty("--nav-off", `${p.offset}px`);
  if (p.mode === "center") el.style.setProperty("--nav-c", cs.color);
}

function clearLink() {
  const p = link;
  if (!p) return;
  link = null;
  if (p.timers.verify) clearTimeout(p.timers.verify);
  if (p.timers.check) clearInterval(p.timers.check);
  for (const x of new Set([p.el, p.host])) {
    NAV_ATTRS.forEach((a) => x.removeAttribute(a));
    NAV_VARS.forEach((v) => x.style.removeProperty(v));
    if (!x.getAttribute("style")) x.removeAttribute("style");
  }
  const el = p.el;
  if (p.ariaBusy == null) el.removeAttribute("aria-busy"); else el.setAttribute("aria-busy", p.ariaBusy);
}

/** Looks at what happened after the click: a navigation (spinner + top bar), not yet known, or none (let go). */
function verifyLink(final: boolean) {
  const p = link;
  if (!p || p.verified) return;
  if (p.timers.verify) { clearTimeout(p.timers.verify); p.timers.verify = undefined; }
  const v = navEvidence({
    defaultPrevented: p.ev.defaultPrevented,
    requestSinceClick: nav.lastRequestAt >= p.at,
    targetLoading: (nav.loading.get(p.key) ?? 0) > 0,
    final,
  });
  if (v === "wait") { p.timers.verify = setTimeout(() => verifyLink(true), NAV_VERIFY_MS); return; }
  if (v === "no") { clearLink(); return; } // the page handled the click itself (or the page was already here)
  p.verified = true;
  if (p.host.isConnected) p.host.setAttribute("data-nav-spin", "");
  navBegin();
}

function markLink(el: HTMLElement, ev: MouseEvent) {
  if (link) {
    if (link.el === el) return; // clicked again: already on its way
    clearLink();
  }
  const p: Pending = {
    el, at: now(), key: pageKey(el.getAttribute("href") ?? "", location.href), from: pageKey(location.href), ev,
    verified: false, host: el, ariaBusy: el.getAttribute("aria-busy"), timers: {},
  };
  link = p;
  el.setAttribute("data-nav", "pending");
  el.setAttribute("aria-busy", "true");
  try { p.host = hostOf(el); placeLink(p.host); } catch { p.host.setAttribute("data-nav-mode", "none"); }
  p.timers.check = setInterval(() => {
    if (link !== p) return;
    const c = pendingCheck({ now: now(), since: p.at, connected: el.isConnected });
    // a link that left the page (a menu that closed) lets go; the navigation itself goes on (top bar)
    if (c === "gone") clearLink(); else if (c === "timeout") navEnd("timeout");
  }, NAV_CHECK_MS);
  // after every click handler has run (Next.js <Link> prevents the click and starts its request in its handler)
  p.timers.verify = setTimeout(() => verifyLink(false), 0);
}

/** Listens for link clicks (capture phase, never stops or changes the event). Call once. */
export function installNavFeedback() {
  const w = window as unknown as { __evgNavFeedback?: boolean };
  if (w.__evgNavFeedback) return;
  w.__evgNavFeedback = true;
  addEventListener("click", (e: MouseEvent) => {
    try {
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a) return;
      const info: LinkInfo = { href: a.href, target: a.target, download: a.hasAttribute("download"), optedOut: !!a.closest(`[${OPT_OUT_ATTR}]`) };
      if (linkNavigates(e, info, location.href)) markLink(a, e);
    } catch { /* feedback must never break a click */ }
  }, true);
  addEventListener("popstate", () => navEnd("popstate"));
  // coming back to a page kept in the browser's memory (back button after a full page load): nothing is pending
  addEventListener("pageshow", (e: PageTransitionEvent) => { if (e.persisted) navEnd("popstate"); });
}
