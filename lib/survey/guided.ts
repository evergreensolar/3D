// Guided roof measuring: the phone tells the engineer what to do, wall by wall.
//
// For each wall the phone lies flat on the parapet, its long edge along the wall, its top towards the next corner.
// The phone's sensors give the wall's direction: the gyroscope (relative, not upset by steel in the roof) for the
// turn at each corner, the compass (absolute) for north and as a fallback. The length comes from the tape: a photo
// of the tape where the corner falls (read on the phone) or typed. At the end the phone goes back on wall A–B: the
// difference shows how far the gyroscope drifted, and that drift is taken out of every corner.
//
// Everything here is plain geometry so it can be tested; the screens are in components/survey/GuidedMeasure.tsx.
import * as R from "./roof-sketch";

/** One reading of the phone's direction, held still on a wall. Headings are degrees clockwise. */
export interface Cap {
  /** Gyroscope heading of the phone's top (its own frame, starts anywhere). */
  rel: number | null;
  /** Compass heading of the phone's top (0 = north). */
  abs: number | null;
  /** Spread of the compass while it was held still (large = steel nearby). */
  absSpread?: number | null;
  /** ms timestamp. */
  t: number;
  /** Gyro frame id: a new one after the app was closed or hidden (its zero may have moved). */
  session: string;
  /** How the phone was held: flat on the wall top (its top along the wall) or upright with its back on the wall
   *  (then rel / abs are already turned to the wall's direction). */
  pose?: "flat" | "upright";
}

export interface Wall {
  cap: Cap | null;
  len: number | null;
  lenFrom?: "photo" | "typed";
  /** The tape reading the photo gave, before the engineer changed it (kept for the record). */
  read?: number | null;
  /** File slot of the tape photo (EXTRA_TAPE_n). */
  photo?: string;
}

export interface Run {
  v: 1;
  walls: Wall[];
  /** The last wall ended back at corner A. */
  closed: boolean;
  /** Wall A–B taken again at the end, to measure the gyroscope's drift. */
  check: Cap | null;
  /** Questions the engineer answered "it is right" to. */
  accepted: string[];
  /** Phone upright on the wall: the next corner is on the engineer's right (1) or left (-1). The same all the way
   *  round, since the roof stays on the same side while going round it. */
  side?: 1 | -1;
}

export const newRun = (): Run => ({ v: 1, walls: [{ cap: null, len: null }], closed: false, check: null, accepted: [] });

const RAD = Math.PI / 180;
export const wrap = (a: number) => ((a % 360) + 360) % 360;

/** Heading of the phone's top from a device-orientation alpha (phone lying flat). */
export const headingFromAlpha = (alpha: number) => wrap(360 - alpha);
export type Pose = "flat" | "upright" | "tilted";
/**
 * How the phone is held, and the heading that then matters (degrees clockwise, in the sensor's frame): lying flat →
 * where its top points; upright (within 20° of vertical, any way round) → where its back faces. From the full
 * orientation (alpha, beta, gamma: W3C device orientation, Z-X'-Y''), so it holds in portrait and landscape.
 */
export function phonePose(alpha: number | null, beta: number | null, gamma: number | null): { pose: Pose; heading: number | null } {
  if (alpha == null || beta == null || gamma == null) return { pose: "tilted", heading: null };
  if (isFlat(beta, gamma)) return { pose: "flat", heading: headingFromAlpha(alpha) };
  const a = alpha * RAD, b = beta * RAD, g = gamma * RAD;
  const up = Math.cos(b) * Math.cos(g); // the screen's facing, upward part
  if (Math.abs(up) > Math.sin(20 * RAD)) return { pose: "tilted", heading: null };
  // the screen's facing in the world (x east, y north); the back faces the other way
  const x = Math.cos(a) * Math.sin(g) + Math.sin(a) * Math.sin(b) * Math.cos(g);
  const y = Math.sin(a) * Math.sin(g) - Math.cos(a) * Math.sin(b) * Math.cos(g);
  return { pose: "upright", heading: wrap(Math.atan2(-x, -y) / RAD) };
}
/** The wall's direction from a reading: upright, the back faces the wall, so the wall runs a quarter turn to the side
 *  the next corner is on. */
export const wallHeading = (h: number, pose: "flat" | "upright" | undefined, side: 1 | -1 = 1) => (pose === "upright" ? wrap(h + 90 * side) : h);

/** Lying flat enough for the heading to mean the wall's direction. */
export const isFlat = (beta: number | null, gamma: number | null, tol = 15) => beta != null && gamma != null && Math.abs(beta) < tol && Math.abs(gamma) < tol;

export function circMean(a: number[]): number | null {
  if (!a.length) return null;
  let s = 0, c = 0;
  for (const x of a) { s += Math.sin(x * RAD); c += Math.cos(x * RAD); }
  if (Math.hypot(s, c) < 1e-9) return null;
  return wrap(Math.atan2(s, c) / RAD);
}
/** Largest distance of any reading from their mean, degrees. */
export function circSpread(a: number[]): number {
  const m = circMean(a);
  if (m == null) return 180;
  return Math.max(0, ...a.map((x) => Math.abs(R.norm180(x - m))));
}

/** Gyroscope drift from the closing check: degrees per ms (0 when it could not be measured). */
export function drift(run: Run): { deg: number; perMs: number } | null {
  const a = run.walls[0]?.cap, z = run.check;
  if (!a || !z || a.rel == null || z.rel == null || a.session !== z.session || z.t <= a.t) return null;
  const deg = R.norm180(z.rel - a.rel); // the same wall again: should read the same
  return { deg, perMs: deg / (z.t - a.t) };
}

export interface Turn { turn: number | null; from: "gyro" | "compass" | null; compass: number | null }

/**
 * Turn at each corner k ≥ 1, from wall k−1 to wall k (+ = right). The gyroscope when both walls were taken in one
 * session (drift taken out), else the compass. `compass` is the compass's own turn, for the cross-check.
 */
export function turns(run: Run): Turn[] {
  const d = drift(run);
  const out: Turn[] = [{ turn: null, from: null, compass: null }];
  for (let k = 1; k < run.walls.length; k++) {
    const a = run.walls[k - 1].cap, b = run.walls[k].cap;
    if (!a || !b) { out.push({ turn: null, from: null, compass: null }); continue; }
    const compass = a.abs != null && b.abs != null ? R.norm180(b.abs - a.abs) : null;
    if (a.rel != null && b.rel != null && a.session === b.session) {
      const corr = d && run.check?.session === a.session ? d.perMs * (b.t - a.t) : 0;
      out.push({ turn: R.norm180(b.rel - a.rel - corr), from: "gyro", compass });
    } else out.push({ turn: compass, from: compass == null ? null : "compass", compass });
  }
  return out;
}

/** Sketch heading of every wall (wall A–B points up, heading 0), null after a corner with no turn. */
export function headings(run: Run): (number | null)[] {
  const tr = turns(run);
  const h: (number | null)[] = [run.walls[0]?.cap ? 0 : null];
  for (let k = 1; k < run.walls.length; k++) {
    const p = h[k - 1], t = tr[k].turn;
    h.push(p == null || t == null ? null : wrap(p + t));
  }
  return h;
}

/** Corner positions of the walls so far (for the live drawing; unknown lengths drawn 3 m, unknown turns straight). */
export function livePoints(run: Run): { pts: R.Pt[]; guessed: boolean[] } {
  const h = headings(run);
  const pts: R.Pt[] = [[0, 0]];
  const guessed: boolean[] = [];
  let last = 0;
  run.walls.forEach((w, k) => {
    const hk = h[k] ?? last;
    last = hk;
    const len = w.len ?? 3;
    const d = R.dirOf(hk), p = pts[pts.length - 1];
    if (run.closed && k === run.walls.length - 1) { guessed.push(w.len == null); pts.push(pts[0]); return; }
    pts.push([p[0] + d[0] * len, p[1] + d[1] * len]);
    guessed.push(w.len == null || h[k] == null);
  });
  return { pts, guessed };
}

/** North on the sketch from every wall that had a compass reading. `spread` large = the compass was upset. */
export function northOf(run: Run): { north: number; spread: number } | null {
  const h = headings(run);
  const est: number[] = [];
  run.walls.forEach((w, k) => { if (w.cap?.abs != null && h[k] != null) est.push(wrap(h[k]! - w.cap.abs)); });
  const m = circMean(est);
  return m == null ? null : { north: Math.round(m * 10) / 10, spread: Math.round(circSpread(est)) };
}

// ------------------------------------------------------------------ tape

/** Numbers in OCR text: "804", "8.04", "8m" … */
export function numbersIn(text: string): string[] {
  return (text.match(/\d+(?:[.,]\d+)?/g) ?? []).map((x) => x.replace(",", ".")).filter((x) => x.length <= 6);
}

/**
 * A tape reading → metres. A decimal is metres ("8.04"); 100 or more is centimetres ("804" = 8.04 m); a smaller
 * whole number is the centimetres after a metre mark, so the metres passed must be asked ("4" + 8 m = 8.04 m).
 */
export function tapeToMetres(raw: string, metresPassed?: number | null): { m: number | null; askMetres: boolean } {
  const s = raw.trim().replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(s)) return { m: null, askMetres: false };
  if (s.includes(".")) { const v = Number(s); return { m: v > 0 && v < 200 ? v : null, askMetres: false }; }
  const n = Number(s);
  if (n >= 100) return { m: n / 100, askMetres: false };
  if (metresPassed == null) return { m: null, askMetres: true };
  return { m: metresPassed + n / 100, askMetres: false };
}

// ------------------------------------------------------------------ result + cross-questions

export interface Question {
  id: string;
  /** ask = must be answered (re-measure or "it is right"); warn = shown; info = for the record. */
  tone: "ask" | "warn" | "info";
  bn: string;
  en: string;
  redo?: { wall: number; what: "dir" | "len" | "check" };
}

const L = R.letter;
const wallName = (run: Run, k: number) => `${L(k)}–${run.closed && k === run.walls.length - 1 ? "A" : L(k + 1)}`;

/** Questions about one corner, asked as soon as it is taken. */
export function cornerQuestions(run: Run, k: number): Question[] {
  const q: Question[] = [];
  const t = turns(run)[k];
  if (!t || t.turn == null) return q;
  const a = Math.abs(t.turn);
  if (a < 8) q.push({ id: `straight-${k}`, tone: "ask", bn: `কোণা ${L(k)}-তে দেওয়াল প্রায় সোজা চলছে (${a.toFixed(1)}° ঘুরেছে)। এটা কি সত্যিই কোণা? ফোনটা ঠিকমতো দেওয়ালের বরাবর ছিল?`, en: `At corner ${L(k)} the wall goes on almost straight (turned ${a.toFixed(1)}°). Is it really a corner? Was the phone along the wall?`, redo: { wall: k, what: "dir" } });
  if (a > 165) q.push({ id: `back-${k}`, tone: "ask", bn: `কোণা ${L(k)}-তে প্রায় উল্টো দিকে ঘুরেছে (${a.toFixed(0)}°)। ফোনের উপরের দিকটা কি পরের কোণা ${L(k + 1)}-র দিকে ছিল?`, en: `At corner ${L(k)} it turned almost back (${a.toFixed(0)}°). Was the phone's top pointing towards the next corner ${L(k + 1)}?`, redo: { wall: k, what: "dir" } });
  if (t.from === "gyro" && t.compass != null && Math.abs(R.norm180(t.turn - t.compass)) > 15) {
    q.push({ id: `compass-${k}`, tone: "warn", bn: `কোণা ${L(k)}: কম্পাস অন্য কথা বলছে (${Math.abs(t.compass).toFixed(0)}° বনাম ${a.toFixed(0)}°)। কাছে লোহা বা মিটার বক্স থাকলে এমন হয়; জাইরোস্কোপের মাপ রাখা হলো।`, en: `Corner ${L(k)}: the compass disagrees (${Math.abs(t.compass).toFixed(0)}° vs ${a.toFixed(0)}°). Steel or a meter box nearby does this; the gyroscope's reading is kept.` });
  }
  if (t.from === "compass") q.push({ id: `nogyro-${k}`, tone: "warn", bn: `কোণা ${L(k)} শুধু কম্পাস দিয়ে মাপা (অ্যাপ বন্ধ হয়েছিল বা জাইরোস্কোপ নেই), তাই কম নিশ্চিত।`, en: `Corner ${L(k)} was measured with the compass only (the app was closed, or no gyroscope), so it is less certain.` });
  return q;
}

/** Questions about one length, asked as soon as it is entered. */
export function lengthQuestions(run: Run, k: number): Question[] {
  const w = run.walls[k];
  if (w?.len == null) return [];
  const q: Question[] = [];
  if (w.len < 0.3) q.push({ id: `short-${k}`, tone: "ask", bn: `দেওয়াল ${wallName(run, k)} মাত্র ${(w.len * 100).toFixed(0)} সেমি। ঠিক তো?`, en: `Wall ${wallName(run, k)} is only ${(w.len * 100).toFixed(0)} cm. Is that right?`, redo: { wall: k, what: "len" } });
  if (w.len > 80) q.push({ id: `long-${k}`, tone: "ask", bn: `দেওয়াল ${wallName(run, k)} ${w.len.toFixed(2)} মিটার: খুব লম্বা। ঠিক তো?`, en: `Wall ${wallName(run, k)} is ${w.len.toFixed(2)} m: very long. Is that right?`, redo: { wall: k, what: "len" } });
  if (w.read != null && w.lenFrom === "typed" && Math.abs(w.read - w.len) > 0.02) q.push({ id: `edit-${k}`, tone: "info", bn: `দেওয়াল ${wallName(run, k)}: ছবি থেকে ${w.read.toFixed(2)} পড়া হয়েছিল, ইঞ্জিনিয়ার ${w.len.toFixed(2)} দিয়েছেন।`, en: `Wall ${wallName(run, k)}: the photo read ${w.read.toFixed(2)}, the engineer entered ${w.len.toFixed(2)}.` });
  return q;
}

export interface Result {
  sketch: R.RoofSketch | null;
  questions: Question[];
  driftDeg: number | null;
  north: { north: number; spread: number } | null;
  fit: R.Fit | null;
}

/** The finished walk → a sketch, with every cross-check the system can make. */
export function finish(run: Run): Result {
  const q: Question[] = [];
  const m = run.walls.length;
  const tr = turns(run);
  const d = drift(run);
  const north = northOf(run);
  if (!run.closed || m < 3) return { sketch: null, questions: [{ id: "open", tone: "ask", bn: "শেষ দেওয়ালটা কোণা A-তে ফেরেনি। অন্তত ৩টে দেওয়াল লাগবে।", en: "The last wall has not come back to corner A. At least 3 walls are needed." }], driftDeg: null, north, fit: null };
  for (let k = 0; k < m; k++) {
    if (!run.walls[k].cap) q.push({ id: `nodir-${k}`, tone: "ask", bn: `দেওয়াল ${wallName(run, k)}-এর দিক নেওয়া হয়নি।`, en: `Wall ${wallName(run, k)} has no direction.`, redo: { wall: k, what: "dir" } });
    if (run.walls[k].len == null) q.push({ id: `nolen-${k}`, tone: "ask", bn: `দেওয়াল ${wallName(run, k)}-এর মাপ নেই।`, en: `Wall ${wallName(run, k)} has no length.`, redo: { wall: k, what: "len" } });
    q.push(...lengthQuestions(run, k));
    if (k >= 1) q.push(...cornerQuestions(run, k));
  }
  if (!run.check) q.push({ id: "nocheck", tone: "warn", bn: "শেষে A–B দেওয়ালে আবার ফোন রাখা হয়নি, তাই সেন্সরের সরে যাওয়া (ড্রিফট) মাপা যায়নি।", en: "The phone was not put back on wall A–B at the end, so the sensor drift could not be measured.", redo: { wall: 0, what: "check" } });
  else if (d == null) q.push({ id: "nocheckgyro", tone: "warn", bn: "শেষের A–B মাপটা অন্য সেশনে (অ্যাপ বন্ধ হয়েছিল), তাই ড্রিফট মাপা যায়নি।", en: "The final A–B reading is from another session (the app was closed), so the drift could not be measured." });
  else if (Math.abs(d.deg) > 10) q.push({ id: "drift", tone: "ask", bn: `সেন্সর অনেকটা সরে গেছে (${Math.abs(d.deg).toFixed(1)}°)। ভালো হয় আবার মাপলে; না হলে এই সরে যাওয়া বাদ দিয়ে হিসাব হবে।`, en: `The sensor drifted a lot (${Math.abs(d.deg).toFixed(1)}°). Better to measure again; otherwise the drift is taken out.` });
  else if (Math.abs(d.deg) >= 1) q.push({ id: "driftok", tone: "info", bn: `সেন্সরের সরে যাওয়া ${Math.abs(d.deg).toFixed(1)}° মাপা গেছে, সব কোণা থেকে বাদ দেওয়া হলো।`, en: `Sensor drift of ${Math.abs(d.deg).toFixed(1)}° was measured and taken out of every corner.` });
  if (north && north.spread > 20) q.push({ id: "north", tone: "warn", bn: `কম্পাস দেওয়াল থেকে দেওয়ালে ${north.spread}° পর্যন্ত আলাদা: উত্তর দিক নিশ্চিত নয় (নকশায় 🧭 দিয়ে দেখে নিন)।`, en: `The compass differs by up to ${north.spread}° between walls: north is uncertain (check with 🧭 in the sketch).` });
  if (!north) q.push({ id: "nonorth", tone: "warn", bn: "কম্পাস পাওয়া যায়নি: উত্তর দিক নকশায় 🧭 দিয়ে ঠিক করুন।", en: "No compass reading: set north with 🧭 in the sketch." });

  const missing = run.walls.some((w) => !w.cap || w.len == null) || tr.slice(1, m - 1).some((t) => t.turn == null);
  if (missing) return { sketch: null, questions: q, driftDeg: d?.deg ?? null, north, fit: null };

  // walls A–B … up to the one before last as legs; the last wall (back to A) is the closing line
  let s = R.emptyRoof();
  for (let k = 0; k < m - 1; k++) s = { ...s, legs: [...s.legs, { turn: R.norm180(k === 0 ? 0 : tr[k].turn!), len: run.walls[k].len!, measured: true }] };
  s = R.close(s, run.walls[m - 1].len!);
  if (north) s = R.setNorth(s, north.north);
  let fit: R.Fit | null = null;
  const c = R.closure(s);
  if (c && c.measured != null && Math.abs(c.computed - c.measured) > 0.01) {
    fit = R.fitCorners(s);
    if (!fit.ok) {
      q.push({ id: "nofit", tone: "ask", bn: fit.why === "crossing" ? "মাপগুলো মেলাতে গেলে দেওয়াল একে অপরকে কেটে যাচ্ছে: কোনো একটা মাপ ভুল। সবচেয়ে সন্দেহের দেওয়ালটা আবার মাপুন।" : `দেওয়ালের মাপগুলো দিয়ে আকারটা বন্ধ হয় না (শেষ দেওয়াল ${c.measured.toFixed(2)} মি, হিসাবে ${c.computed.toFixed(2)} মি)। কোনো একটা মাপ ভুল: আবার মাপুন।`, en: fit.why === "crossing" ? "Fitting these lengths makes walls cross: one length is wrong. Measure the most doubtful wall again." : `The wall lengths do not close the shape (last wall ${c.measured.toFixed(2)} m, by the others ${c.computed.toFixed(2)} m). One length is wrong: measure again.`, redo: { wall: m - 1, what: "len" } });
    } else {
      s = fit.sketch;
      const worst = fit.changes.reduce<R.FitChange | null>((w, x) => (!w || Math.abs(x.to - x.from) > Math.abs(w.to - w.from) ? x : w), null);
      if (worst && Math.abs(worst.to - worst.from) > 4) {
        q.push({ id: `fitbig-${worst.corner}`, tone: "ask", bn: `মেলাতে কোণা ${L(worst.corner)} অনেকটা ঘোরাতে হলো (${worst.from}°→${worst.to}°)। ওই কোণার দুই দেওয়ালের দিক বা মাপ আবার দেখুন।`, en: `To fit, corner ${L(worst.corner)} had to turn a lot (${worst.from}°→${worst.to}°). Check the direction or length of its two walls again.`, redo: { wall: worst.corner, what: "dir" } });
      } else q.push({ id: "fitok", tone: "info", bn: `শেষ দেওয়াল মেলাতে কোণাগুলো সামান্য ঠিক করা হলো (সবচেয়ে বেশি ${fit.maxChange.toFixed(1)}°)।`, en: `The corners were adjusted a little to close the shape (at most ${fit.maxChange.toFixed(1)}°).` });
    }
  }
  // the last wall's own direction against the shape: a big difference means a wrong reading somewhere
  const pts = R.points(s);
  const lastDir = R.headingOf(pts[pts.length - 1], pts[0]);
  const hl = headings(run)[m - 1];
  if (hl != null) {
    const diff = Math.abs(R.norm180(lastDir - hl));
    if (diff > 6) q.push({ id: "lastdir", tone: "ask", bn: `শেষ দেওয়াল ${wallName(run, m - 1)}-এর দিক নকশার সঙ্গে ${diff.toFixed(0)}° আলাদা। কোনো কোণার দিক ঠিক নেওয়া হয়নি: শেষ দেওয়ালের দিক আবার নিন।`, en: `The last wall ${wallName(run, m - 1)} points ${diff.toFixed(0)}° away from the drawing. A corner was taken wrong: take the last wall's direction again.`, redo: { wall: m - 1, what: "dir" } });
  }
  if (R.selfCrossing(pts)) q.push({ id: "cross", tone: "ask", bn: "নকশায় দেওয়াল একে অপরকে কেটে যাচ্ছে। কোনো কোণার দিক উল্টো নেওয়া হয়েছে।", en: "Walls cross in the drawing. A corner's direction was taken the wrong way." });
  return { sketch: s, questions: q, driftDeg: d?.deg ?? null, north, fit };
}

/** The questions still waiting for an answer. */
export const openQuestions = (run: Run, qs: Question[]) => qs.filter((x) => x.tone === "ask" && !run.accepted.includes(x.id));
