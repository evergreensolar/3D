"use client";
// Roof sketch for the site engineer's phone (prototype of docs/mobile-survey/PLAN.md section 5).
// The finger only chooses; the numbers make the shape: joystick for the direction, keypad for the length.
// Saved in this phone's browser only (localStorage): nothing is sent to the server yet.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as R from "@/lib/survey/roof-sketch";
import { fmtLen, parseLen } from "@/lib/design/units";

type U = "m" | "ft";
type Mode =
  | { k: "draw" }
  | { k: "len"; edge: number; from?: "free" }
  | { k: "angle"; corner: number }
  | { k: "close" }
  | { k: "link"; kind: R.LinkKind; a?: number; b?: number }
  | { k: "free" }
  | { k: "obstacle" }
  | { k: "done" };

const KEY = "evg.roofSketch.v1";
const OB_LABEL: Record<R.ObstacleKind, string> = {
  STAIR: "সিঁড়িঘর", TANK: "জলের ট্যাঙ্ক", PILLAR: "পিলার", VENT: "ভেন্ট", SKYLIGHT: "স্কাইলাইট", NEIGHBOUR: "পাশের দেওয়াল", TREE: "গাছ", BOX: "বাক্স", OTHER: "অন্য",
};
const OB_SIZE: Record<R.ObstacleKind, [number, number, number]> = {
  STAIR: [3, 3, 2.4], TANK: [1.5, 1.5, 1.8], PILLAR: [0.3, 0.3, 1], VENT: [0.3, 0.3, 0.6], SKYLIGHT: [1, 1, 0.3], NEIGHBOUR: [4, 0.25, 3], TREE: [3, 3, 6], BOX: [0.6, 0.6, 0.6], OTHER: [1, 1, 1],
};
const LINK_LABEL: Record<R.LinkKind, string> = { connect: "যোগ", diagonal: "কর্ণ (মাপ)", ridge: "রিজ" };

const buzz = () => { try { navigator.vibrate?.(8); } catch { /* not on this phone */ } };
const L = (i: number) => R.letter(i);

function load(): R.RoofSketch {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "null");
    if (v && v.v === 1 && Array.isArray(v.legs) && Array.isArray(v.links) && Array.isArray(v.obstacles) && Array.isArray(v.start)) return v;
  } catch { /* fresh start */ }
  return R.emptyRoof();
}

export default function RoofSketch({ who, initial, onChange, onBack, backHref = "/" }: {
  who: string; initial?: R.RoofSketch; onChange?: (s: R.RoofSketch) => void; onBack?: () => void; backHref?: string;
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

  const showClosure = (s: R.RoofSketch) => {
    const c = R.closure(s);
    if (!c) return;
    if (c.ok === true) say(`মিলে গেছে ✓ ${L(n - 1)}–A মাপ ${fmt(c.measured!)}, নকশায় ${fmt(c.computed)} (ফারাক ${Math.round(c.miss! * 100)} সেমি)`, "ok");
    else if (c.ok === false) {
      const d = R.nextDiagonal(s);
      say(`মিলছে না: ${L(n - 1)}–A মাপ ${fmt(c.measured!)}, নকশায় ${fmt(c.computed)}। কোণ ঠিক ৯০° নয় হয়তো।${d ? ` কর্ণ ${L(d[0])}–${L(d[1])} মেপে দিন।` : ""}`, "warn");
    }
  };

  const next = () => {
    if (angleTyping && mode.k === "draw") {
      const v = parseFloat(entry);
      if (!Number.isFinite(v)) return say("কোণ লিখুন, যেমন 95", "warn");
      if (first) setTurn(R.norm180(v));
      else if (v <= 0 || v > 180) return say("কোণ 1 থেকে 180-এর মধ্যে", "warn");
      else setTurn((t) => (t < 0 ? -1 : 1) * (180 - v));
      setAngleTyping(false); setEntry(""); buzz();
      return;
    }
    if (mode.k === "draw") {
      if (sk.closed) return;
      if (entryM == null || entryM <= 0) return say("দৈর্ঘ্য লিখুন", "warn");
      const s = R.addLeg(sk, turn, entryM);
      commit(s); setEntry(""); buzz();
      if (s.closed) { setMode({ k: "done" }); showClosure(s); }
      else { setTurn(90); setNote(null); }
      return;
    }
    if (mode.k === "len") {
      const isClose = mode.edge === sk.legs.length;
      if (entryM == null || entryM <= 0) {
        if (!isClose && sk.legs[mode.edge]?.measured) { setEntry(""); setMode(sk.closed ? { k: "done" } : { k: "draw" }); return; }
        return say("দৈর্ঘ্য লিখুন", "warn");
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
      if (!(v > 0 && v < 180)) return say("কোণ 1 থেকে 179-এর মধ্যে", "warn");
      const s = R.setCornerAngle(sk, mode.corner, v);
      commit(s); setEntry(""); buzz();
      setMode(s.closed ? { k: "done" } : { k: "draw" });
      if (s.closed) showClosure(s);
      return;
    }
    if (mode.k === "close") {
      const s = entryM && entryM > 0 ? { ...sk, closeLen: Math.round(entryM * 1000) / 1000 } : sk;
      commit(s); setEntry(""); setMode({ k: "done" });
      if (s.closeLen != null) showClosure(s); else say("শেষ দেওয়াল মাপা হয়নি: নকশা থেকে ধরা হল", "info");
      return;
    }
    if (mode.k === "link" && mode.kind === "diagonal") {
      if (mode.a == null || mode.b == null) return say("দুটো কোণা বাছুন", "warn");
      if (entryM == null || entryM <= 0) return say(`কর্ণ ${L(mode.a)}–${L(mode.b)} কত লম্বা?`, "warn");
      const withLink = R.addLink(sk, mode.a, mode.b, "diagonal", entryM);
      const r = R.solve(withLink);
      commit(r.sketch); setEntry(""); buzz();
      setMode(r.sketch.closed ? { k: "done" } : { k: "draw" });
      const c = R.closure(r.sketch);
      if (r.failed.length) say(`${r.failed.join(", ")} এই মাপে মিলছে না (ত্রিভুজ হয় না)। মাপ আবার দেখুন।`, "warn");
      else if (c?.ok === false) { const d = R.nextDiagonal(r.sketch); say(`${r.fixed.join(", ")} ঠিক করা হল। এখনও মিলছে না${d ? `: কর্ণ ${L(d[0])}–${L(d[1])} মাপুন` : ""}।`, "warn"); }
      else say(`${r.fixed.length ? `${r.fixed.join(", ")} কোণা ` : ""}মাপ দিয়ে ঠিক করা হল ✓`, "ok");
    }
  };

  const doClose = () => {
    if (!R.canClose(sk)) return;
    const s = R.close(sk);
    commit(s); setEntry(""); buzz();
    setMode({ k: "close" });
    const c = R.closure(s)!;
    say(`শেষ দেওয়াল ${L(n - 1)}–A নকশায় ${fmt(c.computed)}। মেপে লিখুন (না মাপলে ↵)`, "info");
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
    if (mode.k !== "link" || mode.a == null || mode.b == null) return say("দুটো কোণা বাছুন", "warn");
    const s = R.addLink(sk, mode.a, mode.b, mode.kind);
    if (s === sk) return say("এটা তো আগে থেকেই দেওয়াল", "warn");
    commit(s); buzz();
    say(`${L(mode.a)}–${L(mode.b)} ${mode.kind === "ridge" ? "রিজ" : "যোগ"} হল: ${fmt(R.dist(pts[mode.a], pts[mode.b]))}`, "ok");
    setMode(s.closed ? { k: "done" } : { k: "draw" });
  };

  const tapEdge = (i: number) => {
    if (mode.k === "free" || mode.k === "obstacle") return;
    buzz(); setEntry(""); setAngleTyping(false);
    if (i === sk.legs.length && sk.closed) { setMode({ k: "close" }); say(`শেষ দেওয়াল ${L(n - 1)}–A: মাপ লিখুন`, "info"); return; }
    setMode({ k: "len", edge: i }); setNote(null);
  };
  const tapCorner = (k: number) => {
    if (mode.k === "link") return pickChip(k);
    if (mode.k === "free" || mode.k === "obstacle") return;
    if (k >= 1 && k < sk.legs.length) { buzz(); setEntry(""); setMode({ k: "angle", corner: k }); setNote(null); }
    else say("এই কোণাটা বাকি মাপ থেকে আসে: পাশের দেওয়াল বা কর্ণের মাপ বদলান", "info");
  };

  const clearAll = () => {
    if (!confirm("পুরো নকশা মুছে নতুন শুরু করবেন?")) return;
    commit(R.emptyRoof()); setMode({ k: "draw" }); setTurn(0); setEntry(""); setNote(null); setShowOut(false);
  };

  const startFree = () => {
    if (sk.legs.length && !confirm("হাতে আঁকলে এখনকার নকশা বদলে যাবে। চালিয়ে যাবেন?")) return;
    setMode({ k: "free" }); setNote({ text: "আঙুল দিয়ে ছাদের ধারটা এক টানে আঁকুন। সোজা হয়ে যাবে।", tone: "info" });
  };
  const onStroke = (stroke: R.Pt[]) => {
    const s = R.straighten(stroke);
    if (!s || s.legs.length < 2) { say("আঁকাটা বোঝা গেল না, আবার টানুন", "warn"); return; }
    commit(s); buzz();
    setMode({ k: "len", edge: 0, from: "free" });
    say(`${s.legs.length + (s.closed ? 1 : 0)}টা দেওয়াল পাওয়া গেছে। এবার একে একে মাপ লিখুন।`, "ok");
  };

  const startObstacle = () => {
    if (sk.legs.length < 2) return say("আগে ছাদের ধার আঁকুন", "warn");
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    setCursor([Math.round(((Math.min(...xs) + Math.max(...xs)) / 2) * 10) / 10, Math.round(((Math.min(...ys) + Math.max(...ys)) / 2) * 10) / 10]);
    setMode({ k: "obstacle" }); setSelOb(null);
    setNote({ text: "জয়স্টিক দিয়ে নকশা সরান, + চিহ্ন যেখানে বাধা সেখানে আনুন। বা দেওয়াল থেকে বাধার ধার পর্যন্ত ফাঁক মেপে লিখুন।", tone: "info" });
  };
  const placeObstacle = (at: R.Pt) => {
    const [w, l, h] = obSize.map((v) => parseLen(v, units));
    if (!(w && l && h && w > 0 && l > 0 && h > 0)) return say("মাপ (চওড়া × লম্বা × উঁচু) ঠিক লিখুন", "warn");
    commit(R.addObstacle(sk, { kind: obKind, x: at[0], y: at[1], w, l, h, round: obKind === "TANK" || obKind === "TREE" }));
    buzz(); say(`${OB_LABEL[obKind]} বসানো হল`, "ok");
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
    if (angleTyping && mode.k === "draw") return first ? "দিক (ডিগ্রি)" : "কোণ (ডিগ্রি)";
    switch (mode.k) {
      case "draw": return `${L(n - 1)}–${L(n)} দৈর্ঘ্য`;
      case "len": return mode.edge === sk.legs.length ? `${L(n - 1)}–A দৈর্ঘ্য` : `${L(mode.edge)}–${L(mode.edge + 1)} দৈর্ঘ্য${mode.from === "free" ? ` (${mode.edge + 1}/${sk.legs.length})` : ""}`;
      case "angle": return `কোণ ${L(mode.corner)} (ডিগ্রি)`;
      case "close": return `শেষ দেওয়াল ${L(n - 1)}–A (মাপা)`;
      case "link": return mode.a != null && mode.b != null ? `কর্ণ ${L(mode.a)}–${L(mode.b)}` : "কর্ণ: দুটো কোণা বাছুন";
      default: return "";
    }
  })();
  const keypadDegrees = (angleTyping && mode.k === "draw") || mode.k === "angle";
  const highlight: [number, number] | null = mode.k === "len" ? (mode.edge === sk.legs.length ? [n - 1, 0] : [mode.edge, mode.edge + 1]) : mode.k === "close" ? [n - 1, 0] : null;

  if (!ready) return <div className="grid h-dvh place-items-center text-muted">লোড হচ্ছে…</div>;

  const showPad = ["draw", "len", "angle", "close"].includes(mode.k) || (mode.k === "link" && mode.kind === "diagonal");

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-canvas text-ink" style={{ paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)" }}>
      <header className="flex items-center gap-2 border-b border-slate-200 bg-white px-3 py-2">
        {onBack ? <button onClick={onBack} className="rounded-lg bg-slate-100 px-2.5 py-1 text-sm font-semibold" aria-label="ফর্মে ফিরে যান">‹ ফর্ম</button>
          : <a href={backHref} className="rounded-lg px-2 py-1 text-lg" aria-label="ফিরে যান">‹</a>}
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-bold">ছাদের নকশা <span className="rounded bg-sun-100 px-1 text-[10px] font-semibold text-sun-600">পরীক্ষা</span></div>
          <div className="truncate text-[11px] text-muted">{who}</div>
        </div>
        <div className="flex overflow-hidden rounded-lg border border-slate-300 text-xs font-semibold">
          {(["m", "ft"] as const).map((u) => (
            <button key={u} onClick={() => setUnits(u)} className={`px-2.5 py-1.5 ${units === u ? "bg-brand-600 text-white" : "bg-white"}`}>{u === "m" ? "মিটার" : "ফুট"}</button>
          ))}
        </div>
        <button onClick={() => setShowOut(true)} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold">ফলাফল</button>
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
        {note && (
          <button onClick={() => setNote(null)} className={`absolute inset-x-2 top-2 rounded-xl px-3 py-2 text-left text-[13px] leading-snug shadow ${note.tone === "ok" ? "bg-money-50 text-money-600 ring-1 ring-money-500/30" : note.tone === "warn" ? "bg-sun-50 text-sun-600 ring-1 ring-sun-400/50" : "bg-white/95 text-ink ring-1 ring-slate-200"}`}>
            {note.text}
          </button>
        )}
        {selOb && (() => { const o = sk.obstacles.find((x) => x.id === selOb); return o ? (
          <div className="absolute inset-x-2 bottom-2 flex items-center gap-2 rounded-xl bg-white/95 px-3 py-2 text-sm shadow ring-1 ring-slate-200">
            <span className="flex-1">{OB_LABEL[o.kind]} · {fmt(o.w)} × {fmt(o.l)} · উঁচু {fmt(o.h)}</span>
            <button className="rounded-lg bg-red-50 px-2 py-1 text-xs font-semibold text-red-700" onClick={() => { commit(R.removeObstacle(sk, o.id)); setSelOb(null); }}>মুছুন</button>
          </div>) : null; })()}
        {sk.closed && clo && mode.k !== "obstacle" && !selOb && (
          <div className="pointer-events-none absolute bottom-2 left-2 rounded-lg bg-white/90 px-2 py-1 text-[11px] leading-tight shadow-sm ring-1 ring-slate-200">
            <div>ক্ষেত্রফল <b>{units === "m" ? `${clo.area.toFixed(1)} m²` : `${Math.round(clo.area / 0.092903)} ft²`}</b></div>
            {est && <div>≈ <b>{est.panels}</b> প্যানেল · {est.kw} kW <span className="text-muted">(আন্দাজ)</span></div>}
          </div>
        )}
      </div>

      <div className="border-t border-slate-200 bg-white">
        {mode.k === "link" && (
          <div className="px-3 pt-2">
            <div className="flex gap-1.5">
              {(["diagonal", "connect", "ridge"] as const).map((k) => (
                <button key={k} onClick={() => startLink(k)} className={`flex-1 rounded-lg px-2 py-1.5 text-xs font-semibold ${mode.kind === k ? "bg-brand-600 text-white" : "bg-slate-100"}`}>{LINK_LABEL[k]}</button>
              ))}
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {pts.map((_, i) => (
                <button key={i} onClick={() => pickChip(i)} className={`h-9 min-w-9 rounded-full px-2 text-sm font-bold ${mode.a === i || mode.b === i ? "bg-sun-400 text-ink" : "bg-slate-100"}`}>{L(i)}</button>
              ))}
            </div>
            {mode.kind !== "diagonal" && (
              <button onClick={addPlainLink} className="mt-2 w-full rounded-xl bg-brand-600 py-2.5 text-sm font-bold text-white">
                {mode.a != null && mode.b != null ? `${L(mode.a)}–${L(mode.b)} ${mode.kind === "ridge" ? "রিজ" : "যোগ"} করো` : "দুটো কোণা বাছুন"}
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
                    <button aria-label="১ ডিগ্রি বাঁয়ে" onClick={() => setTurn((t) => R.norm180(t - 1))} className="h-9 w-10 rounded-lg bg-slate-100 text-xs font-bold">↺1°</button>
                    <button onClick={() => { setAngleTyping((v) => !v); setEntry(""); }} className={`flex-1 rounded-lg px-1 py-1.5 text-[11px] font-semibold leading-tight ${angleTyping ? "bg-sun-100 ring-1 ring-sun-400" : "bg-slate-50"}`}>
                      {turnText(turn, first)}
                    </button>
                    <button aria-label="১ ডিগ্রি ডানে" onClick={() => setTurn((t) => R.norm180(t + 1))} className="h-9 w-10 rounded-lg bg-slate-100 text-xs font-bold">↻1°</button>
                  </div>
                </>
              ) : (
                <div className="flex h-full w-full flex-col justify-center gap-1.5 text-[12px] leading-snug text-muted">
                  {mode.k === "len" && <p>দেওয়ালের আসল মাপ লিখুন। বাকি নকশা সেই মতো সরে যাবে।</p>}
                  {mode.k === "angle" && <p>দুই দেওয়ালের মাঝের কোণ। চৌকো হলে 90। ঠিক না জানলে কর্ণ মাপা ভালো।</p>}
                  {mode.k === "close" && <p>শেষ দেওয়ালটা মেপে দিলে নকশা মিলছে কি না দেখানো হবে (১% বা ১০ সেমির মধ্যে হলে সবুজ)।</p>}
                  {mode.k === "link" && <p>কোণা থেকে কোণা আড়াআড়ি মাপুন। কোণের আন্দাজ ছাড়াই আকার ঠিক হবে (ত্রিভুজ দিয়ে)।</p>}
                  {mode.k !== "draw" && <button onClick={() => { setMode(sk.closed ? { k: "done" } : { k: "draw" }); setEntry(""); }} className="mt-1 self-start rounded-lg bg-slate-100 px-3 py-1.5 text-xs font-semibold text-ink">বাতিল</button>}
                </div>
              )}
            </div>
            <Keypad target={keypadTarget} entry={entry} setEntry={setEntry} units={units} degrees={keypadDegrees} onNext={next}
              hint={mode.k === "len" ? fmt(mode.edge === sk.legs.length ? (sk.closeLen ?? clo?.computed ?? 0) : sk.legs[mode.edge]?.len ?? 0) : mode.k === "angle" ? `${R.cornerAngle(sk, mode.corner)}°` : mode.k === "close" ? fmt(clo?.computed ?? 0) : undefined}
              parsed={keypadDegrees ? null : entryM} />
          </div>
        ) : mode.k === "done" ? (
          <DonePanel sk={sk} clo={clo} est={est} units={units} />
        ) : mode.k === "free" ? (
          <div className="px-3 pt-3 text-center text-sm text-muted">উপরে আঙুল দিয়ে আঁকুন · <button className="font-semibold text-brand-600 underline" onClick={() => { setMode(sk.closed ? { k: "done" } : { k: "draw" }); setNote(null); }}>বাতিল</button></div>
        ) : null}

        <div className="flex gap-1.5 overflow-x-auto px-3 pt-2 pb-2.5 text-[12px] font-semibold [scrollbar-width:none]">
          <Act onClick={undo} disabled={!hist.length}>↶ ফেরাও</Act>
          {!sk.closed && <Act onClick={doClose} disabled={!R.canClose(sk)} tone="brand">⬡ বন্ধ করো</Act>}
          <Act onClick={() => startLink("diagonal")} disabled={n < 3} active={mode.k === "link"}>⤢ কর্ণ / যোগ</Act>
          <Act onClick={startObstacle} disabled={sk.legs.length < 2} active={mode.k === "obstacle"}>▣ বাধা</Act>
          <Act onClick={startFree} active={mode.k === "free"}>✎ হাতে আঁকো</Act>
          {mode.k === "obstacle" && <Act onClick={() => { setMode(sk.closed ? { k: "done" } : { k: "draw" }); setNote(null); }} tone="brand">✓ হয়ে গেছে</Act>}
          <Act onClick={clearAll}>✕ নতুন</Act>
        </div>
      </div>

      {showOut && <OutputSheet sk={sk} units={units} onClose={() => setShowOut(false)} onClear={clearAll} />}
    </div>
  );
}

function turnText(t: number, first: boolean) {
  if (first) return <>দিক {Math.round(((t % 360) + 360) % 360)}°<br /><span className="font-normal text-muted">ছুঁয়ে লিখুন</span></>;
  if (t === 0) return <>সোজা<br /><span className="font-normal text-muted">ছুঁয়ে কোণ লিখুন</span></>;
  if (Math.abs(t) === 180) return <>পিছনে<br /><span className="font-normal text-muted">ছুঁয়ে কোণ লিখুন</span></>;
  return <>{t > 0 ? "ডানে" : "বাঁয়ে"} · কোণ {Math.round((180 - Math.abs(t)) * 10) / 10}°<br /><span className="font-normal text-muted">ছুঁয়ে কোণ লিখুন</span></>;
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
  const d = R.dirOf(value);
  return (
    <div ref={ref} role="slider" aria-label="দিক" aria-valuenow={value}
      className="relative aspect-square w-full max-w-[150px] touch-none select-none rounded-full bg-gradient-to-b from-slate-100 to-slate-200 shadow-inner ring-1 ring-slate-300"
      onPointerDown={(e) => { (e.target as Element).setPointerCapture?.(e.pointerId); pick(e); }}
      onPointerMove={(e) => { if (drag) pick(e); }}
      onPointerUp={() => setDrag(null)} onPointerCancel={() => setDrag(null)}>
      <svg viewBox="-50 -50 100 100" className="absolute inset-0 h-full w-full">
        {[0, 45, 90, 135, 180, 225, 270, 315].map((a) => { const p = R.dirOf(a); return <circle key={a} cx={p[0] * 42} cy={-p[1] * 42} r={a % 90 ? 1.4 : 2.2} fill="#94a3b8" />; })}
        <text x="0" y="-33" textAnchor="middle" fontSize="8" fill="#64748b">{absolute ? "উপর" : "সোজা"}</text>
        {!absolute && <><text x="36" y="3" textAnchor="middle" fontSize="8" fill="#64748b">ডান</text><text x="-36" y="3" textAnchor="middle" fontSize="8" fill="#64748b">বাঁ</text></>}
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
  return (
    <div ref={ref} aria-label="নকশা সরান" className="relative aspect-square w-full max-w-[128px] touch-none select-none rounded-full bg-gradient-to-b from-slate-100 to-slate-200 shadow-inner ring-1 ring-slate-300"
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
      {units === "ft" && !degrees && <div className="mt-0.5 text-right text-[10px] text-muted">ফুট, তারপর ′, তারপর ইঞ্চি{parsed ? ` = ${parsed.toFixed(2)} m` : ""}</div>}
      <div className="mt-1 grid grid-cols-3 gap-1">
        {keys.map((k) => (
          <button key={k} onClick={() => press(k)} className="h-10 rounded-lg bg-slate-100 text-lg font-semibold active:bg-slate-300">{k}</button>
        ))}
      </div>
      <button onClick={onNext} className="mt-1 h-11 w-full rounded-xl bg-sun-400 text-base font-bold text-ink active:bg-sun-500">পরের ↵</button>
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
                {isClose && sk.closeLen != null && Math.abs(sk.closeLen - len) > 0.005 ? ` (মাপা ${fmtLen(sk.closeLen, units)})` : ""}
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
      <div className="pointer-events-none absolute right-2 top-14 rounded bg-white/80 px-1.5 py-0.5 text-[10px] text-muted">ঘর = {step} m</div>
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
  const byDist = () => {
    if (ne.length < 2) return say("দুটো আড়াআড়ি দেওয়াল লাগবে", "warn");
    const a = d1 ? parseLen(d1, units) : ne[0].d, b = d2 ? parseLen(d2, units) : ne[1].d;
    if (a == null || b == null || a < 0 || b < 0) return say("দূরত্ব ঠিক লিখুন", "warn");
    const p = R.placeByGaps(sk, ne[0].edge, a, ne[1].edge, b, cursor, w, l);
    if (!p) return say("এই দুটো দেওয়াল থেকে মাপা যাচ্ছে না", "warn");
    setCursor(() => p); setD1(""); setD2("");
  };
  const field = "w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm tabular-nums";
  return (
    <div className="px-3 pt-2">
      <div className="flex gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none]">
        {R.OBSTACLE_KINDS.map((k) => (
          <button key={k} onClick={() => setKind(k)} className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-semibold ${kind === k ? "bg-brand-600 text-white" : "bg-slate-100"}`}>{OB_LABEL[k]}</button>
        ))}
      </div>
      <div className="mt-1.5 grid grid-cols-[auto_minmax(0,1fr)] gap-3">
        <div className="flex flex-col items-center gap-1">
          <PanStick onMove={(dx, dy) => setCursor((c) => [c[0] + dx, c[1] + dy])} onRelease={() => setCursor((c) => [Math.round(c[0] * 20) / 20, Math.round(c[1] * 20) / 20])} />
          <span className="text-[10px] text-muted">নকশা সরান</span>
        </div>
        <div className="space-y-1.5 text-[12px]">
          <div className="grid grid-cols-3 gap-1">
            {(["চওড়া", "লম্বা", "উঁচু"] as const).map((lab, i) => (
              <label key={lab}><span className="text-[10px] text-muted">{lab}</span>
                <input inputMode="decimal" className={field} value={size[i]} onChange={(e) => { const s = [...size] as [string, string, string]; s[i] = e.target.value; setSize(s); }} />
              </label>
            ))}
          </div>
          {ne.length >= 2 && (
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-1">
              <label><span className="text-[10px] text-muted">{ne[0].label} থেকে ফাঁক</span><input inputMode="decimal" className={field} placeholder={fmtLen(ne[0].d, units)} value={d1} onChange={(e) => setD1(e.target.value)} /></label>
              <label><span className="text-[10px] text-muted">{ne[1].label} থেকে ফাঁক</span><input inputMode="decimal" className={field} placeholder={fmtLen(ne[1].d, units)} value={d2} onChange={(e) => setD2(e.target.value)} /></label>
              <button onClick={byDist} className="rounded-lg bg-slate-100 px-2 py-1.5 font-semibold">সরাও</button>
            </div>
          )}
          <button onClick={() => onPlace(cursor)} className="w-full rounded-xl bg-sun-400 py-2.5 text-sm font-bold">+ এখানে {OB_LABEL[kind]} বসাও</button>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ summary and output

function DonePanel({ sk, clo, est, units }: { sk: R.RoofSketch; clo: R.Closure | null; est: R.Estimate | null; units: U }) {
  if (!clo) return null;
  const d = R.nextDiagonal(sk);
  return (
    <div className="grid grid-cols-3 gap-1.5 px-3 pt-2 text-center">
      <Stat label="ক্ষেত্রফল" value={units === "m" ? `${clo.area.toFixed(1)} m²` : `${Math.round(clo.area / 0.092903)} ft²`} />
      <Stat label="পরিধি" value={fmtLen(clo.perimeter, units)} />
      <Stat label="≈ প্যানেল" value={est ? `${est.panels} · ${est.kw} kW` : "—"} />
      <div className={`col-span-3 rounded-lg px-2 py-1.5 text-[12px] ${clo.ok === true ? "bg-money-50 text-money-600" : clo.ok === false ? "bg-sun-50 text-sun-600" : "bg-slate-50 text-muted"}`}>
        {clo.ok === true ? `মাপ মিলে গেছে ✓ (ফারাক ${Math.round(clo.miss! * 100)} সেমি)` : clo.ok === false ? `মাপ মিলছে না: ফারাক ${fmtLen(clo.miss!, units)}${d ? ` · কর্ণ ${R.letter(d[0])}–${R.letter(d[1])} মাপুন` : ""}` : "শেষ দেওয়াল মাপা হয়নি: সেটা ছুঁয়ে মাপ দিন, তাহলে মিলিয়ে দেখা যাবে"}
      </div>
      <p className="col-span-3 text-[11px] text-muted">কোনো দেওয়াল বা কোণা ছুঁয়ে মাপ বদলানো যায়। প্যানেলের সংখ্যা মোটামুটি আন্দাজ, ছায়া ধরা হয়নি।</p>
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
  return (
    <div className="fixed inset-0 z-20 flex flex-col bg-black/40" onClick={onClose}>
      <div className="mt-auto max-h-[85dvh] overflow-y-auto rounded-t-2xl bg-white p-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between"><h2 className="font-bold">ফলাফল (সার্ভে ফর্মে যা যাবে)</h2><button onClick={onClose} className="px-2 text-xl">×</button></div>
        <table className="mt-2 w-full text-sm">
          <tbody>
            {out.edges.map((e) => <tr key={e.label} className="border-b border-slate-100"><td className="py-1 font-semibold">{e.label}</td><td className="text-right tabular-nums">{fmtLen(e.lengthM, units)}</td></tr>)}
            {out.diagonals.map((e) => <tr key={e.from + e.to} className="border-b border-slate-100 text-violet-700"><td className="py-1">কর্ণ {e.from}–{e.to}</td><td className="text-right tabular-nums">{fmtLen(e.lengthM, units)}</td></tr>)}
            {sk.obstacles.map((o, i) => <tr key={o.id} className="border-b border-slate-100"><td className="py-1">{OB_LABEL[o.kind]} {i + 1}</td><td className="text-right tabular-nums">{fmtLen(o.w, units)} × {fmtLen(o.l, units)} × {fmtLen(o.h, units)}</td></tr>)}
          </tbody>
        </table>
        <details className="mt-3"><summary className="text-sm font-semibold">JSON (roof.edges, roof.diagonals, roof.sketch)</summary>
          <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-slate-900 p-2 text-[10px] text-slate-100">{json}</pre>
        </details>
        <div className="mt-3 flex gap-2">
          <button className="flex-1 rounded-xl bg-brand-600 py-2.5 text-sm font-bold text-white" onClick={async () => { try { await navigator.clipboard.writeText(json); setCopied(true); } catch { /* not allowed */ } }}>{copied ? "কপি হয়েছে ✓" : "JSON কপি করো"}</button>
          <button className="rounded-xl bg-slate-100 px-4 py-2.5 text-sm font-semibold" onClick={onClear}>নতুন নকশা</button>
        </div>
        <p className="mt-2 text-[11px] text-muted">এটা পরীক্ষার সংস্করণ: নকশা শুধু এই ফোনের ব্রাউজারে রাখা থাকে, কোথাও পাঠানো হয় না।</p>
      </div>
    </div>
  );
}
