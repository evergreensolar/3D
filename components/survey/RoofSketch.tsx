"use client";
// Roof sketch for the site engineer's phone (prototype of docs/mobile-survey/PLAN.md section 5).
// The finger only chooses; the numbers make the shape: joystick for the direction, keypad for the length.
// Saved in this phone's browser only (localStorage): nothing is sent to the server yet.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as R from "@/lib/survey/roof-sketch";
import { fmtLen, parseLen } from "@/lib/design/units";
import { LangSwitch, useLang, useT } from "./lang";
import GuidedMeasure from "./GuidedMeasure";

type T = (bn: string, en: string) => string;

type U = "m" | "ft";
type Mode =
  | { k: "draw" }
  | { k: "len"; edge: number; from?: "free" }
  | { k: "angle"; corner: number }
  | { k: "close" }
  | { k: "link"; kind: R.LinkKind; a?: number; b?: number }
  | { k: "free" }
  | { k: "obstacle" }
  | { k: "north" }
  | { k: "done" };

const KEY = "evg.roofSketch.v1";
const OB_LABEL: Record<R.ObstacleKind, [string, string]> = {
  STAIR: ["সিঁড়িঘর", "Stair room"], TANK: ["জলের ট্যাঙ্ক", "Water tank"], PILLAR: ["পিলার", "Pillar"], VENT: ["ভেন্ট", "Vent"], SKYLIGHT: ["স্কাইলাইট", "Skylight"],
  NEIGHBOUR: ["পাশের দেওয়াল", "Neighbour wall"], TREE: ["গাছ", "Tree"], BOX: ["বাক্স", "Box"], OTHER: ["অন্য", "Other"],
};
const obName = (t: T, k: R.ObstacleKind) => t(OB_LABEL[k][0], OB_LABEL[k][1]);
const OB_SIZE: Record<R.ObstacleKind, [number, number, number]> = {
  STAIR: [3, 3, 2.4], TANK: [1.5, 1.5, 1.8], PILLAR: [0.3, 0.3, 1], VENT: [0.3, 0.3, 0.6], SKYLIGHT: [1, 1, 0.3], NEIGHBOUR: [4, 0.25, 3], TREE: [3, 3, 6], BOX: [0.6, 0.6, 0.6], OTHER: [1, 1, 1],
};
const LINK_LABEL: Record<R.LinkKind, [string, string]> = { connect: ["যোগ", "Connect"], diagonal: ["কর্ণ (মাপ)", "Diagonal (measured)"], ridge: ["রিজ", "Ridge"] };

const buzz = () => { try { navigator.vibrate?.(8); } catch { /* not on this phone */ } };
const L = (i: number) => R.letter(i);

function load(): R.RoofSketch {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "null");
    if (v && v.v === 1 && Array.isArray(v.legs) && Array.isArray(v.links) && Array.isArray(v.obstacles) && Array.isArray(v.start)) return v;
  } catch { /* fresh start */ }
  return R.emptyRoof();
}

export default function RoofSketch({ who, initial, onChange, onBack, backHref = "/", guideKey = "trial", saveTapePhoto }: {
  who: string; initial?: R.RoofSketch; onChange?: (s: R.RoofSketch) => void; onBack?: () => void; backHref?: string;
  /** Where the guided measuring keeps its place (the survey's id). */
  guideKey?: string;
  /** Keep the tape photo of wall k with the survey (null removes it); returns the file slot. */
  saveTapePhoto?: (k: number, blob: Blob | null) => Promise<string | null>;
}) {
  const [sk, setSk] = useState<R.RoofSketch>(R.emptyRoof);
  const [hist, setHist] = useState<R.RoofSketch[]>([]);
  const [ready, setReady] = useState(false);
  const [units, setUnits] = useState<U>("m");
  const [mode, setMode] = useState<Mode>({ k: "draw" });
  const [turn, setTurn] = useState(0); // first leg: heading; later: turn from the last line
  const [entry, setEntry] = useState("");
  const [angleTyping, setAngleTyping] = useState(false);
  const [note, setNote] = useState<{ text: string; tone: "ok" | "warn" | "info" } | null>(null);
  const [cursor, setCursor] = useState<R.Pt>([0, 0]);
  const [obKind, setObKind] = useState<R.ObstacleKind>("TANK");
  const [obSize, setObSize] = useState<[string, string, string]>(["1.5", "1.5", "1.8"]);
  const [selOb, setSelOb] = useState<string | null>(null);
  const [showOut, setShowOut] = useState(false);
  const [guide, setGuide] = useState(false);
  const t = useT();
  const lang = useLang();
  useEffect(() => { setNote(null); }, [lang]); // a hint already on screen was written in the other language

  useEffect(() => {
    const s = initial ?? load();
    setSk(s);
    try { const u = localStorage.getItem(KEY + ".units"); if (u === "ft" || u === "m") setUnits(u); } catch { /* ignore */ }
    if (s.closed) setMode({ k: "done" });
    else if (R.nextUnmeasured(s) != null) setMode({ k: "len", edge: R.nextUnmeasured(s)!, from: "free" });
    setReady(true);
  }, []);
  const changed = useRef(onChange); changed.current = onChange;
  useEffect(() => {
    if (!ready) return;
    if (changed.current) changed.current(sk);
    else try { localStorage.setItem(KEY, JSON.stringify(sk)); } catch { /* full */ }
  }, [sk, ready]);
  useEffect(() => { if (ready) try { localStorage.setItem(KEY + ".units", units); } catch { /* full */ } }, [units, ready]);

  const say = useCallback((text: string, tone: "ok" | "warn" | "info" = "info") => setNote({ text, tone }), []);
  const commit = useCallback((next: R.RoofSketch) => {
    setSk((cur) => { if (next !== cur) setHist((h) => [...h.slice(-80), cur]); return next; });
  }, []);

  const pts = useMemo(() => R.points(sk), [sk]);
  const n = pts.length;
  const edges = useMemo(() => R.edges(sk), [sk]);
  const clo = useMemo(() => R.closure(sk), [sk]);
  const est = useMemo(() => (sk.closed ? R.estimatePanels(sk) : null), [sk]);
  const first = sk.legs.length === 0;
  const fmt = (m: number) => fmtLen(m, units);
  const entryM = entry ? parseLen(entry, units) : null;

  // ---------------------------------------------------------- actions
  const undo = () => {
    setHist((h) => {
      if (!h.length) return h;
      const prev = h[h.length - 1];
      setSk(prev);
      setMode(prev.closed ? { k: "done" } : { k: "draw" });
      setEntry(""); setNote(null);
      return h.slice(0, -1);
    });
  };

  const afterLength = (s: R.RoofSketch) => {
    const nu = R.nextUnmeasured(s);
    if (nu != null) { setMode({ k: "len", edge: nu, from: "free" }); return; }
    if (s.closed && s.closeLen == null) { setMode({ k: "close" }); return; }
    setMode(s.closed ? { k: "done" } : { k: "draw" });
  };

  /**
   * After a length or angle changed on a closed shape: when the measured last wall (or a measured line between two
   * corners) does not match the drawing, every wall keeps its length and the corners turn a little until it does.
   * That fit is its own step, so ↶ Undo gives the drawing back as it was.
   */
  const showClosure = (s: R.RoofSketch) => {
    const c = R.closure(s);
    if (!c) return;
    const n = R.points(s).length; // this sketch's corners (it may not be committed yet)
    const off = c.measured != null && (c.miss ?? 0) > 0.01;
    const linksOff = s.links.some((l) => l.measured && l.kind === "connect" && Math.abs(R.dist(R.points(s)[l.a], R.points(s)[l.b]) - l.measured) > 0.01);
    if (off || linksOff) {
      const f = R.fitCorners(s);
      if (f.ok) {
        commit(f.sketch);
        const list = f.changes.slice(0, 6).map((x) => `${L(x.corner)} ${round1(x.from)}°→${round1(x.to)}°`).join(", ") + (f.changes.length > 6 ? " …" : "");
        if (f.maxChange > 8) say(t(`মাপ মেলাতে কোণ অনেকটা বদলাতে হলো (সবচেয়ে বেশি ${round1(f.maxChange)}°): ${list}। কোনো দেওয়ালের মাপ ভুল হতে পারে, একবার দেখে নিন। ↶ ফেরাও দিলে আগের মতো।`, `To fit, corners had to turn a lot (up to ${round1(f.maxChange)}°): ${list}. A wall may be mismeasured: check it. ↶ Undo puts it back.`), "warn");
        else say(t(`দেওয়ালের মাপ একই রেখে কোণ মিলিয়ে দেওয়া হলো ✓ ${list}। ↶ ফেরাও দিলে আগের মতো।`, `Corners adjusted, every wall keeps its length ✓ ${list}. ↶ Undo puts it back.`), "ok");
        return;
      }
      if (f.why === "impossible") { say(t(`এই মাপে আকার বন্ধ হয় না: ${L(n - 1)}–A ${fmt(c.measured ?? c.computed)}, কিন্তু বাকি দেওয়াল দিয়ে তা হয় না। কোনো দেওয়ালের মাপ ভুল: মাপ আবার দেখুন।`, `These lengths cannot close: ${L(n - 1)}–A ${fmt(c.measured ?? c.computed)} cannot be reached with the other walls. A wall is mismeasured: check the lengths.`), "warn"); return; }
      if (f.why === "crossing") { const d = R.nextDiagonal(s); say(t(`কোণ মেলাতে গেলে দেওয়াল কাটাকাটি করছে।${d ? ` কর্ণ ${L(d[0])}–${L(d[1])} মেপে দিন।` : " মাপ আবার দেখুন।"}`, `Fitting the corners makes walls cross.${d ? ` Measure diagonal ${L(d[0])}–${L(d[1])}.` : " Check the lengths."}`), "warn"); return; }
      // every corner was typed by hand: nothing left to turn
      const d = R.nextDiagonal(s);
      say(t(`মিলছে না: ${L(n - 1)}–A মাপ ${fmt(c.measured ?? 0)}, নকশায় ${fmt(c.computed)}। সব কোণ হাতে লেখা, তাই নিজে থেকে মেলানো গেল না।${d ? ` কর্ণ ${L(d[0])}–${L(d[1])} মেপে দিন।` : ""}`, `Does not fit: ${L(n - 1)}–A measured ${fmt(c.measured ?? 0)}, drawing ${fmt(c.computed)}. Every corner was typed, so nothing could turn.${d ? ` Measure diagonal ${L(d[0])}–${L(d[1])}.` : ""}`), "warn");
      return;
    }
    if (c.ok === true && c.measured != null) say(t(`মিলে গেছে ✓ ${L(n - 1)}–A মাপ ${fmt(c.measured)}`, `It fits ✓ ${L(n - 1)}–A measured ${fmt(c.measured)}`), "ok");
  };

  const next = () => {
    if (angleTyping && mode.k === "draw") {
      const v = parseFloat(entry);
      if (!Number.isFinite(v)) return say(t("কোণ লিখুন, যেমন 95", "Type the angle, e.g. 95"), "warn");
      if (first) setTurn(R.norm180(v));
      else if (v <= 0 || v > 180) return say(t("কোণ 1 থেকে 180-এর মধ্যে", "Angle must be 1 to 180"), "warn");
      else setTurn((t) => (t < 0 ? -1 : 1) * (180 - v));
      setAngleTyping(false); setEntry(""); buzz();
      return;
    }
    if (mode.k === "draw") {
      if (sk.closed) return;
      if (entryM == null || entryM <= 0) return say(t("দৈর্ঘ্য লিখুন", "Type the length"), "warn");
      const s = R.addLeg(sk, turn, entryM);
      commit(s); setEntry(""); buzz();
      if (s.closed) { setMode({ k: "done" }); showClosure(s); }
      else {
        setTurn(90); setNote(null);
        // the last wall came back near A but missed it on the drawing: offer to connect the ends
        const gap = R.endGap(s);
        if (gap != null && gap > 0.01 && gap < Math.max(1.5, entryM * 0.25)) say(t(`শেষ বিন্দু A-র কাছে এসেছে কিন্তু মেলেনি (${fmt(gap)} দূরে)। এটাই শেষ দেওয়াল হলে "⊕ প্রান্ত মেলাও" চাপুন: দেওয়ালের মাপ একই থাকবে, কোণগুলো একটু ঘুরে মিলে যাবে।`, `The end came back near A but missed it (${fmt(gap)} away). If this was the last wall, press "⊕ Connect ends": wall lengths stay, the corners turn a little so it meets.`), "info");
      }
      return;
    }
    if (mode.k === "len") {
      const isClose = mode.edge === sk.legs.length;
      if (entryM == null || entryM <= 0) {
        if (!isClose && sk.legs[mode.edge]?.measured) { setEntry(""); setMode(sk.closed ? { k: "done" } : { k: "draw" }); return; }
        return say(t("দৈর্ঘ্য লিখুন", "Type the length"), "warn");
      }
      const s = R.setLegLength(sk, mode.edge, entryM);
      commit(s); setEntry(""); buzz();
      if (isClose) { setMode({ k: "done" }); showClosure(s); return; }
      afterLength(s);
      if (s.closed && R.nextUnmeasured(s) == null && s.closeLen != null) showClosure(s);
      return;
    }
    if (mode.k === "angle") {
      const v = parseFloat(entry);
      if (!(v > 0 && v < 180)) return say(t("কোণ 1 থেকে 179-এর মধ্যে", "Angle must be 1 to 179"), "warn");
      const s = R.setCornerAngle(sk, mode.corner, v);
      commit(s); setEntry(""); buzz();
      setMode(s.closed ? { k: "done" } : { k: "draw" });
      if (s.closed) showClosure(s);
      return;
    }
    if (mode.k === "close") {
      const s = entryM && entryM > 0 ? { ...sk, closeLen: Math.round(entryM * 1000) / 1000 } : sk;
      commit(s); setEntry(""); setMode({ k: "done" });
      if (s.closeLen != null) showClosure(s); else say(t("শেষ দেওয়াল মাপা হয়নি: নকশা থেকে ধরা হল", "Last wall not measured: taken from the drawing"), "info");
      return;
    }
    if (mode.k === "link" && mode.kind === "connect") {
      if (mode.a == null || mode.b == null) return say(t("দুটো কোণা বাছুন", "Pick two corners"), "warn");
      if (entryM == null || entryM <= 0) return addPlainLink();
      const s = R.addLink(sk, mode.a, mode.b, "connect", entryM);
      if (s === sk) return say(t("এটা তো আগে থেকেই দেওয়াল", "That is already a wall"), "warn");
      commit(s); setEntry(""); buzz();
      setMode(s.closed ? { k: "done" } : { k: "draw" });
      if (s.closed) showClosure(s); else say(t(`${L(mode.a)}–${L(mode.b)} ${fmt(entryM)} যোগ হলো`, `${L(mode.a)}–${L(mode.b)} ${fmt(entryM)} added`), "ok");
      return;
    }
    if (mode.k === "link" && mode.kind === "diagonal") {
      if (mode.a == null || mode.b == null) return say(t("দুটো কোণা বাছুন", "Pick two corners"), "warn");
      if (entryM == null || entryM <= 0) return say(t(`কর্ণ ${L(mode.a)}–${L(mode.b)} কত লম্বা?`, `How long is diagonal ${L(mode.a)}–${L(mode.b)}?`), "warn");
      const withLink = R.addLink(sk, mode.a, mode.b, "diagonal", entryM);
      const r = R.solve(withLink);
      commit(r.sketch); setEntry(""); buzz();
      setMode(r.sketch.closed ? { k: "done" } : { k: "draw" });
      const c = R.closure(r.sketch);
      if (!r.failed.length && c && c.measured != null && (c.miss ?? 0) > 0.01) { showClosure(r.sketch); return; }
      if (r.failed.length) say(t(`${r.failed.join(", ")} এই মাপে মিলছে না (ত্রিভুজ হয় না)। মাপ আবার দেখুন।`, `${r.failed.join(", ")} cannot fit these lengths (no triangle). Check the measurements.`), "warn");
      else if (c?.ok === false) { const d = R.nextDiagonal(r.sketch); say(t(`${r.fixed.join(", ")} ঠিক করা হল। এখনও মিলছে না${d ? `: কর্ণ ${L(d[0])}–${L(d[1])} মাপুন` : ""}।`, `${r.fixed.join(", ")} fixed. Still does not fit${d ? `: measure diagonal ${L(d[0])}–${L(d[1])}` : ""}.`), "warn"); }
      else say(t(`${r.fixed.length ? `${r.fixed.join(", ")} কোণা ` : ""}মাপ দিয়ে ঠিক করা হল ✓`, `${r.fixed.length ? `Corner ${r.fixed.join(", ")} ` : "Shape "}set from the measurements ✓`), "ok");
    }
  };

  /** The loose end goes onto A: the last wall becomes the closing wall, the corners turn so it fits. */
  const connectEnds = () => {
    const s = R.connectEnds(sk);
    if (s === sk) return;
    commit(s); setEntry(""); buzz();
    setMode({ k: "done" });
    showClosure(s);
  };

  const doClose = () => {
    if (!R.canClose(sk)) return;
    const s = R.close(sk);
    commit(s); setEntry(""); buzz();
    setMode({ k: "close" });
    const c = R.closure(s)!;
    say(t(`শেষ দেওয়াল ${L(n - 1)}–A নকশায় ${fmt(c.computed)}। মেপে লিখুন (না মাপলে ↵)`, `Last wall ${L(n - 1)}–A is ${fmt(c.computed)} in the drawing. Measure it and type it (or ↵ to skip)`), "info");
  };

  const startLink = (kind: R.LinkKind) => {
    const d = kind === "diagonal" ? R.nextDiagonal(sk) : null;
    setMode({ k: "link", kind, a: d?.[0], b: d?.[1] }); setEntry(""); setNote(null);
  };
  const pickChip = (i: number) => {
    if (mode.k !== "link") return;
    buzz();
    if (mode.a == null || (mode.a != null && mode.b != null)) setMode({ ...mode, a: i, b: undefined });
    else if (i !== mode.a) setMode({ ...mode, b: i });
  };
  const addPlainLink = () => {
    if (mode.k !== "link" || mode.a == null || mode.b == null) return say(t("দুটো কোণা বাছুন", "Pick two corners"), "warn");
    const s = R.addLink(sk, mode.a, mode.b, mode.kind);
    if (s === sk) return say(t("এটা তো আগে থেকেই দেওয়াল", "That is already a wall"), "warn");
    commit(s); buzz();
    say(t(`${L(mode.a)}–${L(mode.b)} ${mode.kind === "ridge" ? "রিজ" : "যোগ"} হল: ${fmt(R.dist(pts[mode.a], pts[mode.b]))}`, `${L(mode.a)}–${L(mode.b)} ${mode.kind === "ridge" ? "ridge" : "link"} added: ${fmt(R.dist(pts[mode.a], pts[mode.b]))}`), "ok");
    setMode(s.closed ? { k: "done" } : { k: "draw" });
  };

  const tapEdge = (i: number) => {
    if (mode.k === "free" || mode.k === "obstacle") return;
    buzz(); setEntry(""); setAngleTyping(false);
    if (i === sk.legs.length && sk.closed) { setMode({ k: "close" }); say(t(`শেষ দেওয়াল ${L(n - 1)}–A: মাপ লিখুন`, `Last wall ${L(n - 1)}–A: type the length`), "info"); return; }
    setMode({ k: "len", edge: i }); setNote(null);
  };
  const tapCorner = (k: number) => {
    if (mode.k === "link") return pickChip(k);
    if (mode.k === "free" || mode.k === "obstacle") return;
    if (k >= 1 && k < sk.legs.length) { buzz(); setEntry(""); setMode({ k: "angle", corner: k }); setNote(null); }
    else say(t("এই কোণাটা বাকি মাপ থেকে আসে: পাশের দেওয়াল বা কর্ণের মাপ বদলান", "This corner comes from the other lengths: change a wall or a diagonal instead"), "info");
  };

  const clearAll = () => {
    if (!confirm(t("পুরো নকশা মুছে নতুন শুরু করবেন?", "Delete the whole sketch and start again?"))) return;
    commit(R.emptyRoof()); setMode({ k: "draw" }); setTurn(0); setEntry(""); setNote(null); setShowOut(false);
  };

  const startFree = () => {
    if (sk.legs.length && !confirm(t("হাতে আঁকলে এখনকার নকশা বদলে যাবে। চালিয়ে যাবেন?", "Drawing by hand replaces the current sketch. Continue?"))) return;
    setMode({ k: "free" }); setNote({ text: t("আঙুল দিয়ে ছাদের ধারটা এক টানে আঁকুন। সোজা হয়ে যাবে।", "Trace the roof edge with one finger in one stroke. It will be straightened."), tone: "info" });
  };
  const onStroke = (stroke: R.Pt[]) => {
    const s = R.straighten(stroke);
    if (!s || s.legs.length < 2) { say(t("আঁকাটা বোঝা গেল না, আবার টানুন", "Could not read the drawing, try again"), "warn"); return; }
    commit(s); buzz();
    setMode({ k: "len", edge: 0, from: "free" });
    say(t(`${s.legs.length + (s.closed ? 1 : 0)}টা দেওয়াল পাওয়া গেছে। এবার একে একে মাপ লিখুন।`, `Found ${s.legs.length + (s.closed ? 1 : 0)} walls. Now type each length.`), "ok");
  };

  const startObstacle = () => {
    if (sk.legs.length < 2) return say(t("আগে ছাদের ধার আঁকুন", "Draw the roof edge first"), "warn");
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    setCursor([Math.round(((Math.min(...xs) + Math.max(...xs)) / 2) * 10) / 10, Math.round(((Math.min(...ys) + Math.max(...ys)) / 2) * 10) / 10]);
    setMode({ k: "obstacle" }); setSelOb(null);
    setNote({ text: t("জয়স্টিক দিয়ে নকশা সরান, + চিহ্ন যেখানে বাধা সেখানে আনুন। বা দেওয়াল থেকে বাধার ধার পর্যন্ত ফাঁক মেপে লিখুন।", "Move the drawing with the joystick until the + is on the obstacle. Or measure the gap from a wall to the obstacle's edge and type it."), tone: "info" });
  };
  const placeObstacle = (at: R.Pt) => {
    const [w, l, h] = obSize.map((v) => parseLen(v, units));
    if (!(w && l && h && w > 0 && l > 0 && h > 0)) return say(t("মাপ (চওড়া × লম্বা × উঁচু) ঠিক লিখুন", "Type the size (width × length × height)"), "warn");
    commit(R.addObstacle(sk, { kind: obKind, x: at[0], y: at[1], w, l, h, round: obKind === "TANK" || obKind === "TREE" }));
    buzz(); say(t(`${obName(t, obKind)} বসানো হল`, `${obName(t, obKind)} placed`), "ok");
  };

  const obBox = useMemo((): [number, number, boolean] => {
    const [w, l] = obSize.map((v) => parseLen(v, units));
    return [w && w > 0 ? w : 1, l && l > 0 ? l : 1, obKind === "TANK" || obKind === "TREE"];
  }, [obSize, units, obKind]);

  // ---------------------------------------------------------- layout
  const ghost = useMemo(() => {
    if (mode.k !== "draw" || sk.closed) return null;
    const h = first ? turn : R.lastHeading(sk) + turn;
    const d = R.dirOf(h), last = pts[n - 1];
    const len = entryM && entryM > 0 ? entryM : null;
    return { a: last, b: [last[0] + d[0] * (len ?? 2), last[1] + d[1] * (len ?? 2)] as R.Pt, real: len != null };
  }, [mode.k, sk, turn, entryM, first, pts, n]);

  const keypadTarget = (() => {
    if (angleTyping && mode.k === "draw") return first ? t("দিক (ডিগ্রি)", "Direction (°)") : t("কোণ (ডিগ্রি)", "Angle (°)");
    switch (mode.k) {
      case "draw": return `${L(n - 1)}–${L(n)} ${t("দৈর্ঘ্য", "length")}`;
      case "len": return mode.edge === sk.legs.length ? `${L(n - 1)}–A ${t("দৈর্ঘ্য", "length")}` : `${L(mode.edge)}–${L(mode.edge + 1)} ${t("দৈর্ঘ্য", "length")}${mode.from === "free" ? ` (${mode.edge + 1}/${sk.legs.length})` : ""}`;
      case "angle": return t(`কোণ ${L(mode.corner)} (ডিগ্রি)`, `Angle ${L(mode.corner)} (°)`);
      case "close": return t(`শেষ দেওয়াল ${L(n - 1)}–A (মাপা)`, `Last wall ${L(n - 1)}–A (measured)`);
      case "link": return mode.a != null && mode.b != null ? (mode.kind === "connect" ? t(`যোগ ${L(mode.a)}–${L(mode.b)} (মাপ, না জানলে ↵)`, `Link ${L(mode.a)}–${L(mode.b)} (length, or ↵)`) : t(`কর্ণ ${L(mode.a)}–${L(mode.b)}`, `Diagonal ${L(mode.a)}–${L(mode.b)}`)) : t("দুটো কোণা বাছুন", "Pick two corners");
      default: return "";
    }
  })();
  const keypadDegrees = (angleTyping && mode.k === "draw") || mode.k === "angle";
  const highlight: [number, number] | null = mode.k === "len" ? (mode.edge === sk.legs.length ? [n - 1, 0] : [mode.edge, mode.edge + 1]) : mode.k === "close" ? [n - 1, 0] : null;

  if (!ready) return <div className="grid h-dvh place-items-center text-muted">{t("লোড হচ্ছে…", "Loading…")}</div>;

  const showPad = ["draw", "len", "angle", "close"].includes(mode.k) || (mode.k === "link" && mode.kind !== "ridge");

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-canvas text-ink" style={{ paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)" }}>
      <header className="flex items-center gap-2 border-b border-slate-200 bg-white px-3 py-2">
        {onBack ? <button onClick={onBack} className="rounded-lg bg-slate-100 px-2.5 py-1 text-sm font-semibold" aria-label={t("ফর্মে ফিরে যান", "Back to the form")}>‹ {t("ফর্ম", "Form")}</button>
          : <a href={backHref} className="rounded-lg px-2 py-1 text-lg" aria-label={t("ফিরে যান", "Back")}>‹</a>}
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-bold">{t("ছাদের নকশা", "Roof sketch")} <span className="rounded bg-sun-100 px-1 text-[10px] font-semibold text-sun-600">{t("পরীক্ষা", "Trial")}</span></div>
          <div className="truncate text-[11px] text-muted">{who}</div>
        </div>
        <LangSwitch compact />
        <div role="group" aria-label={t("একক", "Units")} className="flex shrink-0 overflow-hidden rounded-lg border border-slate-300 text-xs font-semibold">
          {(["m", "ft"] as const).map((u) => (
            <button key={u} onClick={() => setUnits(u)} aria-pressed={units === u} aria-label={u === "m" ? t("মিটার", "Metres") : t("ফুট", "Feet")} className={`px-2 py-1.5 ${units === u ? "bg-brand-600 text-white" : "bg-white"}`}>{u}</button>
          ))}
        </div>
        <button onClick={() => setShowOut(true)} aria-label={t("ফলাফল", "Result")} title={t("ফলাফল", "Result")} className="shrink-0 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-semibold">📋</button>
      </header>

      <div className="relative min-h-0 flex-1">
        <Drawing
          sk={sk} pts={pts} edges={edges} units={units} ghost={ghost} highlight={highlight}
          selCorner={mode.k === "angle" ? mode.corner : null}
          linkSel={mode.k === "link" ? [mode.a, mode.b] : null}
          freehand={mode.k === "free"} onStroke={onStroke}
          cursor={mode.k === "obstacle" ? cursor : null} onCursor={setCursor} obBox={obBox}
          closure={clo} onEdge={tapEdge} onCorner={tapCorner}
          selOb={selOb} onOb={(id) => { if (mode.k === "obstacle" || mode.k === "free") return; setSelOb(id === selOb ? null : id); }}
        />
        {!selOb && <NorthRose north={sk.north} onTap={() => { if (sk.legs.length) setMode({ k: "north" }); }} />}
        {note && (
          <button onClick={() => setNote(null)} className={`absolute inset-x-2 top-2 rounded-xl px-3 py-2 text-left text-[13px] leading-snug shadow ${note.tone === "ok" ? "bg-money-50 text-money-600 ring-1 ring-money-500/30" : note.tone === "warn" ? "bg-sun-50 text-sun-600 ring-1 ring-sun-400/50" : "bg-white/95 text-ink ring-1 ring-slate-200"}`}>
            {note.text}
          </button>
        )}
        {selOb && (() => { const o = sk.obstacles.find((x) => x.id === selOb); return o ? (
          <div className="absolute inset-x-2 bottom-2 flex items-center gap-2 rounded-xl bg-white/95 px-3 py-2 text-sm shadow ring-1 ring-slate-200">
            <span className="flex-1">{obName(t, o.kind)} · {fmt(o.w)} × {fmt(o.l)} · {t("উঁচু", "height")} {fmt(o.h)}</span>
            <button className="rounded-lg bg-red-50 px-2 py-1 text-xs font-semibold text-red-700" onClick={() => { commit(R.removeObstacle(sk, o.id)); setSelOb(null); }}>{t("মুছুন", "Delete")}</button>
          </div>) : null; })()}
        {sk.closed && clo && mode.k !== "obstacle" && !selOb && (
          <div className="pointer-events-none absolute bottom-2 left-2 rounded-lg bg-white/90 px-2 py-1 text-[11px] leading-tight shadow-sm ring-1 ring-slate-200">
            <div>{t("ক্ষেত্রফল", "Area")} <b>{units === "m" ? `${clo.area.toFixed(1)} m²` : `${Math.round(clo.area / 0.092903)} ft²`}</b></div>
            {est && <div>≈ <b>{est.panels}</b> {t("প্যানেল", "panels")} · {est.kw} kW <span className="text-muted">({t("আন্দাজ", "estimate")})</span></div>}
          </div>
        )}
      </div>

      <div className="border-t border-slate-200 bg-white">
        {mode.k === "link" && (
          <div className="px-3 pt-2">
            <div className="flex gap-1.5">
              {(["diagonal", "connect", "ridge"] as const).map((k) => (
                <button key={k} onClick={() => startLink(k)} className={`flex-1 rounded-lg px-2 py-1.5 text-xs font-semibold ${mode.kind === k ? "bg-brand-600 text-white" : "bg-slate-100"}`}>{t(LINK_LABEL[k][0], LINK_LABEL[k][1])}</button>
              ))}
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {pts.map((_, i) => (
                <button key={i} onClick={() => pickChip(i)} className={`h-9 min-w-9 rounded-full px-2 text-sm font-bold ${mode.a === i || mode.b === i ? "bg-sun-400 text-ink" : "bg-slate-100"}`}>{L(i)}</button>
              ))}
            </div>
            {mode.kind !== "diagonal" && (
              <button onClick={addPlainLink} className="mt-2 w-full rounded-xl bg-brand-600 py-2.5 text-sm font-bold text-white">
                {mode.a != null && mode.b != null ? t(`${L(mode.a)}–${L(mode.b)} ${mode.kind === "ridge" ? "রিজ" : "যোগ"} করো`, `Add ${L(mode.a)}–${L(mode.b)} ${mode.kind === "ridge" ? "ridge" : "link"}`) : t("দুটো কোণা বাছুন", "Pick two corners")}
              </button>
            )}
          </div>
        )}

        {mode.k === "obstacle" ? (
          <ObstaclePanel sk={sk} cursor={cursor} setCursor={setCursor} units={units} kind={obKind}
            setKind={(k) => { setObKind(k); const d = OB_SIZE[k]; setObSize(d.map((v) => (units === "m" ? String(v) : fmtLen(v, "ft").replace(/[″\s]/g, "").replace("′", "'"))) as [string, string, string]); }}
            size={obSize} setSize={setObSize} onPlace={placeObstacle} say={say} />
        ) : showPad ? (
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)] gap-2 px-3 pt-2">
            <div className="flex flex-col items-center">
              {mode.k === "draw" && !sk.closed ? (
                <>
                  <Joystick value={turn} absolute={first} onChange={(t) => { setTurn(t); setAngleTyping(false); }} />
                  <div className="mt-1 flex w-full items-center justify-between gap-1">
                    <button aria-label={t("১ ডিগ্রি বাঁয়ে", "1° left")} onClick={() => setTurn((t) => R.norm180(t - 1))} className="h-9 w-10 rounded-lg bg-slate-100 text-xs font-bold">↺1°</button>
                    <button onClick={() => { setAngleTyping((v) => !v); setEntry(""); }} className={`flex-1 rounded-lg px-1 py-1.5 text-[11px] font-semibold leading-tight ${angleTyping ? "bg-sun-100 ring-1 ring-sun-400" : "bg-slate-50"}`}>
                      {turnText(turn, first, t)}
                    </button>
                    <button aria-label={t("১ ডিগ্রি ডানে", "1° right")} onClick={() => setTurn((t) => R.norm180(t + 1))} className="h-9 w-10 rounded-lg bg-slate-100 text-xs font-bold">↻1°</button>
                  </div>
                </>
              ) : (
                <div className="flex h-full w-full flex-col justify-center gap-1.5 text-[12px] leading-snug text-muted">
                  {mode.k === "len" && <p>{t("দেওয়ালের আসল মাপ লিখুন। বাকি নকশা সেই মতো সরে যাবে।", "Type the real length of the wall. The rest of the drawing moves to fit.")}</p>}
                  {mode.k === "angle" && <p>{t("দুই দেওয়ালের মাঝের কোণ। চৌকো হলে 90। ঠিক না জানলে কর্ণ মাপা ভালো।", "The angle between the two walls: 90 if square. If unsure, measure a diagonal instead.")}</p>}
                  {mode.k === "close" && <p>{t("শেষ দেওয়ালটা মেপে লিখুন। নকশার সঙ্গে না মিললে দেওয়ালের মাপ একই রেখে কোণগুলো নিজে থেকে একটু ঘুরে মিলে যাবে।", "Measure the last wall and type it. If it does not match the drawing, the corners turn a little by themselves; every wall keeps its length.")}</p>}
                  {mode.k === "link" && mode.kind === "connect" && <p>{t("দুই কোণার মাঝে যোগ। মাপ লিখলে নকশা সেই মাপে মিলিয়ে নেবে (দেওয়ালের মাপ একই থাকবে)।", "A line between two corners. Type its measured length and the drawing fits to it (wall lengths stay).")}</p>}
                  {mode.k === "link" && mode.kind === "diagonal" && <p>{t("কোণা থেকে কোণা আড়াআড়ি মাপুন। কোণের আন্দাজ ছাড়াই আকার ঠিক হবে (ত্রিভুজ দিয়ে)।", "Measure across from corner to corner. The shape is fixed by triangles, no angle guessing.")}</p>}
                  {mode.k !== "draw" && <button onClick={() => { setMode(sk.closed ? { k: "done" } : { k: "draw" }); setEntry(""); }} className="mt-1 self-start rounded-lg bg-slate-100 px-3 py-1.5 text-xs font-semibold text-ink">{t("বাতিল", "Cancel")}</button>}
                </div>
              )}
            </div>
            <Keypad target={keypadTarget} entry={entry} setEntry={setEntry} units={units} degrees={keypadDegrees} onNext={next}
              hint={mode.k === "len" ? fmt(mode.edge === sk.legs.length ? (sk.closeLen ?? clo?.computed ?? 0) : sk.legs[mode.edge]?.len ?? 0) : mode.k === "angle" ? `${R.cornerAngle(sk, mode.corner)}°` : mode.k === "close" ? fmt(clo?.computed ?? 0) : undefined}
              parsed={keypadDegrees ? null : entryM} />
          </div>
        ) : mode.k === "north" ? (
          <NorthPanel sk={sk} set={(h) => commit(R.setNorth(sk, h))} done={() => { setMode(sk.closed ? { k: "done" } : { k: "draw" }); setNote(null); }} say={say} />
        ) : mode.k === "done" ? (
          <DonePanel sk={sk} clo={clo} est={est} units={units} />
        ) : mode.k === "free" ? (
          <div className="px-3 pt-3 text-center text-sm text-muted">{t("উপরে আঙুল দিয়ে আঁকুন", "Draw above with your finger")} · <button className="font-semibold text-brand-600 underline" onClick={() => { setMode(sk.closed ? { k: "done" } : { k: "draw" }); setNote(null); }}>{t("বাতিল", "Cancel")}</button></div>
        ) : null}

        <div className="flex gap-1.5 overflow-x-auto px-3 pt-2 pb-2.5 text-[12px] font-semibold [scrollbar-width:none]">
          <Act onClick={() => setGuide(true)} tone={sk.legs.length ? undefined : "brand"}>📏 {t("গাইডেড মাপ", "Guided measure")}</Act>
          <Act onClick={undo} disabled={!hist.length}>↶ {t("ফেরাও", "Undo")}</Act>
          {!sk.closed && sk.legs.length >= 3 && <Act onClick={connectEnds} tone="brand">⊕ {t("প্রান্ত মেলাও", "Connect ends")}</Act>}
          {!sk.closed && <Act onClick={doClose} disabled={!R.canClose(sk)}>⬡ {t("বন্ধ করো", "Close shape")}</Act>}
          <Act onClick={() => startLink("diagonal")} disabled={n < 3} active={mode.k === "link"}>⤢ {t("কর্ণ / যোগ", "Diagonal / link")}</Act>
          <Act onClick={startObstacle} disabled={sk.legs.length < 2} active={mode.k === "obstacle"}>▣ {t("বাধা", "Obstacle")}</Act>
          <Act onClick={() => { setMode({ k: "north" }); setEntry(""); setNote({ text: t("উত্তর দিক ঠিক করুন: বোতাম দিয়ে, বা ফোনটা A–B দেওয়ালের পাশে সমান্তরাল ধরে (উপরটা B-র দিকে) কম্পাস চাপুন।", "Set north: with the buttons, or hold the phone flat along wall A–B (top towards B) and press Compass."), tone: "info" }); }} disabled={sk.legs.length < 1} active={mode.k === "north"}>🧭 {sk.north == null ? t("উত্তর ?", "North ?") : t("উত্তর", "North")}</Act>
          <Act onClick={startFree} active={mode.k === "free"}>✎ {t("হাতে আঁকো", "Draw by hand")}</Act>
          {mode.k === "obstacle" && <Act onClick={() => { setMode(sk.closed ? { k: "done" } : { k: "draw" }); setNote(null); }} tone="brand">✓ {t("হয়ে গেছে", "Done")}</Act>}
          <Act onClick={clearAll}>✕ {t("নতুন", "New")}</Act>
        </div>
      </div>

      {guide && (
        <GuidedMeasure storeKey={guideKey} units={units} savePhoto={saveTapePhoto} onClose={() => setGuide(false)}
          onDone={(g, notes) => {
            if (sk.legs.length && !confirm(t("এখনকার নকশার জায়গায় মাপা আকারটা বসবে (বাধাগুলো থাকবে)। ঠিক আছে?", "The measured shape replaces the current drawing (obstacles stay). OK?"))) return;
            commit({ ...g, obstacles: sk.obstacles });
            setGuide(false);
            setMode({ k: "done" });
            say(t("গাইডেড মাপ নকশায় বসানো হলো ✓", "Guided measurements put in the sketch ✓") + (notes.length ? " · " + notes.join(" · ") : ""), "ok");
          }} />
      )}
      {showOut && <OutputSheet sk={sk} units={units} onClose={() => setShowOut(false)} onClear={clearAll} />}
    </div>
  );
}

const round1 = (x: number) => Math.round(x * 10) / 10;

// ------------------------------------------------------------------ north

/** N–S arrow in the drawing's corner, turned to where north is on the sketch (letters stay upright). Grey "?" until set. */
function NorthRose({ north, onTap }: { north?: number; onTap: () => void }) {
  const t = useT();
  const set = north != null;
  const h = ((north ?? 0) * Math.PI) / 180;
  const at = (r: number, k: 1 | -1) => ({ x: k * r * Math.sin(h), y: -k * r * Math.cos(h) });
  const nL = at(23, 1), sL = at(23, -1);
  return (
    <button onClick={onTap} aria-label={t("উত্তর দিক", "North")} data-north={set ? north : "unset"}
      className={`absolute bottom-2 right-2 z-[1] grid h-[68px] w-[68px] place-items-center rounded-full bg-white/90 shadow ring-1 ${set ? "ring-slate-300" : "ring-2 ring-sun-400"}`}>
      <svg viewBox="-32 -32 64 64" className="h-16 w-16">
        <g transform={`rotate(${north ?? 0})`}>
          <path d="M0 -16 L5 0 L-5 0 Z" fill={set ? "#dc2626" : "#cbd5e1"} />
          <path d="M0 16 L5 0 L-5 0 Z" fill={set ? "#334155" : "#e2e8f0"} />
        </g>
        <text x={nL.x} y={nL.y} dy="3.5" textAnchor="middle" fontSize="10" fontWeight="800" fill={set ? "#dc2626" : "#94a3b8"}>N</text>
        <text x={sL.x} y={sL.y} dy="3.5" textAnchor="middle" fontSize="10" fontWeight="800" fill={set ? "#334155" : "#94a3b8"}>S</text>
      </svg>
      {!set && <span className="absolute -top-1 right-0 rounded bg-sun-400 px-1 text-[10px] font-bold text-ink">?</span>}
    </button>
  );
}

/** The phone's compass heading (0 = north, clockwise) while listening; null when this phone has none. */
function useCompass(on: boolean): { heading: number | null; ask: () => Promise<boolean>; supported: boolean } {
  const [heading, setHeading] = useState<number | null>(null);
  const supported = typeof window !== "undefined" && ("ondeviceorientationabsolute" in window || "DeviceOrientationEvent" in window);
  useEffect(() => {
    if (!on) return;
    const abs = (e: DeviceOrientationEvent) => { if (e.alpha != null) setHeading((360 - e.alpha) % 360); };
    const ios = (e: DeviceOrientationEvent & { webkitCompassHeading?: number }) => { if (e.webkitCompassHeading != null) setHeading(e.webkitCompassHeading); };
    window.addEventListener("deviceorientationabsolute", abs as EventListener);
    window.addEventListener("deviceorientation", ios as EventListener);
    return () => { window.removeEventListener("deviceorientationabsolute", abs as EventListener); window.removeEventListener("deviceorientation", ios as EventListener); };
  }, [on]);
  const ask = async () => {
    const D = (window as Window & { DeviceOrientationEvent?: { requestPermission?: () => Promise<string> } }).DeviceOrientationEvent;
    if (D?.requestPermission) { try { return (await D.requestPermission()) === "granted"; } catch { return false; } }
    return true;
  };
  return { heading, ask, supported };
}

function NorthPanel({ sk, set, done, say }: { sk: R.RoofSketch; set: (h: number | null) => void; done: () => void; say: (text: string, tone?: "ok" | "warn" | "info") => void }) {
  const t = useT();
  const [listen, setListen] = useState(false);
  const c = useCompass(listen);
  const n = sk.north;
  const turn = (d: number) => set(((n ?? 0) + d + 360) % 360);
  const fromCompass = () => {
    if (c.heading == null) { say(t("কম্পাস পাওয়া যাচ্ছে না। ফোনটা একটু নাড়িয়ে আবার চাপুন, বা বোতাম দিয়ে ঠিক করুন।", "No compass reading yet. Move the phone a little and press again, or use the buttons."), "warn"); return; }
    const h = R.northFromWall(sk, c.heading, 0);
    if (h == null) return;
    set(h); setListen(false);
    say(t(`উত্তর ঠিক হলো: A–B দেওয়াল কম্পাসে ${Math.round(c.heading)}° (${R.compassOf({ ...sk, north: h }, R.headingOf(R.points(sk)[0], R.points(sk)[1]))})`, `North set: wall A–B points to ${Math.round(c.heading)}° (${R.compassOf({ ...sk, north: h }, R.headingOf(R.points(sk)[0], R.points(sk)[1]))}) on the compass`), "ok");
  };
  const quick: [number, string, string][] = [[0, "উপরে", "Up"], [90, "ডানে", "Right"], [180, "নিচে", "Down"], [270, "বাঁয়ে", "Left"]];
  return (
    <div className="space-y-2 px-3 pt-2 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold">{t("নকশায় উত্তর কোন দিকে?", "Which way is north on the sketch?")}</span>
        <span className="font-mono text-base font-bold">{n == null ? "—" : `${Math.round(n)}°`}</span>
      </div>
      <div className="grid grid-cols-4 gap-1.5">
        {quick.map(([h, bn, en]) => (
          <button key={h} onClick={() => set(h)} className={`rounded-lg py-2 text-xs font-semibold ${n === h ? "bg-brand-600 text-white" : "bg-slate-100"}`}>{["↑", "→", "↓", "←"][h / 90]} {t(bn, en)}</button>
        ))}
      </div>
      <div className="flex gap-1.5">
        {[-10, -1, 1, 10].map((d) => <button key={d} onClick={() => turn(d)} className="flex-1 rounded-lg bg-slate-100 py-2 text-xs font-bold">{d > 0 ? "↻" : "↺"}{Math.abs(d)}°</button>)}
      </div>
      <div className="rounded-xl bg-slate-50 p-2 ring-1 ring-slate-200">
        <p className="text-[12px] leading-snug text-muted">{t("সবচেয়ে ঠিক: ফোনটা সমান করে A–B দেওয়ালের গা ঘেঁষে ধরুন, ফোনের উপরটা B-র দিকে। তারপর চাপুন।", "Most accurate: hold the phone flat against wall A–B, its top pointing towards B. Then press.")}</p>
        {!listen ? (
          <button onClick={async () => { if (await c.ask()) setListen(true); else say(t("কম্পাসের অনুমতি পাওয়া গেল না", "Compass permission was refused"), "warn"); }} disabled={!c.supported || sk.legs.length < 1}
            className="mt-1.5 w-full rounded-xl bg-white py-2.5 text-sm font-semibold ring-1 ring-slate-300 disabled:opacity-40">🧭 {t("ফোনের কম্পাস চালু করুন", "Use the phone's compass")}</button>
        ) : (
          <button onClick={fromCompass} className="mt-1.5 w-full rounded-xl bg-sun-400 py-2.5 text-sm font-bold text-ink">
            {t("A–B বরাবর ধরেছি: উত্তর ঠিক করো", "Held along A–B: set north")} {c.heading != null ? `(${Math.round(c.heading)}°)` : "…"}
          </button>
        )}
      </div>
      <div className="flex gap-1.5 pb-1">
        {n != null && <button onClick={() => set(null)} className="rounded-xl bg-slate-100 px-3 py-2.5 text-xs font-semibold">{t("মুছুন", "Clear")}</button>}
        <button onClick={done} className="flex-1 rounded-xl bg-brand-600 py-2.5 text-sm font-bold text-white">✓ {t("হয়ে গেছে", "Done")}</button>
      </div>
    </div>
  );
}

function turnText(v: number, first: boolean, t: T) {
  const tap = <span className="font-normal text-muted">{first ? t("ছুঁয়ে লিখুন", "tap to type") : t("ছুঁয়ে কোণ লিখুন", "tap to type angle")}</span>;
  if (first) return <>{t("দিক", "Direction")} {Math.round(((v % 360) + 360) % 360)}°<br />{tap}</>;
  if (v === 0) return <>{t("সোজা", "Straight")}<br />{tap}</>;
  if (Math.abs(v) === 180) return <>{t("পিছনে", "Back")}<br />{tap}</>;
  return <>{v > 0 ? t("ডানে", "Right") : t("বাঁয়ে", "Left")} · {t("কোণ", "angle")} {Math.round((180 - Math.abs(v)) * 10) / 10}°<br />{tap}</>;
}

function Act({ children, onClick, disabled, active, tone }: { children: React.ReactNode; onClick: () => void; disabled?: boolean; active?: boolean; tone?: "brand" }) {
  return (
    <button onClick={onClick} disabled={disabled}
      className={`shrink-0 rounded-xl px-3 py-2.5 disabled:opacity-35 ${active ? "bg-sun-400 text-ink" : tone === "brand" ? "bg-brand-600 text-white" : "bg-slate-100 text-ink"}`}>
      {children}
    </button>
  );
}

// ------------------------------------------------------------------ joystick (direction)

function Joystick({ value, absolute, onChange }: { value: number; absolute: boolean; onChange: (t: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<[number, number] | null>(null);
  const last = useRef(value);
  const pick = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
    const rad = r.width / 2;
    const k = Math.min(1, Math.hypot(dx, dy) / rad);
    setDrag([(dx / (Math.hypot(dx, dy) || 1)) * k * rad * 0.62, (dy / (Math.hypot(dx, dy) || 1)) * k * rad * 0.62]);
    if (Math.hypot(dx, dy) < rad * 0.25) return;
    const a = Math.atan2(dx, -dy) * 180 / Math.PI;
    // Straight and square turns win a wide window; 45° only when pushed right at it.
    const n90 = Math.round(a / 90) * 90;
    const t = Math.abs(a - n90) <= 30 ? n90 : Math.round(a / 45) * 45;
    const v = R.norm180(t);
    if (v !== last.current) { last.current = v; buzz(); onChange(v); }
  };
  useEffect(() => { last.current = value; }, [value]);
  const t = useT();
  const d = R.dirOf(value);
  return (
    <div ref={ref} role="slider" aria-label={t("দিক", "Direction")} aria-valuenow={value}
      className="relative aspect-square w-full max-w-[150px] touch-none select-none rounded-full bg-gradient-to-b from-slate-100 to-slate-200 shadow-inner ring-1 ring-slate-300"
      onPointerDown={(e) => { (e.target as Element).setPointerCapture?.(e.pointerId); pick(e); }}
      onPointerMove={(e) => { if (drag) pick(e); }}
      onPointerUp={() => setDrag(null)} onPointerCancel={() => setDrag(null)}>
      <svg viewBox="-50 -50 100 100" className="absolute inset-0 h-full w-full">
        {[0, 45, 90, 135, 180, 225, 270, 315].map((a) => { const p = R.dirOf(a); return <circle key={a} cx={p[0] * 42} cy={-p[1] * 42} r={a % 90 ? 1.4 : 2.2} fill="#94a3b8" />; })}
        <text x="0" y="-33" textAnchor="middle" fontSize="8" fill="#64748b">{absolute ? t("উপর", "Up") : t("সোজা", "Straight")}</text>
        {!absolute && <><text x="36" y="15" textAnchor="middle" fontSize="8" fill="#64748b">{t("ডান", "Right")}</text><text x="-36" y="15" textAnchor="middle" fontSize="8" fill="#64748b">{t("বাঁ", "Left")}</text></>}
        <line x1="0" y1="0" x2={d[0] * 30} y2={-d[1] * 30} stroke="#f5a300" strokeWidth="4" strokeLinecap="round" />
        <circle cx={d[0] * 30} cy={-d[1] * 30} r="4" fill="#f5a300" />
      </svg>
      <div className="pointer-events-none absolute left-1/2 top-1/2 h-[38%] w-[38%] rounded-full bg-white shadow-md ring-1 ring-slate-300"
        style={{ transform: `translate(calc(-50% + ${drag?.[0] ?? 0}px), calc(-50% + ${drag?.[1] ?? 0}px))`, transition: drag ? "none" : "transform .15s" }} />
    </div>
  );
}

// ------------------------------------------------------------------ joystick (moves the drawing under the crosshair)

function PanStick({ onMove, onRelease }: { onMove: (dx: number, dy: number) => void; onRelease: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const defl = useRef<[number, number] | null>(null);
  const [knob, setKnob] = useState<[number, number] | null>(null);
  const raf = useRef(0);
  const cb = useRef(onMove); cb.current = onMove;
  const loop = useCallback(() => {
    let t0 = performance.now();
    const step = (t: number) => {
      const dt = Math.min(0.05, (t - t0) / 1000); t0 = t;
      const d = defl.current;
      if (!d) return;
      const k = Math.hypot(d[0], d[1]);
      const speed = 0.15 + 3.5 * k * k; // slow near the middle, fast at the edge (m/s)
      if (k > 0.08) cb.current((d[0] / k) * speed * dt, (-d[1] / k) * speed * dt);
      raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
  }, []);
  const set = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect(), rad = r.width / 2;
    let dx = (e.clientX - r.left - rad) / rad, dy = (e.clientY - r.top - rad) / rad;
    const k = Math.hypot(dx, dy); if (k > 1) { dx /= k; dy /= k; }
    defl.current = [dx, dy]; setKnob([dx * rad * 0.62, dy * rad * 0.62]);
  };
  const end = () => { defl.current = null; setKnob(null); cancelAnimationFrame(raf.current); onRelease(); };
  useEffect(() => () => cancelAnimationFrame(raf.current), []);
  const t = useT();
  return (
    <div ref={ref} aria-label={t("নকশা সরান", "Move the drawing")} className="relative aspect-square w-full max-w-[128px] touch-none select-none rounded-full bg-gradient-to-b from-slate-100 to-slate-200 shadow-inner ring-1 ring-slate-300"
      onPointerDown={(e) => { (e.target as Element).setPointerCapture?.(e.pointerId); set(e); loop(); }}
      onPointerMove={(e) => { if (defl.current) set(e); }} onPointerUp={end} onPointerCancel={end}>
      <svg viewBox="-50 -50 100 100" className="absolute inset-0 h-full w-full text-slate-400">
        {[[0, -40, "▲"], [0, 46, "▼"], [-42, 3, "◀"], [42, 3, "▶"]].map(([x, y, c]) => <text key={String(c)} x={x as number} y={y as number} textAnchor="middle" fontSize="9" fill="currentColor">{c}</text>)}
      </svg>
      <div className="pointer-events-none absolute left-1/2 top-1/2 h-[38%] w-[38%] rounded-full bg-white shadow-md ring-1 ring-slate-300"
        style={{ transform: `translate(calc(-50% + ${knob?.[0] ?? 0}px), calc(-50% + ${knob?.[1] ?? 0}px))`, transition: knob ? "none" : "transform .15s" }} />
    </div>
  );
}

// ------------------------------------------------------------------ keypad

function Keypad({ target, entry, setEntry, units, degrees, onNext, hint, parsed }: {
  target: string; entry: string; setEntry: (f: (s: string) => string) => void; units: U; degrees: boolean; onNext: () => void; hint?: string; parsed: number | null;
}) {
  const t = useT();
  const press = (k: string) => {
    buzz();
    setEntry((s) => {
      if (k === "⌫") return s.slice(0, -1);
      if (k === "." && (s.includes(".") || degrees === false && units === "ft")) return units === "ft" && !degrees ? s : s;
      if (k === "′") return s.includes("'") || !s ? s : s + "'";
      if (s.length >= 9) return s;
      return s + k;
    });
  };
  const keys = ["7", "8", "9", "4", "5", "6", "1", "2", "3", units === "ft" && !degrees ? "′" : ".", "0", "⌫"];
  const unit = degrees ? "°" : units === "m" ? "m" : entry.includes("'") ? "″" : "′";
  return (
    <div>
      <div className="flex items-baseline justify-between rounded-xl bg-slate-900 px-3 py-1.5 text-white">
        <span className="max-w-[55%] truncate text-[11px] text-slate-300">{target}</span>
        <span className="font-mono text-xl font-bold tabular-nums">
          {entry || <span className="text-slate-500">{hint ?? "0"}</span>}<span className="ml-0.5 text-sm text-sun-300">{entry ? unit : ""}</span>
        </span>
      </div>
      {units === "ft" && !degrees && <div className="mt-0.5 text-right text-[10px] text-muted">{t("ফুট, তারপর ′, তারপর ইঞ্চি", "feet, then ′, then inches")}{parsed ? ` = ${parsed.toFixed(2)} m` : ""}</div>}
      <div className="mt-1 grid grid-cols-3 gap-1">
        {keys.map((k) => (
          <button key={k} onClick={() => press(k)} className="h-10 rounded-lg bg-slate-100 text-lg font-semibold active:bg-slate-300">{k}</button>
        ))}
      </div>
      <button onClick={onNext} className="mt-1 h-11 w-full rounded-xl bg-sun-400 text-base font-bold text-ink active:bg-sun-500">{t("পরের", "Next")} ↵</button>
    </div>
  );
}

// ------------------------------------------------------------------ the drawing

function Drawing(p: {
  sk: R.RoofSketch; pts: R.Pt[]; edges: [number, number][]; units: U;
  ghost: { a: R.Pt; b: R.Pt; real: boolean } | null; highlight: [number, number] | null; selCorner: number | null;
  linkSel: [number | undefined, number | undefined] | null; freehand: boolean; onStroke: (s: R.Pt[]) => void;
  cursor: R.Pt | null; onCursor: (c: R.Pt) => void; closure: R.Closure | null; obBox: [number, number, boolean];
  onEdge: (i: number) => void; onCorner: (k: number) => void; selOb: string | null; onOb: (id: string) => void;
}) {
  const { sk, pts, edges, units, ghost, cursor } = p;
  const box = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState<[number, number]>([360, 400]);
  const [stroke, setStroke] = useState<R.Pt[] | null>(null);
  const t = useT();
  useEffect(() => {
    const el = box.current; if (!el) return;
    const ro = new ResizeObserver(() => setSize([el.clientWidth || 1, el.clientHeight || 1]));
    ro.observe(el); return () => ro.disconnect();
  }, []);

  // Fit: everything drawn, with room for labels. In obstacle mode the crosshair stays put and the drawing moves.
  const fit = useMemo(() => {
    const all: R.Pt[] = [...pts];
    if (ghost) all.push(ghost.b);
    for (const o of sk.obstacles) all.push(...R.obstacleCorners(o));
    const empty = sk.legs.length === 0;
    const xs = all.map((q) => q[0]), ys = all.map((q) => q[1]);
    let [x0, x1, y0, y1] = empty ? [-10, 10, -10, 10] : [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const w = Math.max(4, x1 - x0), h = Math.max(4, y1 - y0);
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const pad = 1.35;
    let vw = w * pad, vh = h * pad;
    const ar = size[0] / size[1];
    if (vw / vh > ar) vh = vw / ar; else vw = vh * ar;
    x0 = cx - vw / 2; x1 = cx + vw / 2; y0 = cy - vh / 2; y1 = cy + vh / 2;
    return { cx, cy, vw, vh };
  }, [pts, ghost, sk.obstacles, sk.legs.length, size]);
  const cx = cursor ? cursor[0] : fit.cx, cy = cursor ? cursor[1] : fit.cy;
  const vb = { x: cx - fit.vw / 2, y: -cy - fit.vh / 2, w: fit.vw, h: fit.vh };
  const px = fit.vw / size[0]; // metres per screen pixel
  const S = (q: R.Pt) => [q[0], -q[1]] as const;

  const toWorld = (e: React.PointerEvent): R.Pt => {
    const m = svg.current!.getScreenCTM()!.inverse();
    const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(m);
    return [pt.x, -pt.y];
  };

  const step = fit.vw > 60 ? 10 : fit.vw > 25 ? 5 : 1;
  const grid: React.ReactNode[] = [];
  for (let x = Math.ceil(vb.x / step) * step; x < vb.x + vb.w; x += step) grid.push(<line key={`x${x}`} x1={x} y1={vb.y} x2={x} y2={vb.y + vb.h} stroke={x === 0 ? "#cbd5e1" : "#e2e8f0"} strokeWidth={1} vectorEffect="non-scaling-stroke" />);
  for (let y = Math.ceil(vb.y / step) * step; y < vb.y + vb.h; y += step) grid.push(<line key={`y${y}`} x1={vb.x} y1={y} x2={vb.x + vb.w} y2={y} stroke={y === 0 ? "#cbd5e1" : "#e2e8f0"} strokeWidth={1} vectorEffect="non-scaling-stroke" />);

  const poly = sk.closed ? pts : null;
  const outward = (mid: R.Pt, nx: number, ny: number): R.Pt => {
    const o: R.Pt = [mid[0] + nx * 14 * px, mid[1] + ny * 14 * px];
    if (poly && R.insideP(o, poly)) return [mid[0] - nx * 14 * px, mid[1] - ny * 14 * px];
    return o;
  };
  const closeOk = p.closure?.ok;
  const fs = 13 * px;

  return (
    <div ref={box} className="absolute inset-0">
      <svg ref={svg} viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`} className={`h-full w-full ${p.freehand || cursor ? "touch-none" : ""}`}
        onPointerDown={(e) => {
          if (p.freehand) { (e.target as Element).setPointerCapture?.(e.pointerId); setStroke([toWorld(e)]); }
          else if (cursor && e.target === svg.current) { const w = toWorld(e); p.onCursor([Math.round(w[0] * 20) / 20, Math.round(w[1] * 20) / 20]); }
        }}
        onPointerMove={(e) => { if (stroke) setStroke((s) => (s ? [...s, toWorld(e)] : s)); }}
        onPointerUp={() => { if (stroke) { const s = stroke; setStroke(null); if (s.length > 3) p.onStroke(s); } }}>
        <rect x={vb.x} y={vb.y} width={vb.w} height={vb.h} fill="#f8fafc" />
        {grid}
        {sk.closed && pts.length >= 3 && <polygon points={pts.map((q) => S(q).join(",")).join(" ")} fill="#dbeafe" fillOpacity={0.55} />}

        {/* obstacles */}
        {sk.obstacles.map((o) => (
          <g key={o.id} onClick={() => p.onOb(o.id)}>
            {o.round
              ? <ellipse cx={o.x} cy={-o.y} rx={o.w / 2} ry={o.l / 2} fill={p.selOb === o.id ? "#fde68a" : "#e2e8f0"} stroke="#475569" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
              : <rect x={o.x - o.w / 2} y={-o.y - o.l / 2} width={o.w} height={o.l} fill={p.selOb === o.id ? "#fde68a" : "#e2e8f0"} stroke="#475569" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />}
            <text x={o.x} y={-o.y + fs * 0.35} fontSize={fs * 0.8} textAnchor="middle" fill="#334155">{o.h.toFixed(1)}m↑</text>
          </g>
        ))}

        {/* links: diagonals, connections, ridge */}
        {sk.links.map((l) => {
          const a = pts[l.a], b = pts[l.b]; if (!a || !b) return null;
          const mid: R.Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
          const col = l.kind === "ridge" ? "#b45309" : l.kind === "diagonal" ? "#7c3aed" : "#0f766e";
          return (
            <g key={l.id}>
              <line x1={a[0]} y1={-a[1]} x2={b[0]} y2={-b[1]} stroke={col} strokeWidth={l.kind === "ridge" ? 3 : 1.6} strokeDasharray={l.kind === "diagonal" ? "6 4" : undefined} vectorEffect="non-scaling-stroke" />
              <Label at={mid} fs={fs * 0.9} color={col}>{fmtLen(l.measured ?? R.dist(a, b), units)}</Label>
            </g>
          );
        })}

        {/* walls */}
        {edges.map((e, i) => {
          const a = pts[e[0]], b = pts[e[1]];
          const isClose = i === sk.legs.length;
          const measured = isClose ? sk.closeLen != null : sk.legs[i].measured;
          const hl = p.highlight && p.highlight[0] === e[0] && p.highlight[1] === e[1];
          const col = hl ? "#f5a300" : isClose ? (closeOk === true ? "#16a34a" : closeOk === false ? "#ea580c" : "#64748b") : measured ? "#0f1e45" : "#ea580c";
          const len = isClose ? R.dist(a, b) : sk.legs[i].len;
          const L0 = R.dist(a, b) || 1;
          const mid: R.Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
          const lab = outward(mid, -(b[1] - a[1]) / L0, (b[0] - a[0]) / L0);
          return (
            <g key={`e${i}`} onClick={() => p.onEdge(i)} className="cursor-pointer">
              <line x1={a[0]} y1={-a[1]} x2={b[0]} y2={-b[1]} stroke="transparent" strokeWidth={28} vectorEffect="non-scaling-stroke" />
              <line x1={a[0]} y1={-a[1]} x2={b[0]} y2={-b[1]} stroke={col} strokeWidth={hl ? 5 : 3} strokeLinecap="round" strokeDasharray={measured ? undefined : "8 6"} vectorEffect="non-scaling-stroke" />
              <Label at={lab} fs={fs} color={col} bold>
                {measured ? fmtLen(len, units) : `${fmtLen(len, units)}?`}
                {isClose && sk.closeLen != null && Math.abs(sk.closeLen - len) > 0.005 ? ` (${t("মাপা", "measured")} ${fmtLen(sk.closeLen, units)})` : ""}
              </Label>
            </g>
          );
        })}

        {ghost && (
          <g pointerEvents="none">
            <line x1={ghost.a[0]} y1={-ghost.a[1]} x2={ghost.b[0]} y2={-ghost.b[1]} stroke="#f5a300" strokeWidth={3} strokeDasharray={ghost.real ? undefined : "4 6"} strokeLinecap="round" vectorEffect="non-scaling-stroke" opacity={ghost.real ? 0.9 : 0.8} />
            <circle cx={ghost.b[0]} cy={-ghost.b[1]} r={5 * px} fill="#f5a300" />
          </g>
        )}

        {/* corners */}
        {pts.map((q, k) => {
          const prev = k > 0 ? pts[k - 1] : sk.closed ? pts[pts.length - 1] : null;
          const nxt = k < pts.length - 1 ? pts[k + 1] : sk.closed ? pts[0] : null;
          let v: R.Pt = [-1, 1];
          if (prev || nxt) {
            const u1 = prev ? norm([q[0] - prev[0], q[1] - prev[1]]) : [0, 0];
            const u2 = nxt ? norm([q[0] - nxt[0], q[1] - nxt[1]]) : [0, 0];
            v = norm([u1[0] + u2[0], u1[1] + u2[1]]);
            if (!v[0] && !v[1]) v = norm([-(u1[1] || u2[1]), u1[0] || u2[0]]);
          }
          let lp: R.Pt = [q[0] + v[0] * 15 * px, q[1] + v[1] * 15 * px];
          if (poly && R.insideP(lp, poly)) lp = [q[0] - v[0] * 15 * px, q[1] - v[1] * 15 * px];
          const sel = p.selCorner === k || p.linkSel?.[0] === k || p.linkSel?.[1] === k;
          return (
            <g key={`c${k}`} onClick={() => p.onCorner(k)} className="cursor-pointer">
              <circle cx={q[0]} cy={-q[1]} r={18 * px} fill="transparent" />
              <circle cx={q[0]} cy={-q[1]} r={(sel ? 7 : 4.5) * px} fill={sel ? "#f5a300" : k === 0 ? "#16a34a" : "#0f1e45"} stroke="#fff" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
              <text x={lp[0]} y={-lp[1] + fs * 0.38} fontSize={fs * 1.15} fontWeight={800} textAnchor="middle" fill={sel ? "#d98400" : "#0f1e45"} stroke="#f8fafc" strokeWidth={3} paintOrder="stroke" vectorEffect="non-scaling-stroke">{R.letter(k)}</text>
            </g>
          );
        })}

        {stroke && stroke.length > 1 && <polyline points={stroke.map((q) => `${q[0]},${-q[1]}`).join(" ")} fill="none" stroke="#2d4a8a" strokeWidth={3} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" opacity={0.7} />}

        {cursor && (
          <g pointerEvents="none">
            <line x1={cursor[0] - 16 * px} y1={-cursor[1]} x2={cursor[0] + 16 * px} y2={-cursor[1]} stroke="#dc2626" strokeWidth={2} vectorEffect="non-scaling-stroke" />
            <line x1={cursor[0]} y1={-cursor[1] - 16 * px} x2={cursor[0]} y2={-cursor[1] + 16 * px} stroke="#dc2626" strokeWidth={2} vectorEffect="non-scaling-stroke" />
            <circle cx={cursor[0]} cy={-cursor[1]} r={9 * px} fill="none" stroke="#dc2626" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
            {p.obBox[2]
              ? <ellipse cx={cursor[0]} cy={-cursor[1]} rx={p.obBox[0] / 2} ry={p.obBox[1] / 2} fill="#fecaca" fillOpacity={0.35} stroke="#dc2626" strokeWidth={1.5} strokeDasharray="5 4" vectorEffect="non-scaling-stroke" />
              : <rect x={cursor[0] - p.obBox[0] / 2} y={-cursor[1] - p.obBox[1] / 2} width={p.obBox[0]} height={p.obBox[1]} fill="#fecaca" fillOpacity={0.35} stroke="#dc2626" strokeWidth={1.5} strokeDasharray="5 4" vectorEffect="non-scaling-stroke" />}
            {R.gaps(sk, cursor, p.obBox[0], p.obBox[1]).map((e) => {
              const a = pts[e.edge[0]], b = pts[e.edge[1]];
              const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy || 1;
              const t = Math.max(0, Math.min(1, ((cursor[0] - a[0]) * dx + (cursor[1] - a[1]) * dy) / L2));
              const f: R.Pt = [a[0] + t * dx, a[1] + t * dy];
              return (
                <g key={e.label}>
                  <line x1={cursor[0]} y1={-cursor[1]} x2={f[0]} y2={-f[1]} stroke="#dc2626" strokeWidth={1} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
                  <Label at={[(cursor[0] + f[0]) / 2, (cursor[1] + f[1]) / 2]} fs={fs * 0.85} color="#dc2626">{fmtLen(e.d, units)}</Label>
                </g>
              );
            })}
          </g>
        )}
      </svg>
      <div className="pointer-events-none absolute right-2 top-14 rounded bg-white/80 px-1.5 py-0.5 text-[10px] text-muted">{t("ঘর", "grid")} = {step} m</div>
    </div>
  );
}

const norm = (v: R.Pt | number[]): R.Pt => { const l = Math.hypot(v[0], v[1]) || 1; return [v[0] / l, v[1] / l]; };

function Label({ at, fs, color, bold, children }: { at: R.Pt; fs: number; color: string; bold?: boolean; children: React.ReactNode }) {
  return (
    <text x={at[0]} y={-at[1] + fs * 0.35} fontSize={fs} fontWeight={bold ? 700 : 500} textAnchor="middle" fill={color}
      stroke="#f8fafc" strokeWidth={3.5} paintOrder="stroke" vectorEffect="non-scaling-stroke" pointerEvents="none">{children}</text>
  );
}

// ------------------------------------------------------------------ obstacles

function ObstaclePanel({ sk, cursor, setCursor, units, kind, setKind, size, setSize, onPlace, say }: {
  sk: R.RoofSketch; cursor: R.Pt; setCursor: (f: (c: R.Pt) => R.Pt) => void; units: U; kind: R.ObstacleKind; setKind: (k: R.ObstacleKind) => void;
  size: [string, string, string]; setSize: (s: [string, string, string]) => void; onPlace: (at: R.Pt) => void; say: (t: string, tone?: "ok" | "warn" | "info") => void;
}) {
  const [w, l] = [parseLen(size[0], units) || 1, parseLen(size[1], units) || 1];
  const ne = R.gaps(sk, cursor, w, l);
  const [d1, setD1] = useState(""); const [d2, setD2] = useState("");
  const t = useT();
  const byDist = () => {
    if (ne.length < 2) return say(t("দুটো আড়াআড়ি দেওয়াল লাগবে", "Needs two walls across from each other"), "warn");
    const a = d1 ? parseLen(d1, units) : ne[0].d, b = d2 ? parseLen(d2, units) : ne[1].d;
    if (a == null || b == null || a < 0 || b < 0) return say(t("দূরত্ব ঠিক লিখুন", "Type the distances correctly"), "warn");
    const p = R.placeByGaps(sk, ne[0].edge, a, ne[1].edge, b, cursor, w, l);
    if (!p) return say(t("এই দুটো দেওয়াল থেকে মাপা যাচ্ছে না", "Cannot place it from these two walls"), "warn");
    setCursor(() => p); setD1(""); setD2("");
  };
  const field = "w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm tabular-nums";
  return (
    <div className="px-3 pt-2">
      <div className="flex gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none]">
        {R.OBSTACLE_KINDS.map((k) => (
          <button key={k} onClick={() => setKind(k)} className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-semibold ${kind === k ? "bg-brand-600 text-white" : "bg-slate-100"}`}>{obName(t, k)}</button>
        ))}
      </div>
      <div className="mt-1.5 grid grid-cols-[auto_minmax(0,1fr)] gap-3">
        <div className="flex flex-col items-center gap-1">
          <PanStick onMove={(dx, dy) => setCursor((c) => [c[0] + dx, c[1] + dy])} onRelease={() => setCursor((c) => [Math.round(c[0] * 20) / 20, Math.round(c[1] * 20) / 20])} />
          <span className="text-[10px] text-muted">{t("নকশা সরান", "Move drawing")}</span>
        </div>
        <div className="space-y-1.5 text-[12px]">
          <div className="grid grid-cols-3 gap-1">
            {[t("চওড়া", "Width"), t("লম্বা", "Length"), t("উঁচু", "Height")].map((lab, i) => (
              <label key={lab}><span className="text-[10px] text-muted">{lab}</span>
                <input inputMode="decimal" className={field} value={size[i]} onChange={(e) => { const s = [...size] as [string, string, string]; s[i] = e.target.value; setSize(s); }} />
              </label>
            ))}
          </div>
          {ne.length >= 2 && (
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-1">
              <label><span className="text-[10px] text-muted">{t(`${ne[0].label} থেকে ফাঁক`, `Gap from ${ne[0].label}`)}</span><input inputMode="decimal" className={field} placeholder={fmtLen(ne[0].d, units)} value={d1} onChange={(e) => setD1(e.target.value)} /></label>
              <label><span className="text-[10px] text-muted">{t(`${ne[1].label} থেকে ফাঁক`, `Gap from ${ne[1].label}`)}</span><input inputMode="decimal" className={field} placeholder={fmtLen(ne[1].d, units)} value={d2} onChange={(e) => setD2(e.target.value)} /></label>
              <button onClick={byDist} className="rounded-lg bg-slate-100 px-2 py-1.5 font-semibold">{t("সরাও", "Move")}</button>
            </div>
          )}
          <button onClick={() => onPlace(cursor)} className="w-full rounded-xl bg-sun-400 py-2.5 text-sm font-bold">+ {t(`এখানে ${obName(t, kind)} বসাও`, `Place ${obName(t, kind)} here`)}</button>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ summary and output

function DonePanel({ sk, clo, est, units }: { sk: R.RoofSketch; clo: R.Closure | null; est: R.Estimate | null; units: U }) {
  const t = useT();
  if (!clo) return null;
  const d = R.nextDiagonal(sk);
  return (
    <div className="grid grid-cols-3 gap-1.5 px-3 pt-2 text-center">
      <Stat label={t("ক্ষেত্রফল", "Area")} value={units === "m" ? `${clo.area.toFixed(1)} m²` : `${Math.round(clo.area / 0.092903)} ft²`} />
      <Stat label={t("পরিধি", "Perimeter")} value={fmtLen(clo.perimeter, units)} />
      <Stat label={t("≈ প্যানেল", "≈ Panels")} value={est ? `${est.panels} · ${est.kw} kW` : "—"} />
      <div className={`col-span-3 rounded-lg px-2 py-1.5 text-[12px] ${clo.ok === true ? "bg-money-50 text-money-600" : clo.ok === false ? "bg-sun-50 text-sun-600" : "bg-slate-50 text-muted"}`}>
        {clo.ok === true ? t(`মাপ মিলে গেছে ✓ (ফারাক ${Math.round(clo.miss! * 100)} সেমি)`, `Measurements fit ✓ (off by ${Math.round(clo.miss! * 100)} cm)`)
          : clo.ok === false ? t(`মাপ মিলছে না: ফারাক ${fmtLen(clo.miss!, units)}${d ? ` · কর্ণ ${R.letter(d[0])}–${R.letter(d[1])} মাপুন` : ""}`, `Measurements do not fit: off by ${fmtLen(clo.miss!, units)}${d ? ` · measure diagonal ${R.letter(d[0])}–${R.letter(d[1])}` : ""}`)
          : t("শেষ দেওয়াল মাপা হয়নি: সেটা ছুঁয়ে মাপ দিন, তাহলে মিলিয়ে দেখা যাবে", "Last wall not measured: tap it and type its length to check the fit")}
      </div>
      <p className="col-span-3 text-[11px] text-muted">{t("কোনো দেওয়াল বা কোণা ছুঁয়ে মাপ বদলানো যায়। প্যানেলের সংখ্যা মোটামুটি আন্দাজ, ছায়া ধরা হয়নি।", "Tap any wall or corner to change it. The panel count is a rough estimate; shade is not counted.")}</p>
    </div>
  );
}
const Stat = ({ label, value }: { label: string; value: string }) => (
  <div className="rounded-lg bg-slate-50 px-1 py-1.5"><div className="text-[10px] text-muted">{label}</div><div className="text-sm font-bold">{value}</div></div>
);

function OutputSheet({ sk, units, onClose, onClear }: { sk: R.RoofSketch; units: U; onClose: () => void; onClear: () => void }) {
  const out = R.toSurvey(sk);
  const json = JSON.stringify({ roof: { edges: out.edges, diagonals: out.diagonals, sketch: out.sketch }, obstacles: out.obstacles }, null, 2);
  const [copied, setCopied] = useState(false);
  const t = useT();
  return (
    <div className="fixed inset-0 z-20 flex flex-col bg-black/40" onClick={onClose}>
      <div className="mt-auto max-h-[85dvh] overflow-y-auto rounded-t-2xl bg-white p-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between"><h2 className="font-bold">{t("ফলাফল (সার্ভে ফর্মে যা যাবে)", "Result (what goes into the survey)")}</h2><button onClick={onClose} aria-label={t("বন্ধ", "Close")} className="px-2 text-xl">×</button></div>
        <table className="mt-2 w-full text-sm">
          <tbody>
            {out.edges.map((e) => <tr key={e.label} className="border-b border-slate-100"><td className="py-1 font-semibold">{e.label}</td><td className="text-right tabular-nums">{fmtLen(e.lengthM, units)}</td></tr>)}
            {out.diagonals.map((e) => <tr key={e.from + e.to} className="border-b border-slate-100 text-violet-700"><td className="py-1">{t("কর্ণ", "Diagonal")} {e.from}–{e.to}</td><td className="text-right tabular-nums">{fmtLen(e.lengthM, units)}</td></tr>)}
            {sk.obstacles.map((o, i) => <tr key={o.id} className="border-b border-slate-100"><td className="py-1">{obName(t, o.kind)} {i + 1}</td><td className="text-right tabular-nums">{fmtLen(o.w, units)} × {fmtLen(o.l, units)} × {fmtLen(o.h, units)}</td></tr>)}
          </tbody>
        </table>
        <details className="mt-3"><summary className="text-sm font-semibold">JSON (roof.edges, roof.diagonals, roof.sketch)</summary>
          <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-slate-900 p-2 text-[10px] text-slate-100">{json}</pre>
        </details>
        <div className="mt-3 flex gap-2">
          <button className="flex-1 rounded-xl bg-brand-600 py-2.5 text-sm font-bold text-white" onClick={async () => { try { await navigator.clipboard.writeText(json); setCopied(true); } catch { /* not allowed */ } }}>{copied ? t("কপি হয়েছে ✓", "Copied ✓") : t("JSON কপি করো", "Copy JSON")}</button>
          <button className="rounded-xl bg-slate-100 px-4 py-2.5 text-sm font-semibold" onClick={onClear}>{t("নতুন নকশা", "New sketch")}</button>
        </div>
        <p className="mt-2 text-[11px] text-muted">{t("এটা পরীক্ষার সংস্করণ: নকশা শুধু এই ফোনের ব্রাউজারে রাখা থাকে, কোথাও পাঠানো হয় না।", "This is a trial version: the sketch stays in this phone's browser and is not sent anywhere.")}</p>
      </div>
    </div>
  );
}
