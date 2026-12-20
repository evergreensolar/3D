import test from "node:test";
import assert from "node:assert/strict";
import { createToastStore, DEFAULT_MS, EMPTY_TOASTS, EXIT_MS, MAX_TOASTS, nextWake, reduceToasts, type ToastAction, type ToastClock, type ToastEffect, type ToastState } from "@/components/ui/toast-store";

function run(actions: ToastAction[], start: ToastState = EMPTY_TOASTS) {
  let state = start;
  const effects: ToastEffect[] = [];
  for (const a of actions) { const r = reduceToasts(state, a); state = r.state; effects.push(...r.effects); }
  return { state, effects };
}
const open = (s: ToastState) => s.items.filter((t) => t.closingAt == null);

test("toast: add uses the default time per kind and expires on time", () => {
  const { state } = run([{ type: "add", id: 1, kind: "success", message: "Saved", now: 0 }]);
  assert.equal(state.items[0].deadline, DEFAULT_MS.success);
  assert.equal(nextWake(state), DEFAULT_MS.success);
  const early = run([{ type: "tick", now: DEFAULT_MS.success - 1 }], state).state;
  assert.equal(open(early).length, 1);
  const late = run([{ type: "tick", now: DEFAULT_MS.success }], state).state;
  assert.equal(open(late).length, 0);
  assert.equal(late.items[0].outcome, "expired");
  // stays for the exit animation, then goes
  assert.equal(nextWake(late), DEFAULT_MS.success + EXIT_MS);
  assert.equal(run([{ type: "tick", now: DEFAULT_MS.success + EXIT_MS }], late).state.items.length, 0);
});

test("toast: at most 3 on screen — the oldest plain note goes first, undo notes are kept", () => {
  const { state, effects } = run([
    { type: "add", id: 1, kind: "undo", message: "Slot removed", now: 0 },
    { type: "add", id: 2, kind: "success", message: "Saved", now: 1 },
    { type: "add", id: 3, kind: "info", message: "Hi", now: 2 },
    { type: "add", id: 4, kind: "error", message: "Oops", now: 3 },
  ]);
  assert.equal(open(state).length, MAX_TOASTS);
  assert.deepEqual(open(state).map((t) => t.id), [1, 3, 4]);
  assert.deepEqual(effects, []); // the undo note was not sent early
});

test("toast: four undo notes — the oldest is pushed off and sent (committed), once", () => {
  const { state, effects } = run([1, 2, 3, 4].map((id) => ({ type: "add" as const, id, kind: "undo" as const, message: `Row ${id} deleted`, now: id })));
  assert.deepEqual(open(state).map((t) => t.id), [2, 3, 4]);
  assert.deepEqual(effects, [{ type: "commit", id: 1 }]);
  // undo on the pushed-off one does nothing more
  assert.deepEqual(run([{ type: "undo", id: 1, now: 10 }], state).effects, []);
});

test("toast: undo gives exactly one undo, never a commit after it", () => {
  const { effects, state } = run([
    { type: "add", id: 1, kind: "undo", message: "Leave removed", ms: 6000, now: 0 },
    { type: "undo", id: 1, now: 1000 },
    { type: "undo", id: 1, now: 1100 },
    { type: "tick", now: 7000 },
    { type: "dismiss", id: 1, now: 7001 },
    { type: "flush", now: 7002 },
  ]);
  assert.deepEqual(effects, [{ type: "undo", id: 1 }]);
  assert.equal(state.items.length, 0);
});

test("toast: time running out commits once; a later undo or page leave does nothing", () => {
  const { effects } = run([
    { type: "add", id: 7, kind: "undo", message: "Object removed", ms: 6000, now: 0 },
    { type: "tick", now: 6000 },
    { type: "tick", now: 6010 },
    { type: "undo", id: 7, now: 6020 },
    { type: "flush", now: 6030 },
  ]);
  assert.deepEqual(effects, [{ type: "commit", id: 7 }]);
});

test("toast: leaving the page commits every pending undo, leaves plain notes alone", () => {
  const { effects, state } = run([
    { type: "add", id: 1, kind: "undo", message: "a", now: 0 },
    { type: "add", id: 2, kind: "success", message: "Saved", now: 0 },
    { type: "add", id: 3, kind: "undo", message: "b", now: 0 },
    { type: "flush", now: 100 },
    { type: "flush", now: 101 },
  ]);
  assert.deepEqual(effects, [{ type: "commit", id: 1 }, { type: "commit", id: 3 }]);
  assert.deepEqual(open(state).map((t) => t.id), [2]);
});

test("toast: closing an undo note with the close action counts as commit", () => {
  const { effects } = run([{ type: "add", id: 1, kind: "undo", message: "x", now: 0 }, { type: "dismiss", id: 1, now: 5 }]);
  assert.deepEqual(effects, [{ type: "commit", id: 1 }]);
});

test("toast: pause keeps the time left; resume continues from there", () => {
  const s0 = run([{ type: "add", id: 1, kind: "undo", message: "x", ms: 6000, now: 0 }, { type: "pause", id: 1, now: 2000 }]).state;
  assert.equal(s0.items[0].deadline, null);
  assert.equal(s0.items[0].left, 4000);
  assert.equal(nextWake(s0), null);
  // nothing runs out while paused
  const s1 = run([{ type: "tick", now: 60_000 }], s0);
  assert.deepEqual(s1.effects, []);
  const s2 = run([{ type: "resume", id: 1, now: 60_000 }], s1.state).state;
  assert.equal(s2.items[0].deadline, 64_000);
});

test("toast: very short times are raised to 1 s; adding the same id twice is ignored", () => {
  const { state } = run([
    { type: "add", id: 1, kind: "info", message: "x", ms: 10, now: 0 },
    { type: "add", id: 1, kind: "info", message: "again", now: 0 },
  ]);
  assert.equal(state.items.length, 1);
  assert.equal(state.items[0].ms, 1000);
  assert.equal(state.items[0].message, "x");
});

test("toast: Bengali / Hindi text is kept as given", () => {
  const msg = "স্লট মুছে ফেলা হয়েছে · स्लॉट हटाया गया";
  const { state } = run([{ type: "add", id: 1, kind: "undo", message: msg, undoLabel: "ফেরত আনুন", now: 0 }]);
  assert.equal(state.items[0].message, msg);
  assert.equal(state.items[0].undoLabel, "ফেরত আনুন");
});

/** A clock the test moves by hand. */
function fakeClock() {
  let t = 0;
  let timers: { at: number; f: () => void; id: number }[] = [];
  let seq = 0;
  const clock: ToastClock = {
    now: () => t,
    setTimeout: (f, ms) => { const id = ++seq; timers.push({ at: t + ms, f, id }); return id; },
    clearTimeout: (h) => { timers = timers.filter((x) => x.id !== h); },
  };
  const advance = (ms: number) => {
    const end = t + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const next = timers[0];
      if (!next || next.at > end) break;
      timers.shift(); t = next.at; next.f();
    }
    t = end;
  };
  return { clock, advance };
}

test("toast store: onCommit runs once when the time runs out, with leaving=false", () => {
  const { clock, advance } = fakeClock();
  const s = createToastStore(clock);
  const calls: string[] = [];
  s.undo("Row deleted", { onUndo: () => calls.push("undo"), onCommit: (i) => { calls.push(`commit:${i.leaving}`); } });
  advance(5000);
  assert.deepEqual(calls, []);
  advance(2000);
  assert.deepEqual(calls, ["commit:false"]);
  s.dispatch({ type: "flush" });
  advance(10_000);
  assert.deepEqual(calls, ["commit:false"]);
  assert.equal(s.getState().items.length, 0); // removed after the exit animation
});

test("toast store: Undo runs onUndo and the request is never sent", () => {
  const { clock, advance } = fakeClock();
  const s = createToastStore(clock);
  const calls: string[] = [];
  const id = s.undo("Row deleted", { onUndo: () => calls.push("undo"), onCommit: () => { calls.push("commit"); } });
  advance(1000);
  s.dispatch({ type: "undo", id });
  advance(20_000);
  s.dispatch({ type: "flush" });
  assert.deepEqual(calls, ["undo"]);
});

test("toast store: leaving the page sends pending deletes with leaving=true; listeners hear changes", () => {
  const { clock } = fakeClock();
  const s = createToastStore(clock);
  let heard = 0;
  const off = s.subscribe(() => heard++);
  const calls: string[] = [];
  s.undo("a", { onCommit: (i) => { calls.push(`a:${i.leaving}`); } });
  s.undo("b", { onCommit: (i) => { calls.push(`b:${i.leaving}`); } });
  s.dispatch({ type: "flush" });
  assert.deepEqual(calls, ["a:true", "b:true"]);
  assert.ok(heard >= 3);
  off();
});

test("toast store: a failing onCommit is reported, not thrown", async () => {
  const { clock, advance } = fakeClock();
  const errors: unknown[] = [];
  const s = createToastStore(clock, (e) => errors.push(e));
  s.undo("x", { onCommit: () => Promise.reject(new Error("offline")) });
  s.undo("y", { onCommit: () => { throw new Error("boom"); } });
  advance(7000);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(errors.length, 2);
});
