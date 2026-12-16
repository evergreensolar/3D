"use client";
// Guided roof measuring: the phone tells the engineer each step and checks every answer (lib/survey/guided.ts).
// Wall by wall: lay the phone on the wall (direction from the sensors), then the tape (photo read on the phone, or
// typed). The system asks when something looks wrong, and nothing goes into the sketch while a question is open.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as G from "@/lib/survey/guided";
import * as R from "@/lib/survey/roof-sketch";
import { fmtLen, parseLen } from "@/lib/design/units";
import { shrinkPhoto, BrokenPhoto } from "@/lib/survey/filestore";
import { useT } from "./lang";

type U = "m" | "ft";
type Phase =
  | { p: "intro" }
  | { p: "next"; k: number }
  | { p: "dir"; k: number; back?: boolean }
  | { p: "len"; k: number; back?: boolean }
  | { p: "check"; back?: boolean }
  | { p: "result" };

const L = R.letter;
const buzz = (ms = 20) => { try { navigator.vibrate?.(ms); } catch { /* not on this phone */ } };
const STEADY_MS = 1500;

// ------------------------------------------------------------------ sensors

interface Sample { t: number; rel: number | null; abs: number | null; beta: number | null; gamma: number | null; pose: G.Pose }
type IOSEvent = DeviceOrientationEvent & { webkitCompassHeading?: number };

/** The phone's direction, live. `capture` = the average of the last steady second and a half. */
function useOrientation(on: boolean) {
  const buf = useRef<Sample[]>([]);
  const last = useRef<Sample>({ t: 0, rel: null, abs: null, beta: null, gamma: null, pose: "tilted" });
  const session = useRef(`${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`);
  const [live, setLive] = useState<Sample & { steady: number; seen: { rel: boolean; abs: boolean } }>({ t: 0, rel: null, abs: null, beta: null, gamma: null, pose: "tilted", steady: 0, seen: { rel: false, abs: false } });
  const seen = useRef({ rel: false, abs: false });

  useEffect(() => {
    if (!on) return;
    const push = (s: Partial<Sample>) => {
      const t = performance.now();
      const v = { ...last.current, ...s, t };
      last.current = v;
      buf.current.push(v);
      while (buf.current.length && buf.current[0].t < t - 2500) buf.current.shift();
    };
    // flat: the heading of the phone's top; upright on a wall: the heading its back faces
    const rel = (e: IOSEvent) => {
      if (e.alpha == null) return;
      const p = G.phonePose(e.alpha, e.beta, e.gamma);
      if (e.webkitCompassHeading != null) { seen.current.abs = true; push({ abs: e.webkitCompassHeading }); }
      if (e.absolute === true) { seen.current.abs = true; push({ abs: p.heading, beta: e.beta, gamma: e.gamma, pose: p.pose }); return; }
      seen.current.rel = true;
      push({ rel: p.heading, beta: e.beta, gamma: e.gamma, pose: p.pose });
    };
    const abs = (e: DeviceOrientationEvent) => {
      if (e.alpha == null) return;
      seen.current.abs = true;
      const p = G.phonePose(e.alpha, e.beta ?? last.current.beta, e.gamma ?? last.current.gamma);
      push({ abs: p.heading, beta: e.beta ?? last.current.beta, gamma: e.gamma ?? last.current.gamma, pose: p.pose });
    };
    // the gyroscope's zero may move while the app is hidden: from then on it is a new session
    const vis = () => { if (document.visibilityState === "hidden") session.current = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`; };
    window.addEventListener("deviceorientation", rel as EventListener);
    window.addEventListener("deviceorientationabsolute", abs as EventListener);
    document.addEventListener("visibilitychange", vis);
    const tick = setInterval(() => {
      const now = performance.now();
      const win = buf.current.filter((s) => s.t >= now - STEADY_MS);
      let steady = 0;
      // steady = flat (or upright on the wall), held the same way, and the heading has not moved for the whole window
      const pose = last.current.pose;
      for (let i = buf.current.length - 1; i >= 0; i--) {
        const s = buf.current[i];
        if (pose === "tilted" || s.pose !== pose) break;
        const part = buf.current.slice(i).map((x) => (x.rel ?? x.abs)).filter((x): x is number => x != null);
        if (part.length && G.circSpread(part) > 1) break;
        steady = now - s.t;
      }
      setLive({ ...last.current, steady: win.length >= 4 ? steady : 0, seen: { ...seen.current } });
    }, 120);
    return () => {
      window.removeEventListener("deviceorientation", rel as EventListener);
      window.removeEventListener("deviceorientationabsolute", abs as EventListener);
      document.removeEventListener("visibilitychange", vis);
      clearInterval(tick);
    };
  }, [on]);

  const capture = useCallback((): G.Cap | null => {
    const now = performance.now();
    const pose = last.current.pose;
    if (pose === "tilted") return null;
    const win = buf.current.filter((s) => s.t >= now - STEADY_MS && s.pose === pose);
    const rels = win.map((s) => s.rel).filter((x): x is number => x != null);
    const abss = win.map((s) => s.abs).filter((x): x is number => x != null);
    const rel = G.circMean(rels), abs = G.circMean(abss);
    if (rel == null && abs == null) return null;
    return { rel: rel == null ? null : Math.round(rel * 100) / 100, abs: abs == null ? null : Math.round(abs * 10) / 10, absSpread: abss.length ? Math.round(G.circSpread(abss) * 10) / 10 : null, t: Date.now(), session: session.current, pose };
  }, []);

  return { live, capture };
}

async function askPermission(): Promise<boolean> {
  const D = (window as Window & { DeviceOrientationEvent?: { requestPermission?: () => Promise<string> } }).DeviceOrientationEvent;
  if (D?.requestPermission) { try { return (await D.requestPermission()) === "granted"; } catch { return false; } }
  return true;
}

// ------------------------------------------------------------------ storage

const store = (key: string) => `evg.guided.v1:${key}`;
function loadRun(key: string): { run: G.Run; phase: Phase } | null {
  try {
    const v = JSON.parse(localStorage.getItem(store(key)) || "null");
    if (v && v.run?.v === 1 && Array.isArray(v.run.walls)) return v;
  } catch { /* fresh */ }
  return null;
}

// ------------------------------------------------------------------ the guide

export default function GuidedMeasure({ storeKey, units, onDone, onClose, savePhoto }: {
  storeKey: string; units: U;
  onDone: (s: R.RoofSketch, notes: string[]) => void;
  onClose: () => void;
  /** Keep the tape photo of wall k with the survey (null removes it); returns the file slot. */
  savePhoto?: (k: number, blob: Blob | null) => Promise<string | null>;
}) {
  const t = useT();
  const saved = useRef(loadRun(storeKey));
  const [run, setRun] = useState<G.Run>(saved.current?.run ?? G.newRun());
  // always through the start screen: a tap there is what lets an iPhone share its sensors
  const [phase, setPhase] = useState<Phase>({ p: "intro" });
  const [resumed] = useState(!!saved.current && saved.current.run.walls.some((w) => w.cap || w.len != null));
  const [sensorsOn, setSensorsOn] = useState(false);
  const { live, capture } = useOrientation(sensorsOn);
  const [ask, setAsk] = useState<{ qs: G.Question[]; then: () => void; redo: () => void } | null>(null);

  useEffect(() => {
    if (phase.p === "intro") return; // keep the saved place until the engineer carries on
    try { localStorage.setItem(store(storeKey), JSON.stringify({ run, phase })); } catch { /* full */ }
  }, [run, phase, storeKey]);

  const wallName = (k: number, r: G.Run = run) => `${L(k)} → ${r.closed && k === r.walls.length - 1 ? "A" : L(k + 1)}`;
  const fmt = (m: number) => fmtLen(m, units);

  const start = async () => {
    // refused: carry on anyway; with no readings the step itself says so and points back to the joystick
    if (!(await askPermission())) alert(t("সেন্সরের অনুমতি পাওয়া গেল না। ফোনের সেটিংসে Motion & Orientation চালু করুন।", "The sensor permission was refused. Turn on Motion & Orientation in the phone's settings."));
    setSensorsOn(true);
    const was = saved.current?.phase;
    setPhase(was && was.p !== "intro" ? was : { p: "dir", k: 0 });
  };
  useEffect(() => { if (phase.p !== "intro" && phase.p !== "result") setSensorsOn(true); }, [phase.p]);

  const restart = async () => {
    if (!confirm(t("সব মাপ মুছে নতুন করে শুরু করবেন?", "Delete every reading and start again?"))) return;
    if (savePhoto) for (let k = 0; k < run.walls.length; k++) if (run.walls[k].photo) await savePhoto(k, null).catch(() => null);
    saved.current = null;
    setRun(G.newRun()); setPhase({ p: "dir", k: 0 });
  };

  /** Ask the questions that are not yet answered; `then` runs when every one is answered "it is right". */
  const askOr = (r: G.Run, qs: G.Question[], then: () => void, redo: () => void) => {
    const open = G.openQuestions(r, qs);
    if (!open.length) { then(); return; }
    buzz(60);
    setAsk({ qs: open, then, redo });
  };

  // ---------- after a step: where next
  const afterDir = (r: G.Run, k: number, back?: boolean) => {
    const go = () => setPhase(back ? { p: "result" } : r.walls[k].len != null ? (r.closed && k === r.walls.length - 1 ? { p: "check" } : { p: "next", k: k + 1 }) : { p: "len", k });
    askOr(r, k >= 1 ? G.cornerQuestions(r, k) : [], go, () => setPhase({ p: "dir", k, back }));
  };
  const afterLen = (r: G.Run, k: number, back?: boolean) => {
    const go = () => setPhase(back ? { p: "result" } : r.closed && k === r.walls.length - 1 ? { p: "check" } : { p: "next", k: k + 1 });
    askOr(r, G.lengthQuestions(r, k), go, () => setPhase({ p: "len", k, back }));
  };

  /** A reading turned into the wall's direction (upright: a quarter turn to the next corner's side). */
  const toWall = (c: G.Cap | null): G.Cap | null => {
    if (!c || c.pose !== "upright") return c;
    const sd = run.side ?? 1;
    return { ...c, rel: c.rel == null ? null : G.wallHeading(c.rel, "upright", sd), abs: c.abs == null ? null : G.wallHeading(c.abs, "upright", sd) };
  };
  const takeDir = (k: number, back?: boolean) => {
    const c = toWall(capture());
    if (!c) return;
    buzz(120);
    const walls = run.walls.slice();
    walls[k] = { ...walls[k], cap: c };
    const r = { ...run, walls };
    setRun(r);
    afterDir(r, k, back);
  };
  const setLen = (k: number, len: number, from: "photo" | "typed", read: number | null, photo: string | null | undefined, back?: boolean) => {
    const walls = run.walls.slice();
    walls[k] = { ...walls[k], len: Math.round(len * 1000) / 1000, lenFrom: from, read, ...(photo !== undefined ? { photo: photo ?? undefined } : {}) };
    const r = { ...run, walls, accepted: run.accepted.filter((a) => !a.endsWith(`-${k}`)) };
    setRun(r);
    afterLen(r, k, back);
  };
  const nextWall = (k: number, toA: boolean) => {
    const walls = run.walls.length > k ? run.walls.slice(0, k + 1) : [...run.walls, { cap: null, len: null }];
    setRun({ ...run, walls, closed: toA });
    setPhase({ p: "dir", k });
  };
  /** The corner reached is corner A itself: the last wall measured already closes the roof (no more walls). */
  const closeHere = (k: number) => {
    setRun({ ...run, walls: run.walls.slice(0, k), closed: true });
    setPhase({ p: "check" });
  };
  const takeCheck = (back?: boolean) => {
    const c = toWall(capture());
    if (!c) return;
    buzz(120);
    setRun({ ...run, check: c });
    setPhase({ p: "result" });
    void back;
  };

  const result = useMemo(() => (phase.p === "result" ? G.finish(run) : null), [phase.p, run]);

  const finishUp = () => {
    if (!result?.sketch) return;
    const notes = result.questions.filter((q) => q.tone !== "ask" || run.accepted.includes(q.id)).map((q) => t(q.bn, q.en));
    try { localStorage.removeItem(store(storeKey)); } catch { /* ignore */ }
    onDone(result.sketch, notes);
  };

  // ------------------------------------------------------------------ screens
  const k = "k" in phase ? phase.k : 0;
  const total = run.walls.length;
  return (
    <div className="fixed inset-0 z-30 flex flex-col bg-white" data-guided={phase.p}>
      <header className="flex items-center gap-2 border-b border-slate-200 px-3 py-2">
        <button onClick={onClose} className="rounded-lg bg-slate-100 px-2.5 py-1 text-sm font-semibold">‹ {t("নকশা", "Sketch")}</button>
        <div className="min-w-0 flex-1">
          <div className="truncate font-bold">{t("গাইডেড মাপ", "Guided measuring")}</div>
          <div className="truncate text-[11px] text-muted">{phase.p === "intro" ? t("ফোন যা বলবে, তাই করুন", "Do what the phone says") : phase.p === "result" ? t("ফলাফল ও যাচাই", "Result and checks") : phase.p === "check" ? t("শেষ যাচাই", "Final check") : t(`দেওয়াল ${k + 1}: ${wallName(k)}`, `Wall ${k + 1}: ${wallName(k)}`)}</div>
        </div>
        {phase.p !== "intro" && <button onClick={restart} className="rounded-lg px-2 py-1 text-xs text-red-600">{t("নতুন করে", "Start again")}</button>}
      </header>

      <div className="relative min-h-0 flex-1 overflow-y-auto">
        {phase.p !== "intro" && phase.p !== "result" && <LiveDrawing run={run} at={phase.p === "check" ? 0 : k} />}

        {phase.p === "intro" && (
          <div className="space-y-3 p-4 text-[15px] leading-relaxed">
            <p className="font-semibold">{t("কী লাগবে: এই ফোন আর একটা মাপার ফিতে।", "You need: this phone and a measuring tape.")}</p>
            <ol className="list-decimal space-y-2 pl-5">
              <li>{t("কোণা A বেছে নিন (যে কোনো একটা কোণা)। সেখান থেকে ঘড়ির কাঁটার দিকে বা উল্টো দিকে, যেদিকে সুবিধা, প্রতিটা দেওয়াল ধরে এগোবেন।", "Choose corner A (any corner). From there go round the roof wall by wall, whichever way is easier.")}</li>
              <li>{t("প্রতিটা দেওয়ালে ফোনটা দুভাবে রাখা যায়: (ক) পাঁচিলের উপর শুইয়ে, লম্বা ধারটা দেওয়াল বরাবর, উপরের দিক পরের কোণার দিকে; অথবা (খ) দেওয়ালের দিকে মুখ করে দাঁড়িয়ে ফোনের পিঠটা দেওয়ালে চেপে খাড়া করে ধরে। ফোন নিজে দিক মেপে নেবে।", "On each wall hold the phone either way: (a) flat on the parapet top, its long edge along the wall, its top towards the next corner; or (b) stand facing the wall and press the phone's back flat on it, upright. The phone measures the direction.")}</li>
              <li>{t("তারপর ফিতে দিয়ে দেওয়ালটা মাপবেন, আর কোণায় ফিতের দাগে আঙুল রেখে ছবি তুলবেন। ফোন সংখ্যাটা পড়ে নেবে, আপনি শুধু মিলিয়ে দেখবেন।", "Then measure the wall with the tape and photograph the tape at the corner, your finger on the mark. The phone reads the number; you only confirm it.")}</li>
              <li>{t("শেষে ফোনটা আবার প্রথম দেওয়ালে রাখবেন: এতে সেন্সরের ভুল ধরা পড়ে আর বাদ যায়।", "At the end, put the phone back on the first wall: this catches the sensor's error and takes it out.")}</li>
            </ol>
            <p className="rounded-xl bg-sun-50 p-3 text-[13px] text-sun-700">{t("কিছু ভুল মনে হলে ফোন নিজেই প্রশ্ন করবে। সব প্রশ্নের উত্তর না দেওয়া পর্যন্ত নকশায় কিছু বসবে না।", "If something looks wrong the phone asks. Nothing goes into the sketch until every question is answered.")}</p>
            {resumed && <p className="rounded-xl bg-slate-50 p-3 text-[13px]">{t("আগের মাপ রাখা আছে: সেখান থেকেই চলবে।", "Earlier readings are kept: it carries on from there.")}</p>}
            <button onClick={start} className="w-full rounded-xl bg-brand-600 py-3.5 text-base font-bold text-white">{resumed ? t("চালিয়ে যান", "Carry on") : t("শুরু করুন", "Start")}</button>
          </div>
        )}

        {phase.p === "next" && (
          <div className="space-y-3 p-4">
            <p className="text-[15px] font-semibold">{t(`আপনি কোণা ${L(phase.k)}-তে। এখান থেকে দেওয়াল কোথায় যাচ্ছে?`, `You are at corner ${L(phase.k)}. Where does the wall go from here?`)}</p>
            <button onClick={() => nextWall(phase.k, false)} className="w-full rounded-xl bg-brand-600 py-3.5 text-base font-bold text-white">{t(`নতুন কোণা ${L(phase.k + 1)}-র দিকে`, `To a new corner ${L(phase.k + 1)}`)}</button>
            {phase.k >= 3 && <button onClick={() => closeHere(phase.k)} className="w-full rounded-xl bg-money-600 py-3.5 text-base font-bold text-white" data-close-here>{t(`✓ এই কোণাটাই A: সব দেওয়াল মাপা হয়ে গেছে`, `✓ This corner is A: every wall is measured`)}</button>}
            {phase.k >= 2 && <button onClick={() => nextWall(phase.k, true)} className="w-full rounded-xl bg-white py-3.5 text-base font-bold ring-2 ring-brand-600">{t(`আরও একটা দেওয়াল আছে: ${L(phase.k)} থেকে সোজা A-তে (শেষ দেওয়াল)`, `One more wall: from ${L(phase.k)} straight to A (the last wall)`)}</button>}
            {phase.k >= 3 && <p className="text-[12px] text-muted">{t(`ছাদে ${phase.k}টা কোণা থাকলে প্রথমটা বাছুন: শেষ দেওয়ালটা ইতিমধ্যে A-তে এসে মিলেছে।`, `If the roof has ${phase.k} corners, pick the first: the last wall already ended at A.`)}</p>}
          </div>
        )}

        {(phase.p === "dir" || phase.p === "check") && (
          <DirStep live={live} side={run.side ?? 1} setSide={(sd) => setRun((r) => ({ ...r, side: sd }))} next={phase.p === "check" ? "B" : phase.k === run.walls.length - 1 && run.closed ? "A" : L(phase.k + 1)} title={phase.p === "check" ? t("শেষ যাচাই: ফোনটা আবার প্রথম দেওয়াল A → B-র উপর রাখুন, ঠিক প্রথমবারের মতো (উপরের দিক B-র দিকে)।", "Final check: put the phone back on the first wall A → B, exactly as the first time (top towards B).")
            : t(`কোণা ${L(phase.k)}-র কাছে দেওয়াল ${wallName(phase.k)}: ফোনটা পাঁচিলের উপর শুইয়ে রাখুন (উপরের দিক ${phase.k === run.walls.length - 1 && run.closed ? "A" : L(phase.k + 1)}-র দিকে), অথবা দেওয়ালের দিকে মুখ করে ফোনের পিঠ দেওয়ালে চেপে খাড়া করে ধরুন।`, `Near corner ${L(phase.k)}, wall ${wallName(phase.k)}: lay the phone flat on the wall top (its top towards ${phase.k === run.walls.length - 1 && run.closed ? "A" : L(phase.k + 1)}), or face the wall and press the phone's back flat on it, upright.`)}
            onTake={() => (phase.p === "check" ? takeCheck(phase.back) : takeDir(phase.k, phase.back))}
            onSkip={phase.p === "check" ? () => setPhase({ p: "result" }) : undefined}
            onBack={phase.p === "dir" && !phase.back && phase.k >= 1 && !run.walls[phase.k]?.cap ? () => setPhase({ p: "next", k: phase.k }) : undefined}
            noSensor={sensorsOn && !live.seen.rel && !live.seen.abs} />
        )}

        {phase.p === "len" && (
          <LenStep key={`len-${phase.k}-${run.walls[phase.k]?.len ?? "x"}`} name={wallName(phase.k)} units={units} fmt={fmt}
            onSet={async (len, from, read, blob) => {
              let slot: string | null | undefined;
              if (blob && savePhoto) slot = await savePhoto(phase.k, blob).catch(() => null);
              setLen(phase.k, len, from, read, slot, phase.back);
            }} />
        )}

        {phase.p === "result" && result && (
          <ResultStep run={run} result={result} fmt={fmt}
            accept={(id) => setRun({ ...run, accepted: [...run.accepted, id] })}
            redo={(q) => { const r = q.redo; if (!r) return; setPhase(r.what === "check" ? { p: "check", back: true } : r.what === "dir" ? { p: "dir", k: r.wall, back: true } : { p: "len", k: r.wall, back: true }); }}
            redoWall={(kk) => setPhase({ p: "len", k: kk, back: true })}
            done={finishUp} />
        )}
      </div>

      {ask && (
        <div className="fixed inset-0 z-40 flex items-end bg-black/40 p-3" role="dialog" aria-label={t("প্রশ্ন", "Question")}>
          <div className="w-full space-y-3 rounded-2xl bg-white p-4 shadow-xl">
            <div className="text-sm font-bold text-sun-700">❓ {t("একটু দেখে নিন", "Please check")}</div>
            {ask.qs.map((q) => <p key={q.id} className="text-[15px] leading-snug">{t(q.bn, q.en)}</p>)}
            <div className="flex gap-2">
              <button onClick={() => { const f = ask.redo; setAsk(null); f(); }} className="flex-1 rounded-xl bg-brand-600 py-3 font-bold text-white">{t("আবার মাপি", "Measure again")}</button>
              <button onClick={() => { const f = ask.then; setRun((r) => ({ ...r, accepted: [...r.accepted, ...ask.qs.map((q) => q.id)] })); setAsk(null); f(); }} className="flex-1 rounded-xl bg-slate-100 py-3 font-semibold">{t("হ্যাঁ, এটাই ঠিক", "Yes, it is right")}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ pieces

function LiveDrawing({ run, at }: { run: G.Run; at: number }) {
  const { pts, guessed } = G.livePoints(run);
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const pad = 2;
  const x0 = Math.min(...xs) - pad, x1 = Math.max(...xs) + pad, y0 = Math.min(...ys) - pad, y1 = Math.max(...ys) + pad;
  const w = Math.max(x1 - x0, 6), h = Math.max(y1 - y0, 6);
  const sw = Math.max(w, h) / 80;
  return (
    <svg viewBox={`${x0} ${-y1} ${w} ${h}`} className="h-40 w-full bg-slate-50" aria-label="sketch">
      {pts.slice(1).map((p, i) => (
        <line key={i} x1={pts[i][0]} y1={-pts[i][1]} x2={p[0]} y2={-p[1]} stroke={i === at ? "#f5a300" : guessed[i] ? "#94a3b8" : "#0f1e45"} strokeWidth={sw * (i === at ? 2.4 : 1.6)} strokeDasharray={guessed[i] ? `${sw * 3} ${sw * 2}` : undefined} />
      ))}
      {pts.map((p, i) => (i === pts.length - 1 && run.closed ? null : (
        <text key={`t${i}`} x={p[0]} y={-p[1] - sw * 3} fontSize={sw * 9} textAnchor="middle" fontWeight={700} fill="#0f1e45">{L(i)}</text>
      )))}
    </svg>
  );
}

function DirStep({ live, title, onTake, onSkip, onBack, noSensor, side, setSide, next }: {
  live: { beta: number | null; gamma: number | null; steady: number; rel: number | null; abs: number | null; pose: G.Pose };
  title: string; onTake: () => void; onSkip?: () => void; noSensor: boolean;
  /** Back to "where does the wall go" (a wall chosen by mistake, not measured yet). */
  onBack?: () => void;
  /** Upright on the wall: the next corner is on the engineer's right (1) or left (-1). */
  side: 1 | -1; setSide: (s: 1 | -1) => void; next: string;
}) {
  const t = useT();
  const [armed, setArmed] = useState(false);
  const upright = live.pose === "upright";
  const flat = live.pose !== "tilted"; // held right: flat on the wall top, or upright on the wall
  const steady = Math.min(1, live.steady / STEADY_MS);
  const took = useRef(false);
  useEffect(() => { took.current = false; }, [title]);
  useEffect(() => {
    if (!armed || took.current) return;
    if (live.steady >= STEADY_MS) { took.current = true; setArmed(false); onTake(); }
  }, [armed, live.steady, onTake]);
  // the bubble: lying flat, how level it is; upright, how far from straight up (the ball runs down when the top leans back)
  const upPart = live.beta != null && live.gamma != null ? Math.cos(live.beta * Math.PI / 180) * Math.cos(live.gamma * Math.PI / 180) : 0;
  const bx = upright ? 0 : Math.max(-1, Math.min(1, (live.gamma ?? 0) / 20)), by = upright ? Math.max(-1, Math.min(1, upPart / 0.34)) : Math.max(-1, Math.min(1, (live.beta ?? 0) / 20));
  return (
    <div className="space-y-3 p-4">
      <p className="text-[15px] font-semibold leading-snug">{title}</p>
      <div className="flex items-center gap-4">
        <div className={`relative h-24 w-24 shrink-0 rounded-full ring-2 ${flat ? "bg-money-50 ring-money-500" : "bg-red-50 ring-red-400"}`} aria-label={t("সমতল", "Level")}>
          <div className="absolute left-1/2 top-1/2 h-6 w-6 -translate-x-1/2 -translate-y-1/2 rounded-full ring-1 ring-slate-300" />
          <div className={`absolute h-5 w-5 rounded-full ${flat ? "bg-money-500" : "bg-red-500"}`} style={{ left: `calc(50% + ${bx * 38}px - 10px)`, top: `calc(50% + ${by * 38}px - 10px)` }} />
        </div>
        <div className="min-w-0 flex-1 text-[13px] leading-snug">
          {noSensor ? <p className="font-semibold text-red-600">{t("এই ফোনে দিক মাপার সেন্সর পাওয়া যাচ্ছে না। নকশায় ফিরে জয়স্টিক দিয়ে আঁকুন।", "No direction sensor found on this phone. Go back to the sketch and draw with the joystick.")}</p>
            : !flat ? <p className="font-semibold text-red-600" data-pose="tilted">{t("ফোনটা পাঁচিলের উপর সমান করে শোয়ান, অথবা পিঠটা দেওয়ালে চেপে একদম খাড়া করে ধরুন।", "Lay the phone flat on the wall top, or press its back flat on the wall, straight up.")}</p>
            : upright ? <p className="font-semibold text-money-600" data-pose="upright">{t("দেওয়ালে খাড়া ✓", "Upright on the wall ✓")}</p>
            : <p className="text-money-600" data-pose="flat">{t("সমান আছে ✓", "Level ✓")}</p>}
          <p className="mt-1 font-mono text-[11px] text-muted">{live.rel != null ? `gyro ${live.rel.toFixed(1)}°` : "gyro –"} · {live.abs != null ? `${t("কম্পাস", "compass")} ${live.abs.toFixed(0)}°` : t("কম্পাস –", "compass –")}</p>
        </div>
      </div>
      {upright && (
        <div className="rounded-xl bg-slate-50 p-2.5" data-side>
          <p className="text-[13px] font-semibold">{t(`দেওয়ালের দিকে মুখ করে দাঁড়ালে কোণা ${next} আপনার কোন দিকে?`, `Facing the wall, which side is corner ${next} on?`)}</p>
          <div className="mt-1.5 grid grid-cols-2 gap-2">
            {([[-1, t("⬅ বাঁদিকে", "⬅ Left")], [1, t("ডানদিকে ➡", "Right ➡")]] as const).map(([v, lab]) => (
              <button key={v} onClick={() => setSide(v)} aria-pressed={side === v}
                className={`rounded-lg py-2 text-sm font-bold ${side === v ? "bg-brand-600 text-white" : "bg-white ring-1 ring-slate-300"}`}>{lab}</button>
            ))}
          </div>
          <p className="mt-1 text-[11px] text-muted">{t("পুরো ছাদ ঘোরার সময় এটা একই থাকে।", "It stays the same all the way round the roof.")}</p>
        </div>
      )}
      {armed ? (
        <div className="space-y-1">
          <div className="h-3 overflow-hidden rounded-full bg-slate-200"><div className="h-full bg-sun-400 transition-[width]" style={{ width: `${steady * 100}%` }} /></div>
          <p className="text-center text-sm font-semibold">{t("নড়াবেন না… মাপা হচ্ছে", "Don't move it… measuring")}</p>
          <button onClick={() => setArmed(false)} className="w-full rounded-xl bg-slate-100 py-2.5 text-sm font-semibold">{t("থামুন", "Stop")}</button>
        </div>
      ) : (
        <button onClick={() => setArmed(true)} disabled={noSensor} className="w-full rounded-xl bg-sun-400 py-4 text-lg font-bold text-ink disabled:opacity-40" data-take-dir>
          📱 {t("ফোন রেখেছি, দিক নাও", "Phone is on the wall: take the direction")}
        </button>
      )}
      {onSkip && <button onClick={onSkip} className="w-full rounded-xl py-2 text-sm text-muted underline">{t("এই যাচাই বাদ দিন", "Skip this check")}</button>}
      {onBack && <button onClick={onBack} className="w-full rounded-xl py-2 text-sm font-semibold text-brand-700 underline" data-dir-back>{t("↶ ভুল হয়েছে: আগের প্রশ্নে ফিরুন (এই কোণাটাই A হলে সেখানে বলুন)", "↶ Wrong choice: back to the last question (say there if this corner is A)")}</button>}
    </div>
  );
}

function LenStep({ name, units, fmt, onSet }: {
  name: string; units: U; fmt: (m: number) => string;
  onSet: (len: number, from: "photo" | "typed", read: number | null, blob: Blob | null) => void | Promise<void>;
}) {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  const [photo, setPhoto] = useState<{ blob: Blob; url: string } | null>(null);
  const [tap, setTap] = useState<{ x: number; y: number } | null>(null);
  const [reading, setReading] = useState<"idle" | "busy" | "failed">("idle");
  const [cands, setCands] = useState<string[]>([]);
  const [picked, setPicked] = useState<string | null>(null);
  const [needM, setNeedM] = useState(false);
  const [value, setValue] = useState<number | null>(null);
  const [read, setRead] = useState<number | null>(null);
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { import("@/lib/survey/tape-ocr").then((m) => m.warmUp()).catch(() => {}); }, []);
  useEffect(() => () => { if (photo) URL.revokeObjectURL(photo.url); }, [photo]);

  const take = async (f?: File) => {
    if (!f) return;
    try {
      const blob = await shrinkPhoto(f);
      setPhoto({ blob, url: URL.createObjectURL(blob) });
      setTap(null); setCands([]); setPicked(null); setValue(null); setRead(null); setNeedM(false); setReading("idle");
    } catch (e) {
      alert(e instanceof BrokenPhoto ? t("ছবিটা ঠিকমতো আসেনি, আবার তুলুন।", "The photo did not come through, take it again.") : t("ছবি রাখা গেল না।", "The photo could not be kept."));
    } finally { if (input.current) input.current.value = ""; }
  };
  const onTap = async (e: React.MouseEvent<HTMLImageElement>) => {
    if (!photo) return;
    const r = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    setTap({ x, y }); setCands([]); setPicked(null); setValue(null); setNeedM(false); setReading("busy");
    try {
      const { readTape } = await import("@/lib/survey/tape-ocr");
      const found = await readTape(photo.blob, x, y);
      setCands(found.map((f) => f.text));
      setReading(found.length ? "idle" : "failed");
    } catch { setReading("failed"); }
  };
  const pick = (s: string, metres?: number) => {
    setPicked(s);
    const r = G.tapeToMetres(s, metres);
    if (r.askMetres) { setNeedM(true); setValue(null); return; }
    setNeedM(false); setValue(r.m); setRead(r.m);
  };
  const typed = parseLen(text, units);
  const confirm = async (len: number, from: "photo" | "typed") => {
    setBusy(true);
    try { await onSet(len, from, read, photo?.blob ?? null); } finally { setBusy(false); }
  };

  return (
    <div className="space-y-3 p-4">
      <p className="text-[15px] font-semibold leading-snug">{t(`ফিতে দিয়ে দেওয়াল ${name} মাপুন: ফিতের ০ প্রথম কোণায়। শেষ কোণায় ফিতের যে দাগ পড়ছে, সেখানে আঙুল রেখে ছবি তুলুন।`, `Measure wall ${name} with the tape: 0 at the first corner. At the far corner put your finger on the tape's mark and take a photo.`)}</p>
      <input ref={input} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => take(e.target.files?.[0])} data-tape-input />
      {!photo && !typing && (
        <div className="space-y-2">
          <button onClick={() => input.current?.click()} className="w-full rounded-xl bg-sun-400 py-4 text-lg font-bold text-ink">📷 {t("ফিতের ছবি তুলুন", "Photograph the tape")}</button>
          <button onClick={() => setTyping(true)} className="w-full rounded-xl bg-slate-100 py-3 text-sm font-semibold">⌨ {t("ছবি ছাড়া নিজে লিখব", "Type it without a photo")}</button>
        </div>
      )}
      {photo && !typing && (
        <div className="space-y-2">
          <p className="text-[13px] font-semibold">{tap ? t("এই জায়গাটা পড়া হচ্ছে। অন্য জায়গা হলে আবার ছোঁয়ান।", "Reading this spot. Tap again if it is elsewhere.") : t("ছবিতে আঙুল / দাগ যেখানে, সেখানে ছোঁয়ান।", "Tap the photo where the finger / mark is.")}</p>
          <div className="relative">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={photo.url} alt={t("ফিতের ছবি", "Tape photo")} onClick={onTap} className="w-full rounded-xl" data-tape-photo />
            {tap && <span className="pointer-events-none absolute h-10 w-10 -translate-x-1/2 -translate-y-1/2 rounded-full border-4 border-sun-400" style={{ left: `${tap.x * 100}%`, top: `${tap.y * 100}%` }} />}
          </div>
          {reading === "busy" && <p className="text-center text-sm">{t("পড়া হচ্ছে… (প্রথমবার কয়েক সেকেন্ড লাগে)", "Reading… (the first time takes a few seconds)")}</p>}
          {reading === "failed" && <p className="rounded-lg bg-sun-50 p-2 text-[13px] text-sun-700">{t("সংখ্যাটা পড়া গেল না। আঙুলের ঠিক পাশের সংখ্যায় ছোঁয়ান, বা কাছ থেকে আবার ছবি তুলুন, বা নিজে লিখুন।", "Could not read the number. Tap the number right next to the finger, take a closer photo, or type it.")}</p>}
          {cands.length > 0 && !needM && (
            <div>
              <p className="text-[13px]">{t("আঙুলের কাছের সংখ্যা কোনটা?", "Which is the number at the finger?")}</p>
              <div className="mt-1 flex flex-wrap gap-2">
                {cands.map((c) => <button key={c} onClick={() => pick(c)} className={`rounded-xl px-4 py-2 font-mono text-lg font-bold ${picked === c ? "bg-brand-600 text-white" : "bg-slate-100"}`}>{c}</button>)}
              </div>
            </div>
          )}
          {needM && (
            <div>
              <p className="text-[13px] font-semibold">{t(`ফিতেতে ${picked} সেমি-র আগে কত মিটার পার হয়েছে?`, `How many whole metres before the ${picked} cm?`)}</p>
              <div className="mt-1 grid grid-cols-6 gap-1.5">
                {Array.from({ length: 30 }, (_, i) => <button key={i} onClick={() => pick(picked!, i)} className="rounded-lg bg-slate-100 py-2 font-bold">{i}</button>)}
              </div>
            </div>
          )}
          {value != null && (
            <div className="rounded-xl bg-money-50 p-3 ring-1 ring-money-500/30">
              <p className="text-center text-2xl font-bold">{name} = {fmt(value)}</p>
              <div className="mt-2 flex gap-2">
                <button onClick={() => confirm(value, "photo")} disabled={busy} className="flex-1 rounded-xl bg-brand-600 py-3 font-bold text-white">✓ {t("ঠিক আছে", "Correct")}</button>
                <button onClick={() => { setTyping(true); setText(units === "m" ? value.toFixed(2) : ""); }} className="rounded-xl bg-white px-4 py-3 font-semibold ring-1 ring-slate-300">{t("বদলাই", "Change")}</button>
              </div>
            </div>
          )}
          <div className="flex gap-2">
            <button onClick={() => input.current?.click()} className="flex-1 rounded-xl bg-slate-100 py-2.5 text-sm font-semibold">📷 {t("আবার ছবি", "Photo again")}</button>
            <button onClick={() => setTyping(true)} className="flex-1 rounded-xl bg-slate-100 py-2.5 text-sm font-semibold">⌨ {t("নিজে লিখব", "Type it")}</button>
          </div>
        </div>
      )}
      {typing && (
        <div className="space-y-2">
          <label className="block text-[13px] font-semibold">{t(`দেওয়াল ${name}-এর মাপ`, `Length of wall ${name}`)} ({units === "m" ? t("মিটার, যেমন 8.04", "metres, e.g. 8.04") : t("ফুট′ইঞ্চি, যেমন 26'4", "feet'inches, e.g. 26'4")})
            <input autoFocus value={text} onChange={(e) => setText(e.target.value)} inputMode="decimal" className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-3 font-mono text-2xl" data-len-input />
          </label>
          {typed != null && <p className="text-center text-sm">= {fmt(typed)}</p>}
          <div className="flex gap-2">
            <button onClick={() => typed != null && confirm(typed, "typed")} disabled={typed == null || !(typed > 0) || busy} className="flex-1 rounded-xl bg-brand-600 py-3 font-bold text-white disabled:opacity-40">✓ {t("এই মাপ", "Use this")}</button>
            <button onClick={() => setTyping(false)} className="rounded-xl bg-slate-100 px-4 py-3 font-semibold">{t("বাতিল", "Cancel")}</button>
          </div>
        </div>
      )}
    </div>
  );
}

function ResultStep({ run, result, fmt, accept, redo, redoWall, done }: {
  run: G.Run; result: G.Result; fmt: (m: number) => string;
  accept: (id: string) => void; redo: (q: G.Question) => void; redoWall: (k: number, what: "dir" | "len") => void; done: () => void;
}) {
  const t = useT();
  const open = G.openQuestions(run, result.questions);
  const s = result.sketch;
  const pts = s ? R.points(s) : [];
  const tr = G.turns(run);
  return (
    <div className="space-y-3 p-4">
      {s && <ResultDrawing s={s} />}
      <div className="space-y-2">
        {result.questions.map((q) => {
          const isOpen = open.some((o) => o.id === q.id);
          return (
            <div key={q.id} className={`rounded-xl p-3 text-[14px] leading-snug ${q.tone === "ask" ? (isOpen ? "bg-red-50 ring-1 ring-red-300" : "bg-slate-50 text-muted") : q.tone === "warn" ? "bg-sun-50 text-sun-700" : "bg-slate-50 text-muted"}`} data-q={q.id}>
              {q.tone === "ask" ? (isOpen ? "❓ " : "✓ ") : q.tone === "warn" ? "⚠ " : "ℹ "}{t(q.bn, q.en)}
              {isOpen && (
                <div className="mt-2 flex gap-2">
                  {q.redo && <button onClick={() => redo(q)} className="flex-1 rounded-lg bg-brand-600 py-2 text-sm font-bold text-white">{t("আবার মাপি", "Measure again")}</button>}
                  <button onClick={() => accept(q.id)} className="flex-1 rounded-lg bg-white py-2 text-sm font-semibold ring-1 ring-slate-300">{t("এটাই ঠিক", "It is right")}</button>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <table className="w-full text-[13px]">
        <thead><tr className="text-left text-muted"><th>{t("দেওয়াল", "Wall")}</th><th>{t("মাপ", "Length")}</th><th>{t("কোণা", "Corner")}</th><th /></tr></thead>
        <tbody>
          {run.walls.map((w, k) => (
            <tr key={k} className="border-t border-slate-100">
              <td className="py-1.5 font-semibold">{L(k)}–{run.closed && k === run.walls.length - 1 ? "A" : L(k + 1)}</td>
              <td>{w.len != null ? fmt(w.len) : "—"} {w.lenFrom === "photo" ? "📷" : ""}</td>
              <td>{k >= 1 && tr[k].turn != null ? `${L(k)} ${(180 - Math.abs(tr[k].turn!)).toFixed(1)}°` : ""}{s && k >= 1 && k < pts.length - 1 ? <span className="text-muted"> → {R.cornerAngle(s, k)?.toFixed(1)}°</span> : null}</td>
              <td className="text-right"><button onClick={() => redoWall(k, "len")} className="text-[12px] text-brand-600 underline">{t("আবার", "Redo")}</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      {result.north && <p className="text-[13px]">🧭 {t(`উত্তর: নকশায় ${Math.round(result.north.north)}°`, `North: ${Math.round(result.north.north)}° on the sketch`)}</p>}
      <button onClick={done} disabled={!s || open.length > 0} className="w-full rounded-xl bg-brand-600 py-3.5 text-base font-bold text-white disabled:opacity-40" data-guided-done>
        {open.length ? t(`আগে ${open.length}টা প্রশ্নের উত্তর দিন`, `Answer ${open.length} question(s) first`) : `✓ ${t("নকশায় বসাও", "Put it in the sketch")}`}
      </button>
    </div>
  );
}

function ResultDrawing({ s }: { s: R.RoofSketch }) {
  const pts = R.points(s);
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const pad = 2;
  const x0 = Math.min(...xs) - pad, x1 = Math.max(...xs) + pad, y0 = Math.min(...ys) - pad, y1 = Math.max(...ys) + pad;
  const w = x1 - x0, h = y1 - y0, sw = Math.max(w, h) / 90;
  return (
    <svg viewBox={`${x0} ${-y1} ${w} ${h}`} className="h-52 w-full rounded-xl bg-slate-50">
      <polygon points={pts.map((p) => `${p[0]},${-p[1]}`).join(" ")} fill="#dbeafe" stroke="#0f1e45" strokeWidth={sw * 1.6} />
      {pts.map((p, i) => <text key={i} x={p[0]} y={-p[1] - sw * 3} fontSize={sw * 8} textAnchor="middle" fontWeight={700}>{L(i)}</text>)}
    </svg>
  );
}
