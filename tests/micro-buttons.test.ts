// Button feedback (components/ui/ButtonFeedback.ts): which button a request belongs to, and what the button shows
// when its requests end. Pure logic only (no DOM in the test runner).
import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyResult, outcomeOf, isMutating, isAbortError, tieKind, isNavigationRequest, spinnerPlacement, shouldRelease, dialogFromPress,
  SETTLE_MS, PRESSABLE, OPT_OUT_ATTR,
} from "@/components/ui/ButtonFeedback";

test("results: 2xx/3xx and opaque redirects are fine, 4xx/5xx and network failures are not, aborts are neither", () => {
  assert.equal(classifyResult({ method: "POST", status: 200 }), "ok");
  assert.equal(classifyResult({ method: "POST", status: 204 }), "ok");
  assert.equal(classifyResult({ method: "POST", status: 302 }), "ok");
  assert.equal(classifyResult({ method: "POST", status: 0, type: "opaqueredirect" }), "ok");
  assert.equal(classifyResult({ method: "POST", status: 400 }), "error");
  assert.equal(classifyResult({ method: "POST", status: 401 }), "error");
  assert.equal(classifyResult({ method: "POST", status: 500 }), "error");
  assert.equal(classifyResult({ method: "POST", status: 0 }), "error");
  assert.equal(classifyResult({ method: "POST", failed: true }), "error");
  assert.equal(classifyResult({ method: "POST", aborted: true }), "aborted");
});

test("outcome: a tick only when everything went fine and something was changed", () => {
  assert.equal(outcomeOf([]), "none");
  assert.equal(outcomeOf([{ method: "POST", status: 200 }]), "done");
  assert.equal(outcomeOf([{ method: "patch", status: 204 }, { method: "GET", status: 200 }]), "done");
  assert.equal(outcomeOf([{ method: "DELETE", status: 200 }]), "done");
  // reading only (a refresh, a tab that loads data): spinner while waiting, no tick
  assert.equal(outcomeOf([{ method: "GET", status: 200 }]), "none");
  assert.equal(outcomeOf([{ method: "HEAD", status: 200 }]), "none");
  // any failure wins, also a failed read
  assert.equal(outcomeOf([{ method: "POST", status: 200 }, { method: "GET", status: 500 }]), "failed");
  assert.equal(outcomeOf([{ method: "GET", status: 404 }]), "failed");
  assert.equal(outcomeOf([{ method: "POST", failed: true }]), "failed");
  // the page cancelled it: nothing to report
  assert.equal(outcomeOf([{ method: "POST", aborted: true }]), "none");
  assert.equal(outcomeOf([{ method: "POST", aborted: true }, { method: "POST", status: 201 }]), "done");
});

test("methods and abort errors", () => {
  assert.equal(isMutating("GET"), false);
  assert.equal(isMutating("options"), false);
  assert.equal(isMutating("POST"), true);
  assert.equal(isMutating("put"), true);
  assert.equal(isMutating(""), false);
  assert.equal(isAbortError({ name: "AbortError" }), true);
  assert.equal(isAbortError(new TypeError("Failed to fetch")), false);
  assert.equal(isAbortError(undefined), false);
  assert.equal(isAbortError("AbortError"), false);
});

test("tie: a request belongs to the button pressed within the intent window, or follows on from one that just ended", () => {
  const base = { intentMs: 1500, settlingSince: null };
  assert.equal(tieKind({ ...base, now: 1000, pressAt: 990 }), "press");
  assert.equal(tieKind({ ...base, now: 2489, pressAt: 990 }), "press");
  assert.equal(tieKind({ ...base, now: 2490, pressAt: 990 }), null); // too late: something the page did by itself
  assert.equal(tieKind({ ...base, now: 1000, pressAt: null }), null); // nothing pressed (or a click on no button)
  assert.equal(tieKind({ ...base, now: 900, pressAt: 990 }), null); // started before the press
  // follow-on: save, then reload the list — joins the button that is settling
  assert.equal(tieKind({ intentMs: 1500, now: 5000, pressAt: 1000, settlingSince: 5000 - SETTLE_MS + 1 }), "settling");
  assert.equal(tieKind({ intentMs: 1500, now: 5000, pressAt: 1000, settlingSince: 5000 - SETTLE_MS }), null);
  // a fresh press wins over a settling button
  assert.equal(tieKind({ intentMs: 1500, now: 5000, pressAt: 4990, settlingSince: 4990 }), "press");
});

test("page navigations are left to the top bar; server actions are a button's own request", () => {
  const h = (o: Record<string, string>) => (n: string) => o[n] ?? null;
  assert.equal(isNavigationRequest(h({ rsc: "1" })), true);
  assert.equal(isNavigationRequest(h({ rsc: "1", "next-action": "abc" })), false);
  assert.equal(isNavigationRequest(h({ "next-action": "abc" })), false);
  assert.equal(isNavigationRequest(h({ "content-type": "application/json" })), false);
});

test("spinner placement keeps the width: in the right padding of wide buttons, over the icon of small ones", () => {
  // .btn: px-4 = 16px padding
  const wide = spinnerPlacement({ tag: "BUTTON", width: 120, height: 40, paddingRight: 16 });
  assert.equal(wide.mode, "end");
  assert.ok(wide.size >= 8 && wide.size <= 12);
  assert.ok(wide.offset + wide.size <= 16, "fits inside the padding");
  assert.ok(wide.offset >= 2);
  const tight = spinnerPlacement({ tag: "button", width: 100, height: 32, paddingRight: 12 });
  assert.equal(tight.mode, "end");
  assert.ok(tight.offset + tight.size <= 12);
  // little padding or a small icon button: centred
  assert.equal(spinnerPlacement({ tag: "BUTTON", width: 100, height: 32, paddingRight: 8 }).mode, "center");
  const icon = spinnerPlacement({ tag: "BUTTON", width: 32, height: 32, paddingRight: 6 });
  assert.equal(icon.mode, "center");
  assert.ok(icon.size >= 10 && icon.size <= 16);
  assert.equal(spinnerPlacement({ tag: "A", width: 200, height: 44, paddingRight: 20 }).mode, "end");
  // inputs cannot hold a spinner: dim + rings only
  assert.equal(spinnerPlacement({ tag: "INPUT", width: 120, height: 40, paddingRight: 16 }).mode, "none");
});

test("a busy button the page turned into another enabled action (e.g. Stop) can be pressed again", () => {
  assert.equal(shouldRelease({ labelBefore: "Generate", labelNow: "Stop", disabled: false }), true);
  assert.equal(shouldRelease({ labelBefore: "Save", labelNow: "Saving…", disabled: true }), false);
  assert.equal(shouldRelease({ labelBefore: "Save", labelNow: " Save ", disabled: false }), false);
});

test("pressable elements and the opt-out attribute", () => {
  for (const sel of ["button", 'input[type="submit"]', "a.btn-primary", "a.btn-secondary", "a.btn-ghost", "a.btn-sun"]) {
    assert.ok(PRESSABLE.split(",").map((s) => s.trim()).includes(sel), sel);
  }
  assert.equal(OPT_OUT_ATTR, "data-no-feedback");
});

test("a confirm()/prompt() opened by a press keeps the request with that button, however long the answer took", () => {
  // opened right after the press: the "yes" renews the press (the dialog itself may stay open for many seconds)
  assert.equal(dialogFromPress({ openedAt: 1040, pressAt: 1000, intentMs: 1500 }), true);
  // a dialog that pops up long after the last press, or with no press at all, does not tie anything to a button
  assert.equal(dialogFromPress({ openedAt: 9000, pressAt: 1000, intentMs: 1500 }), false);
  assert.equal(dialogFromPress({ openedAt: 1040, pressAt: null, intentMs: 1500 }), false);
  assert.equal(dialogFromPress({ openedAt: 900, pressAt: 1000, intentMs: 1500 }), false);
});
