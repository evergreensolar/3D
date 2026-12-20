// Navigation feedback (components/ui/NavFeedback.ts): which clicks count as opening a page, which request is a
// navigation, where a pending link's spinner goes, when it is let go, and which button a navigation belongs to.
// Pure logic only (no DOM in the test runner).
import test from "node:test";
import assert from "node:assert/strict";
import {
  pageKey, linkNavigates, rscKind, navEvidence, pendingCheck, barDelayMs, navPlacement, navTieKind, linkOwnsNavigation,
  pickHost, NAV_RESET_MS, BAR_AFTER_MS, type ClickInfo,
} from "@/components/ui/NavFeedback";
import { NAV_FOLLOW_MS } from "@/components/ui/ButtonFeedback";

const here = "https://portal.test/team/projects?status=OPEN";
const click: ClickInfo = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false };

test("page key: path + query, without Next.js's _rsc value or the #hash", () => {
  assert.equal(pageKey("https://portal.test/team/library?tab=kits&_rsc=1x2y"), "/team/library?tab=kits");
  assert.equal(pageKey("/team/library?_rsc=abc"), "/team/library");
  assert.equal(pageKey("/team#top"), "/team");
  assert.equal(pageKey("/team/calendar?view=day&week=0", "https://portal.test/x"), "/team/calendar?view=day&week=0");
});

test("a plain left click on a same-site link to another page (or another ?query) opens a page", () => {
  assert.equal(linkNavigates(click, { href: "https://portal.test/team/quotes" }, here), true);
  assert.equal(linkNavigates(click, { href: "/team/projects?status=SENT_TO_CUSTOMER" }, here), true); // only the query changes
  assert.equal(linkNavigates(click, { href: "/team/projects", target: "_self" }, here), true);
});

test("clicks that do not open a page here are left alone", () => {
  const link = { href: "/team/quotes" };
  // new tab / window, other buttons, already handled
  for (const k of ["metaKey", "ctrlKey", "shiftKey", "altKey"] as const) assert.equal(linkNavigates({ ...click, [k]: true }, link, here), false, k);
  assert.equal(linkNavigates({ ...click, button: 1 }, link, here), false);
  assert.equal(linkNavigates({ ...click, defaultPrevented: true }, link, here), false);
  // not a link, opted out, another tab, a download
  assert.equal(linkNavigates(click, null, here), false);
  assert.equal(linkNavigates(click, { ...link, optedOut: true }, here), false);
  assert.equal(linkNavigates(click, { ...link, target: "_blank" }, here), false);
  assert.equal(linkNavigates(click, { ...link, download: true }, here), false);
  // other sites, mail / phone links
  assert.equal(linkNavigates(click, { href: "https://example.com/team" }, here), false);
  assert.equal(linkNavigates(click, { href: "mailto:someone@example.com" }, here), false);
  assert.equal(linkNavigates(click, { href: "tel:+910000000000" }, here), false);
  // the same page, or only a jump on it
  assert.equal(linkNavigates(click, { href: "/team/projects?status=OPEN" }, here), false);
  assert.equal(linkNavigates(click, { href: "/team/projects?status=OPEN#list" }, here), false);
  // files and API addresses download instead of opening a page
  assert.equal(linkNavigates(click, { href: "/api/team/projects/abc/report" }, here), false);
  assert.equal(linkNavigates(click, { href: "/files/brochure.pdf" }, here), false);
});

test("RSC requests: navigation, refresh, prefetch, server action", () => {
  const base = { rsc: true, action: false, prefetchHeader: false, priority: "high", here: "https://portal.test/team/projects" };
  // router.push / a <Link>: asks for a page that is not the one shown
  assert.equal(rscKind({ ...base, target: "https://portal.test/team/projects/abc?_rsc=1" }), "navigate");
  assert.equal(rscKind({ ...base, here: "https://portal.test/team/library?tab=kits", target: "https://portal.test/team/library?tab=panels&_rsc=9" }), "navigate");
  // router.refresh / the rest of the page already shown
  assert.equal(rscKind({ ...base, priority: "auto", target: "https://portal.test/team/projects?_rsc=2" }), "refresh");
  // prefetches: header (auto) or low priority (full)
  assert.equal(rscKind({ ...base, prefetchHeader: true, target: "https://portal.test/team/quotes?_rsc=3" }), "prefetch");
  assert.equal(rscKind({ ...base, priority: "low", target: "https://portal.test/team/quotes?_rsc=3" }), "prefetch");
  // server actions and plain requests
  assert.equal(rscKind({ ...base, action: true, target: "https://portal.test/team/quotes" }), "action");
  assert.equal(rscKind({ ...base, rsc: false, target: "https://portal.test/api/team/projects" }), "none");
});

test("a clicked link is on its way when the browser follows it, or a page request shows the router does", () => {
  assert.equal(navEvidence({ defaultPrevented: false, requestSinceClick: false, targetLoading: false, final: false }), "native");
  // Next.js <Link> prevents the click and starts a page request (or one for that page is already loading)
  assert.equal(navEvidence({ defaultPrevented: true, requestSinceClick: true, targetLoading: false, final: false }), "router");
  assert.equal(navEvidence({ defaultPrevented: true, requestSinceClick: false, targetLoading: true, final: false }), "router");
  // nothing yet: look again; still nothing: the page handled the click itself
  assert.equal(navEvidence({ defaultPrevented: true, requestSinceClick: false, targetLoading: false, final: false }), "wait");
  assert.equal(navEvidence({ defaultPrevented: true, requestSinceClick: false, targetLoading: false, final: true }), "no");
});

test("a pending link is let go when it leaves the page or after the safety reset", () => {
  assert.equal(pendingCheck({ now: 1000, since: 0, connected: true }), "keep");
  assert.equal(pendingCheck({ now: 1000, since: 0, connected: false }), "gone");
  assert.equal(pendingCheck({ now: NAV_RESET_MS - 1, since: 0, connected: true }), "keep");
  assert.equal(pendingCheck({ now: NAV_RESET_MS, since: 0, connected: true }), "timeout");
  assert.equal(NAV_RESET_MS, 20_000);
});

test("the top bar starts at once for a navigation, after a short wait for a plain request", () => {
  assert.equal(barDelayMs(true), 0);
  assert.equal(barDelayMs(false), BAR_AFTER_MS);
  assert.equal(BAR_AFTER_MS, 120);
});

test("spinner placement on links keeps the size: corner of cards, right padding of nav items, over small icons", () => {
  const block = { tag: "A", display: "flex", canHold: true };
  // a big card: top-right corner
  assert.deepEqual(navPlacement({ ...block, width: 320, height: 140, paddingRight: 20 }).mode, "corner");
  // a nav pill / sidebar link / menu row: in its right padding, inside it
  const pill = navPlacement({ ...block, display: "inline-flex", width: 110, height: 36, paddingRight: 14 });
  assert.equal(pill.mode, "end");
  assert.ok(pill.offset + pill.size <= 14, "fits inside the padding");
  const row = navPlacement({ ...block, display: "block", width: 260, height: 44, paddingRight: 12 });
  assert.equal(row.mode, "end");
  // a short nav item ("AI", 62 px wide): still in its right padding
  const short = navPlacement({ ...block, display: "inline-flex", width: 62, height: 36, paddingRight: 14 });
  assert.equal(short.mode, "end");
  assert.ok(short.offset + short.size <= 14, "fits inside the padding");
  // a small icon link: over the icon
  assert.equal(navPlacement({ ...block, width: 36, height: 36, paddingRight: 8 }).mode, "center");
  // text links in a sentence, links without padding, links that cannot hold one: dim only
  assert.equal(navPlacement({ ...block, display: "inline", width: 80, height: 18, paddingRight: 0 }).mode, "none");
  assert.equal(navPlacement({ ...block, width: 140, height: 24, paddingRight: 0 }).mode, "none");
  assert.equal(navPlacement({ ...block, canHold: false, width: 320, height: 140, paddingRight: 20 }).mode, "none");
  assert.equal(navPlacement({ ...block, display: "contents", width: 0, height: 0, paddingRight: 0 }).mode, "none");
});

test("a navigation (router.push) belongs to the button pressed just before, or to the one whose save just ended", () => {
  const base = { intentMs: 1500, followMs: NAV_FOLLOW_MS };
  assert.equal(navTieKind({ ...base, now: 1200, pressAt: 1000, lastEnd: null }), "press");
  // save took 3 s, then the page opens: the button whose request just ended (it may already show its tick)
  assert.equal(navTieKind({ ...base, now: 4300, pressAt: 1000, lastEnd: 4100 }), "follow");
  assert.equal(navTieKind({ ...base, now: 4100 + NAV_FOLLOW_MS, pressAt: 1000, lastEnd: 4100 }), null);
  // a navigation the page started by itself, long after any press
  assert.equal(navTieKind({ ...base, now: 9000, pressAt: 1000, lastEnd: 2000 }), null);
  assert.equal(navTieKind({ ...base, now: 900, pressAt: 1000, lastEnd: null }), null);
});

test("a link clicked after the last button press owns the navigation (the button is left alone)", () => {
  assert.equal(linkOwnsNavigation({ linkAt: 1000, pressAt: null }), true);
  assert.equal(linkOwnsNavigation({ linkAt: 1000, pressAt: 990 }), true); // a.btn link: pressed, then clicked
  assert.equal(linkOwnsNavigation({ linkAt: 1000, pressAt: 2000 }), false); // a button pressed after the link
  assert.equal(linkOwnsNavigation({ linkAt: null, pressAt: 2000 }), false);
});

test("an inline link wrapped round one block (a card) shows the spinner on that block", () => {
  assert.equal(pickHost({ display: "inline", children: 1, hasText: false, childDisplay: "block" }), "child");
  assert.equal(pickHost({ display: "inline", children: 1, hasText: false, childDisplay: "flex" }), "child");
  // a block link, a text link, a link with text next to its child, or an inline child: the link itself
  assert.equal(pickHost({ display: "block", children: 1, hasText: false, childDisplay: "block" }), "self");
  assert.equal(pickHost({ display: "inline", children: 0, hasText: true }), "self");
  assert.equal(pickHost({ display: "inline", children: 1, hasText: true, childDisplay: "block" }), "self");
  assert.equal(pickHost({ display: "inline", children: 1, hasText: false, childDisplay: "inline" }), "self");
  assert.equal(pickHost({ display: "inline", children: 2, hasText: false, childDisplay: "block" }), "self");
});
