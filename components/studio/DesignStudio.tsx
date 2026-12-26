"use client";
// Design Studio: survey-accurate roof (rectangle, walk-the-edges, trace on satellite, side lengths in
// ft-in or m, flat or sloped roof), obstructions, structures (adjustable rows × columns, or ready-made
// structures from the admin library — drag & drop, move, rotate, duplicate, ± panels), inverter,
// live 3D, then save as a design version processed like an uploaded SketchUp model.
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/components/ui/Toast";
import { Segmented } from "@/components/ui/Segmented";
import Link from "next/link";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { newDesign, newParamBlock, OBSTACLE_PRESETS, ROUND_KINDS, roofHeight, uid, type Block, type Design, type Obstacle, type ObstacleKind, type ParamBlock, type PlacedObject, type Pt, type TemplateMeta } from "@/lib/design/types";
import { autoFillBlocks, blockCorners, blockIssues, blockProblems, canRemoveModules, libraryModuleList, blockStats, designStats, layoutPanels, libraryModules, migrateDesign, paramPanels, pointInPolygon, polygonArea, faceStand, levelKey, roofTopAt, shedOf, solidBottom, standAt } from "@/lib/design/layout";
import { addItems, copyOf, defaultSpacing, getItem, mirrored, repeated, type Dir, type Item } from "@/lib/design/edit";
import { deleteTargets, editKey, followMe, paintTarget, parseScale, scaleTarget, targetName, type EditTarget } from "@/lib/design/tools3";
import { CATEGORY_LABEL, OBJECT_CATEGORIES, type LibraryObject, type ObjectCategory } from "@/lib/design/objects";
import { fitModel, objectsFor } from "@/lib/design/objects3d";
import { buildDesignScene } from "@/lib/design/build3d";
import { mapHalf, MAP_HALF_WIDE } from "@/lib/design/map-area";
import { bearingOf, closingGap, edgesOf, isRectangle, rectangle, setSideLength, walk } from "@/lib/design/outline";
import { bearingLong, bearingName, fmtArea, fmtLen, parseLen, UNIT_NAMES, type Units } from "@/lib/design/units";
import { DRAW_TOOLS, keyLetter, PlanView, placeWithTool, SKETCH_TOOLBAR, SketchToolbar, ToolbarPrefs, type Selection, type Tool } from "./PlanView";
import { isDraw3d, useDraw3d } from "./draw3d";
import { Preview3D, libraryFor, type HeightRef, type PullHandlers, type PullTarget, type SkSel } from "./Scene3D";
import { addLoop, BLOCK_COLORS, deleteShape, dimId, eraseLine, faceKey, faces as sketchFacesOf, pushPull, solidOf, type Solid } from "@/lib/design/sketch";
import * as THREE from "three";
import { heatAt, heatHeightText, HEAT_LEGEND, shadeOnPanels, type HeatMap } from "@/lib/scene/heatmap";
import { isRoofHeat, LAND_LEFT_OUT } from "@/lib/scene/roofheat";
import type { SurfaceHeight } from "@/lib/scene/shade-area-result";
import { castKey, Kept, studioHeat, studioHeights } from "@/lib/design/studio-heat";
import { interiorPoint } from "@/lib/design/sketch";
import { autoLayout, blocksOnLevel, slopeAt, type AutoOptions } from "@/lib/design/autolayout";
import { TREE_SPECIES, speciesOf } from "@/lib/design/trees";
import { loadBase, placeBase, surfaceHeight, surfaceProbe, topView, type BaseSource } from "@/lib/design/base";
import { baseKey, setBaseSurface } from "@/lib/design/base-surface";
import { imageryFor } from "@/lib/design/imagery";
import { ImageryPicker, metresBetween } from "./ImageryPicker";
import { uploadFile, uploadText } from "@/lib/net/uploadFile";

type Tab = "roof" | "structures" | "obstacles" | "inverter";
/** The design steps, in order (left rail, "Next"). */
const STEPS: { tab: Tab; label: string; icon: string; hint: string }[] = [
  { tab: "roof", label: "Roof", icon: "⌂", hint: "Draw the roof: a rectangle, walk the edges, or trace it on the satellite photo. Set floors and parapet." },
  { tab: "obstacles", label: "Objects", icon: "◍", hint: "Add everything that casts shade: water tanks, stair room (mumty), trees, neighbouring buildings. Drag to place, resize in the panel." },
  { tab: "structures", label: "Panel layout", icon: "▦", hint: "Fill the roof automatically or drop structures. Move them with the Move tool (M); take a panel out with the Eraser (E) on it." },
  { tab: "inverter", label: "Inverter", icon: "⚡", hint: "Choose the inverter and check the DC/AC ratio, then save the design." },
];
const DIRS = [["N", 0], ["NE", 45], ["E", 90], ["SE", 135], ["S", 180], ["SW", 225], ["W", 270], ["NW", 315]] as const;

export interface StudioModule { id: string; make: string; model: string; wp: number; tech: string; lengthMm: number; widthMm: number; dcr: boolean }
export interface StudioInverter { id: string; make: string; model: string; acKw: number; phase: number; mpptCount: number }

export function DesignStudio(p: {
  projectId: string; projectCode: string; customerName: string; lat: number; lng: number; defaultWp: number;
  /** The site survey / design request this design is made against (from PVERP), if any. */
  survey?: { id: string; code: string } | null;
  initial: unknown | null;
  /** When the design opened is an autosaved one (not yet saved as a version). */
  draftAt?: string | null;
  templates: TemplateMeta[]; tileUrl: string; attribution: string; isAdmin: boolean;
  modules?: StudioModule[]; inverters?: StudioInverter[];
  /** The uploaded model to draw on (opens the SketchUp export in the Studio). */
  base?: BaseSource | null;
}) {
  const router = useRouter();
  const [d, setD] = useState<Design>(() => {
    let out: Design;
    if (p.initial) {
      out = migrateDesign(p.initial);
      // nothing drawn yet: the design follows the project's (perhaps corrected) location
      const empty = !out.building.outline.length && !out.blocks.length && !out.obstacles.length && !out.sketch?.lines.length && !out.sketch?.solids.length;
      if (empty && (out.site.lat !== p.lat || out.site.lng !== p.lng)) out = { ...out, site: { ...out.site, lat: p.lat, lng: p.lng } };
    } else {
      const fresh = newDesign(p.lat, p.lng, p.defaultWp);
      // start with the real size of a module of the project's rating
      const m = (p.modules ?? []).find((x) => x.wp === p.defaultWp);
      out = m ? applyPanel(fresh, m) : fresh;
    }
    if (p.base && out.base?.versionId !== p.base.versionId) {
      out = { ...out, base: { versionId: p.base.versionId, number: p.base.number, northOffsetDeg: p.base.northOffsetDeg, hidden: [] }, units: out.units };
      if (!out.building.outline.length) out.building = { ...out.building, ghost: true, floors: 1, parapet: 0 };
    }
    return out;
  });
  // the uploaded model, loaded once and placed (true north, on the ground, removed parts taken out)
  const [baseRaw, setBaseRaw] = useState<THREE.Object3D | null>(null);
  const [baseError, setBaseError] = useState<string | null>(null);
  useEffect(() => {
    if (!p.base) return;
    let on = true;
    loadBase(p.base).then((o) => on && setBaseRaw(o)).catch((e) => on && setBaseError(e instanceof Error ? e.message : String(e)));
    return () => { on = false; };
  }, [p.base]);
  const hiddenKey = JSON.stringify([d.base?.hidden ?? [], d.base?.hiddenSides ?? []]);
  const placed = useMemo(() => (baseRaw && d.base ? placeBase(baseRaw, d.base, p.base?.tags ?? null, d.array.wp) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [baseRaw, d.base?.versionId, d.base?.northOffsetDeg, hiddenKey, d.array.wp]);
  // things placed on the uploaded model stand on its real surface (its roof, a tank on it…), not at a guessed roof height
  useMemo(() => { setBaseSurface(placed && d.base ? { key: baseKey(d.base), at: surfaceProbe(placed.group) } : null); }, [placed]); // eslint-disable-line react-hooks/exhaustive-deps
  const [underlay, setUnderlay] = useState<ReturnType<typeof topView>>(null);
  useEffect(() => { if (!placed) { setUnderlay(null); return; } try { setUnderlay(topView(placed.group)); } catch { setUnderlay(null); } }, [placed]);
  const roofFromModel = () => {
    if (!placed) return null;
    const o = d.building.outline;
    if (o.length < 3) return null;
    const c: Pt = [o.reduce((t, q) => t + q[0], 0) / o.length, o.reduce((t, q) => t + q[1], 0) / o.length];
    return surfaceHeight(placed.group, c[0], c[1]);
  };
  // first roof outline on the model: the panels stand on the model's roof
  const outlineDone = d.building.outline.length >= 3;
  useEffect(() => {
    if (!placed || !d.building.ghost || !outlineDone) return;
    const y = roofFromModel();
    if (y != null && y > 0.05 && Math.abs(y - roofHeight(d)) > 0.02) update((x) => { x.building.floors = 1; x.building.floorHeight = y; x.building.parapet = 0; return x; });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placed, outlineDone]);
  const [tool, setTool] = useState<Tool>("select");
  // 3D push/pull stays on while drawing in the plan, so both views can be worked in together
  // Select tool: the thing picked (plan or 3D); the next tool chosen works on it, then it is let go
  const [skSel, setSkSel] = useState<SkSel>(null);
  const [arm, setArm] = useState<{ target: PullTarget; n: number } | null>(null);
  // Everything picked with the pointer (Ctrl / ⌘ + click adds more): shown in orange in the plan and the 3D; Paint,
  // Scale, Follow Me, the Eraser and Delete then work on these only. Esc lets them go.
  const [picks, setPicks] = useState<EditTarget[]>([]);
  const ctrlRef = useRef(false);
  useEffect(() => {
    const at = (e: PointerEvent) => { ctrlRef.current = e.ctrlKey || e.metaKey; };
    window.addEventListener("pointerdown", at, { capture: true });
    return () => window.removeEventListener("pointerdown", at, { capture: true });
  }, []);
  // Esc lets the picked things go whatever has the keyboard (the plan's own Esc still runs too)
  useEffect(() => {
    if (!picks.length) return;
    const k = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || (e.target as HTMLElement).closest?.("input,textarea,select")) return;
      setPicks([]); setSel(null); setSkSel(null);
    };
    window.addEventListener("keydown", k, { capture: true });
    return () => window.removeEventListener("keydown", k, { capture: true });
  }, [picks.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const keepPicks = useRef(false); // a selection let go by the program (a tool chosen), not by a click on empty space
  const pickNow = (t: EditTarget | null) => {
    if (keepPicks.current) { keepPicks.current = false; return; }
    const add = ctrlRef.current;
    if (!t) { if (!add) setPicks([]); return; }
    setPicks((cur) => {
      if (!add) return [t];
      const k = editKey(t);
      return cur.some((x) => editKey(x) === k) ? cur.filter((x) => editKey(x) !== k) : [...cur, t];
    });
  };
  useEffect(() => {
    if (tool === "select" || !skSel) return;
    // Push/Pull on a thing picked in the 3D: the 3D pull starts on it (the plan takes the ones picked in the plan)
    if (tool === "pushpull" && skSel.t && !lock3d && (skSel.from === "3d" || view === "3d")) setArm((a) => ({ target: skSel.t!, n: (a?.n ?? 0) + 1 }));
    keepPicks.current = true; // the picked things stay picked (and orange) for the tool
    setSkSel(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool]);
  // a selected block / line that is gone (undo, erase …) is let go
  useEffect(() => {
    const t = skSel?.t;
    if ((t?.kind === "solid" && !d.sketch?.solids.some((s) => s.id === t.id)) || (skSel?.line && !d.sketch?.lines.some((l) => l.id === skSel.line))) setSkSel(null);
  }, [d.sketch, skSel]);
  const [tab, setTab] = useState<Tab>(() => ((p.initial as Design | null)?.building?.outline?.length ? "structures" : "roof"));
  const [view, setView0] = useState<"split" | "2d" | "3d">("2d");
  // the site survey shown in place of the 3D (or of the only view shown); choosing a view brings the views back
  const [surveyOn, setSurveyOn] = useState(false);
  /** Which side the site survey is shown on (2D + 3D view): the designer works on the other side. */
  const [surveySide, setSurveySide] = useState<"2d" | "3d">("2d");
  /** The right-hand panel folded away: the drawing gets the whole width. */
  const [panelOpen, setPanelOpen] = useState(true);
  // Lock a view: nothing done in it changes the design or moves it (it still shows the changes made in the other)
  const [lock2d, setLock2d] = useState(false);
  const [lock3d, setLock3d] = useState(false);
  // one view only: the survey would cover it, so it closes (2D + 3D keeps it on its side)
  const setView: typeof setView0 = (v) => { if (v !== "split") setSurveyOn(false); setView0(v); };
  // wide screens open with the plan and the 3D side by side
  useEffect(() => { if (window.innerWidth >= 1100) setView("split"); }, []);
  const [sel, setSel] = useState<Selection>(null);
  const [snap, setSnap] = useState(true);
  const [satellite, setSatellite] = useState(1);
  const [imgOpen, setImgOpen] = useState(false);
  const [wideMap, setWideMap] = useState(false); // to find the building when the GPS point is off
  const half = wideMap ? MAP_HALF_WIDE : mapHalf(d, underlay?.site);
  const tileUrl = imageryFor(d, p.tileUrl); // the photo chosen for this design, else the newest
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const metas = useMemo(() => Object.fromEntries(p.templates.map((t) => [t.id, t])), [p.templates]);

  // undo / redo: every change pushes the previous design (rapid changes such as a drag count as one step)
  const hist = useRef<{ past: Design[]; future: Design[]; at: number }>({ past: [], future: [], at: 0 });
  // A structure may not hang over a roof edge: a change that would leave one partly off its roof (or partly on
  // the ground) is refused and the structure stays where it was. Wholly on the ground or wholly on another roof is fine.
  const [edgeAlert, setEdgeAlert] = useState<string | null>(null);
  const edgeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showEdgeAlert = (msg: string) => queueMicrotask(() => {
    setEdgeAlert(msg);
    if (edgeTimer.current) clearTimeout(edgeTimer.current);
    edgeTimer.current = setTimeout(() => setEdgeAlert(null), 4500);
  });
  const guardEdges = (cur: Design, nx: Design): Design => {
    // a joined building is one piece: nothing about it changes until it is unjoined (structures and obstructions still move)
    if (cur.building.joined && nx.building.joined) {
      const bld = (x: Design) => JSON.stringify([x.building, x.sketch ?? null, x.base?.hidden ?? null]);
      if (bld(nx) !== bld(cur)) {
        showEdgeAlert("🔗 The building is joined, so it can't be changed. Click “🔗 Joined” at the top to unjoin it first.");
        nx = { ...nx, building: cur.building, sketch: cur.sketch, base: cur.base && nx.base ? { ...nx.base, hidden: cur.base.hidden } : nx.base };
      }
    }
    const before = new Map(cur.blocks.map((b) => [b.id, b]));
    const same = (a: Pt[], b: Pt[]) => a.length === b.length && a.every((p, i) => Math.abs(p[0] - b[i][0]) < 1e-6 && Math.abs(p[1] - b[i][1]) < 1e-6);
    let refused: string | null = null;
    const blocks: Block[] = [];
    for (const b of nx.blocks) {
      const old = before.get(b.id), c = blockCorners(b, metas);
      if (old && same(blockCorners(old, metas), c)) { blocks.push(b); continue; }
      const probs = blockProblems(nx, b, metas);
      // one that already had a problem (an older design) may still be moved, so it can be brought clear
      if (!probs.length || (old && blockProblems(cur, old, metas).length)) { blocks.push(b); continue; }
      refused = probs[0].alert;
      if (old) blocks.push(old);
    }
    if (!refused) return nx;
    showEdgeAlert(refused.startsWith("⛔") ? refused : `⛔ ${refused}`);
    return { ...nx, blocks };
  };
  const update = (fn: (x: Design) => Design) => setD((cur) => {
    const h = hist.current, now = Date.now();
    if (now - h.at > 400) { h.past.push(cur); if (h.past.length > 80) h.past.shift(); }
    h.at = now; h.future = [];
    return guardEdges(cur, fn(structuredClone(cur)));
  });
  const undo = () => setD((cur) => { const h = hist.current, prev = h.past.pop(); if (!prev) return cur; h.future.push(cur); h.at = 0; return prev; });
  const redo = () => setD((cur) => { const h = hist.current, next = h.future.pop(); if (!next) return cur; h.past.push(cur); h.at = 0; return next; });
  // Autosave: every change is kept on the server a moment later, so a reload or a closed tab loses nothing.
  // (Save design still makes the version with the 3D model; the autosaved draft is what you are drawing.)
  const [auto, setAuto] = useState<{ state: "idle" | "pending" | "saving" | "saved" | "error"; at?: string; msg?: string }>(p.draftAt ? { state: "saved", at: p.draftAt } : { state: "idle" });
  const firstD = useRef(d);
  const pendingDraft = useRef<Design | null>(null);
  const flushDraft = useRef<(keepalive?: boolean) => Promise<void>>(async () => {});
  flushDraft.current = async (keepalive = false) => {
    const x = pendingDraft.current;
    if (!x) return;
    pendingDraft.current = null;
    setAuto((a) => ({ ...a, state: "saving" }));
    try {
      const r = await fetch(`/api/team/projects/${p.projectId}/draft`, {
        method: "PUT", headers: { "content-type": "application/json" }, keepalive,
        body: JSON.stringify({ design: x, at: Date.now() }),
      });
      if (!r.ok) {
        const why = ((await r.json().catch(() => ({}))) as { error?: string }).error;
        throw new Error(why ?? (r.status === 413 ? "too large for the server" : r.status === 401 ? "signed out — sign in again" : `server error ${r.status}`));
      }
      setAuto({ state: pendingDraft.current ? "pending" : "saved", at: new Date().toISOString() });
    } catch (e) {
      pendingDraft.current = pendingDraft.current ?? x; // try again with the next change, or in a few seconds
      setAuto({ state: "error", msg: e instanceof Error ? e.message : String(e) });
      setTimeout(() => { void flushDraft.current(); }, 8000);
    }
  };
  useEffect(() => {
    if (d === firstD.current) return;
    pendingDraft.current = d;
    setAuto((a) => (a.state === "saving" ? a : { ...a, state: "pending" }));
    const t = setTimeout(() => { void flushDraft.current(); }, 1200);
    return () => clearTimeout(t);
  }, [d]);
  useEffect(() => {
    // leaving or reloading with a change not yet sent: send it now (and ask, in case it does not get through)
    const out = (e: BeforeUnloadEvent) => { if (pendingDraft.current) { void flushDraft.current(true); e.preventDefault(); } };
    const hide = () => { if (pendingDraft.current) void flushDraft.current(true); };
    window.addEventListener("beforeunload", out);
    window.addEventListener("pagehide", hide);
    return () => { window.removeEventListener("beforeunload", out); window.removeEventListener("pagehide", hide); };
  }, []);

  // Push/Pull in 3D: one undo step for the whole pull, live while dragging, Esc puts it back
  // phones: the view buttons take their own strip above the drawing (they run to 3 or 4 lines), so nothing hides under them
  const topRef = useRef<HTMLDivElement>(null);
  const [topH, setTopH] = useState(0);
  useEffect(() => {
    const el = topRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setTopH(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const dRef = useRef(d); dRef.current = d;
  const metasRef = useRef(metas); metasRef.current = metas;
  const showAlertRef = useRef(showEdgeAlert); showAlertRef.current = showEdgeAlert;
  const pullOp = useRef<{ t: PullTarget; before: Design; h0: number } | null>(null);
  const guardRef = useRef(guardEdges); guardRef.current = guardEdges;
  const slideOp = useRef<{ id: string; before: Design; x: number; z: number; obstacle: boolean } | null>(null);
  const pull = useMemo<PullHandlers>(() => ({
    // a structure slid by hand in the 3D: one undo step; a spot where it would hang over an edge or run into
    // something is refused (it stays at the last good spot), just as when it is dragged in the plan
    slide: {
      start: (id, kind) => {
        // a structure, or an object (tank, stair room, tree …) grabbed in the 3D
        const cur = dRef.current, b = kind === "obstacle" ? cur.obstacles.find((x) => x.id === id) ?? cur.objects?.find((x) => x.id === id) : cur.blocks.find((x) => x.id === id);
        if (!b) return false;
        const h = hist.current;
        h.past.push(cur); if (h.past.length > 80) h.past.shift(); h.future = []; h.at = 0;
        slideOp.current = { id, before: cur, x: b.x, z: b.z, obstacle: kind === "obstacle" };
        return true;
      },
      to: (dx, dz) => {
        const o = slideOp.current;
        if (!o) return;
        const x = Math.round((o.x + dx) * 100) / 100, z = Math.round((o.z + dz) * 100) / 100;
        if (o.obstacle) { setD((cur) => ({ ...cur, obstacles: cur.obstacles.map((q) => (q.id === o.id ? { ...q, x, z } : q)), ...(cur.objects ? { objects: cur.objects.map((q) => (q.id === o.id ? { ...q, x, z } : q)) } : {}) })); return; }
        setD((cur) => guardRef.current(cur, { ...cur, blocks: cur.blocks.map((b) => (b.id === o.id ? { ...b, x, z } : b)) }));
      },
      end: (commit) => {
        const o = slideOp.current;
        slideOp.current = null;
        if (!o) return;
        if (!commit) { hist.current.past.pop(); setD(o.before); return; }
        const b = o.obstacle ? dRef.current.obstacles.find((q) => q.id === o.id) ?? dRef.current.objects?.find((q) => q.id === o.id) : dRef.current.blocks.find((q) => q.id === o.id);
        if (b && b.x === o.x && b.z === o.z) hist.current.past.pop(); // it never moved: no undo step
      },
    },
    start: (t) => {
      const cur = dRef.current, h = hist.current;
      // a joined building can't be pulled; a structure (its panels) still goes up and down on its own
      if (cur.building.joined && t.kind !== "struct") {
        showAlertRef.current("🔗 The building is joined, so it can't be pulled. Grab a structure to raise or lower it, or click “🔗 Joined” at the top to unjoin the building.");
        return null;
      }
      if (t.kind === "obstacle") return null; // a tank, stair room … is moved, not pulled (its height is in the panel)
      const blk = t.kind === "struct" ? cur.blocks.find((x) => x.id === t.id) : undefined;
      if (t.kind === "struct" && !blk) return null;
      h.past.push(cur); if (h.past.length > 80) h.past.shift(); h.future = []; h.at = 0;
      const solids = cur.sketch?.solids ?? [];
      const own = t.kind === "solid" ? solids.find((x) => x.id === t.id) : t.kind === "face" ? solidOf(solids, t) : undefined;
      const bc = blk ? blockCorners(blk, metasRef.current) : [];
      const stand = blk && bc.length ? standAt(cur, [bc.reduce((a, q) => a + q[0], 0) / bc.length, bc.reduce((a, q) => a + q[1], 0) / bc.length]) : 0;
      const lift = blk ? (blk.kind === "param" ? blk.height : blk.lift ?? 0) : 0;
      const h0 = t.kind === "roof" ? roofHeight(cur) : blk ? lift : own?.h ?? 0;
      pullOp.current = { t, before: cur, h0 };
      // where the pulled top is now, and the heights it can lock to (SketchUp-style inference)
      const top = t.kind === "roof" ? roofHeight(cur) : blk ? stand + lift : own ? solidBottom(cur, own) + own.h : t.kind === "face" ? faceStand(cur, t).y : 0;
      const refs: HeightRef[] = [{ y: 0, name: "the ground", id: "ground" }];
      if (t.kind !== "roof" && cur.building.outline.length >= 3 && !cur.building.ghost) {
        refs.push({ y: roofHeight(cur), name: "the roof", id: "roof" });
        if (cur.building.parapet > 0) refs.push({ y: roofHeight(cur) + cur.building.parapet, name: "the parapet", id: "parapet" });
      }
      for (const s of solids) {
        if (s.id === own?.id || (t.kind === "roof" && s.onRoof && s.base == null)) continue; // these move with the pull
        const b = solidBottom(cur, s);
        refs.push({ y: b + s.h, name: s.name || "the block", id: s.id });
        if (Math.abs(b) > 0.005) refs.push({ y: b, name: `the bottom of ${s.name || "the block"}` });
      }
      for (const o of cur.obstacles) if (!(t.kind === "roof" && o.onRoof)) refs.push({ y: (o.onRoof ? standAt(cur, [o.x, o.z]) : 0) + o.h, name: o.name });
      return { top, refs };
    },
    move: (delta) => {
      const o = pullOp.current;
      if (!o) return;
      const x = structuredClone(o.before);
      const v = Math.round((o.h0 + delta) * 1000) / 1000;
      if (o.t.kind === "struct") {
        // only the structure moves: an adjustable one gets a new clear height, a library one is raised
        const id = o.t.id;
        x.blocks = x.blocks.map((b) => (b.id !== id ? b : b.kind === "param" ? { ...b, height: Math.max(0.01, v) } : { ...b, lift: Math.max(0, v) }));
      } else if (o.t.kind === "roof") x.building.floorHeight = Math.max(0.3, v / Math.max(1, x.building.floors));
      else if (o.t.kind === "solid") { const id = o.t.id; x.sketch!.solids = x.sketch!.solids.map((q) => (q.id === id ? { ...q, h: v } : q)); }
      else if (o.t.kind === "face") {
        const t = o.t;
        x.sketch = x.sketch ?? { lines: [], solids: [] };
        x.sketch.solids = pushPull(x.sketch.solids, { key: faceKey(t.outline), outline: t.outline, holes: t.holes, area: 0 }, v, t.onRoof, "Wall / block", t.base);
      }
      setD(x);
    },
    end: (commit) => {
      const o = pullOp.current;
      pullOp.current = null;
      if (!o) return;
      if (!commit) { hist.current.past.pop(); setD(o.before); return; }
      // a block pushed all the way down is gone
      setD((cur) => {
        if (o.t.kind !== "solid" || !cur.sketch) return cur;
        const id = o.t.id;
        const s = cur.sketch.solids.find((q) => q.id === id);
        return s && Math.abs(s.h) < 0.005 ? { ...cur, sketch: { ...cur.sketch, solids: cur.sketch.solids.filter((q) => q.id !== id) } } : cur;
      });
    },
  }), []);
  const clip = useRef<Item | null>(null);
  const [repeatOpen, setRepeatOpen] = useState(false);
  const [help, setHelp] = useState(false);
  const addAndSelect = (items: Item[]) => {
    if (!items.length) return;
    update((x) => addItems(x, items));
    const last = items[items.length - 1];
    setSel({ kind: last.kind, id: last.kind === "block" ? last.b.id : last.o.id });
  };
  const stats = designStats(d, metas);
  const badIds = useMemo(() => new Set(d.blocks.filter((b) => blockIssues(d, b, metas).length).map((b) => b.id)), [d, metas]);
  const warnings = badIds.size;
  const stepIdx = STEPS.findIndex((s) => s.tab === tab);
  const nextStep = STEPS[stepIdx + 1];
  const roofDone = d.building.outline.length >= 3;
  const selBlock = sel?.kind === "block" ? d.blocks.find((b) => b.id === sel.id) ?? null : null;

  // Shade heat map (Panel layout step): where on the roof the year's sun is lost, before panels go there
  const [heatOn, setHeatOn] = useState(true);
  /** The heat map button in the top bar: the shade map on every step, in the plan and the 3D. */
  const [heatAll, setHeatAll] = useState(false);
  const heatWanted = heatAll || (heatOn && tab === "structures");
  const [heat, setHeat] = useState<HeatMap | null>(null);
  const [heatBusy, setHeatBusy] = useState(false);
  const base = placed?.group ?? null;
  // worked out again only when something that casts shade, a panel or the place changes: switched off and on, or a change undone, it is there at once
  const kept = useRef({ maps: new Kept<HeatMap | null>(), heights: new Kept<SurfaceHeight[] | null>() });
  const heatIds = (dd: Design) => {
    const from = `${base ? "model" : ""}|${castKey(dd)}`; // (which model, and what is taken out of it, is in the design)
    return { from, panels: `${from}|${JSON.stringify(dd.blocks)}` };
  };
  const wanted = useRef("");
  /** The shade map of the roof (or, with no roof outline, of the tops of the blocks pulled up) at a height above it, or (null) at its panels' own. */
  const heatFor = async (dd: Design, at: number | null, unwanted?: () => boolean): Promise<HeatMap | null> => {
    const k = kept.current, id = heatIds(dd), objs = await objectsFor(dd);
    const heights = at !== null ? null : await k.heights.get(id.panels, async (cancelled) => studioHeights({ d: dd, base, objs, lib: await libraryFor(dd, metas), cancelled }), unwanted);
    if (unwanted?.()) return null;
    const own = at ?? Math.max(0.3, dd.array.structureHeight);
    return k.maps.get(`${id.from}|${JSON.stringify(heights ?? own)}`, (cancelled) => studioHeat({ d: dd, base, objs, heights, at: own, cancelled }), unwanted);
  };
  const heatId = useMemo(() => `${heatIds(d).panels}|${d.array.structureHeight}`, [d, base]); // eslint-disable-line react-hooks/exhaustive-deps
  const shownFor = useRef("");
  useEffect(() => {
    if (!heatWanted) return;
    let stop = false;
    wanted.current = heatId;
    if (shownFor.current === heatId) { setHeatBusy(false); return; }
    setHeatBusy(true); // from now on, also while waiting for the drawing to settle: no "no roof" before anyone has looked
    const t = setTimeout(async () => {
      // the roof: the outline, or (no outline drawn) the uploaded model's own roof, or the tops of the blocks pulled up
      try {
        const h = await heatFor(d, null, () => wanted.current !== heatId);
        if (!stop) { shownFor.current = heatId; setHeat(h); }
      } catch (e) { console.error("Shade map:", e); }
      finally { if (!stop) setHeatBusy(false); }
    }, 600);
    return () => { stop = true; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [heatId, heatWanted]);
  useEffect(() => () => { wanted.current = ""; }, []);
  const showHeat = heatWanted ? heat : null;
  const landNote = heat && isRoofHeat(heat) && heat.landLeftOut ? ` ${LAND_LEFT_OUT}` : "";
  const noHeat = p.base && !placed ? (baseError ? "The uploaded model could not be loaded." : "Waiting for the uploaded model…") : placed ? "No roof was found in the uploaded model: draw the roof outline on the plan." : "Draw the roof (or pull up the building) first.";
  /** Each structure's panels in shade (more than 15% of the year's sun lost) and what shades them. */
  const shadeOf = (b: Block) => {
    if (!showHeat) return null;
    const centres = b.kind === "param"
      ? paramPanels(b).filter((q) => !q.removed).map((q) => ({ key: q.key, p: q.center }))
      : metas[b.templateId] ? libraryModuleList(b, metas[b.templateId]).filter((m) => !m.removed).map((m) => ({ key: m.key, p: m.center })) : [];
    return { total: centres.length, ...shadeOnPanels(showHeat, centres) };
  };
  const shadedBlocks = showHeat ? d.blocks.map((b) => ({ b, s: shadeOf(b)! })).filter((x) => x.s.bad.length > 0) : [];
  const selObstacle = sel?.kind === "obstacle" ? d.obstacles.find((o) => o.id === sel.id) ?? null : null;
  const selObject = sel?.kind === "obstacle" ? d.objects?.find((o) => o.id === sel.id) ?? null : null;
  // one pick per click, wherever it was made (the plan sets one of the two, the 3D the other)
  useEffect(() => { pickNow(sel ? (sel.kind === "block" ? { kind: "struct", id: sel.id } : { kind: "obstacle", id: sel.id }) : skSel?.t ?? null); }, [sel, skSel]); // eslint-disable-line react-hooks/exhaustive-deps

  // the object library (trees, ladders, stairs, walkways … uploaded by the design team)
  const [objLib, setObjLib] = useState<{ objects: LibraryObject[]; canUpload: boolean } | null>(null);
  const loadObjLib = () => fetch("/api/team/objects").then((r) => (r.ok ? r.json() : null)).then((j) => { if (j) setObjLib(j); }).catch(() => {});
  useEffect(() => { void loadObjLib(); }, []);
  const objLibRef = useRef(objLib); objLibRef.current = objLib;
  const setBlock = (id: string, patch: Partial<ParamBlock> & Record<string, unknown>) => update((x) => { x.blocks = x.blocks.map((b) => (b.id === id ? ({ ...b, ...patch } as Block) : b)); return x; });
  const setObstacle = (id: string, patch: Partial<Obstacle>) => update((x) => { x.obstacles = x.obstacles.map((o) => (o.id === id ? { ...o, ...patch } : o)); return x; });
  // the roof area: the outline, or (no outline: a block pulled up from the ground used as the building) the block tops
  const area = d.building.outline.length >= 3 ? polygonArea(d.building.outline)
    : (d.sketch?.solids ?? []).filter((s) => s.h > 0.5 && !s.onRoof && !s.base).reduce((t, s) => t + polygonArea(s.outline) - s.holes.reduce((u, h) => u + polygonArea(h), 0), 0);

  // Pre-sale auto layout: the roof (or block) clicked, waiting for the module and mounting to be chosen
  const [autoAt, setAutoAt] = useState<Pt | null>(null);
  function place(what: string, at: Pt) {
    if (what === "auto") { setAutoAt(at); setTab("structures"); return; }
    if (what.startsWith("asset:")) {
      // an object from the library: it stands on whatever is under it, at its own size
      const a = objLibRef.current?.objects.find((o) => o.id === what.slice(6));
      if (!a) return;
      const id = uid();
      const o: PlacedObject = { id, assetId: a.id, url: a.url, name: a.name, x: Math.round(at[0] * 100) / 100, z: Math.round(at[1] * 100) / 100, rot: 0, scale: [1, 1, 1], size: a.size };
      update((x) => { x.objects = [...(x.objects ?? []), o]; return x; });
      setSel({ kind: "obstacle", id });
      setTab("obstacles");
      return;
    }
    const id = uid();
    update((x) => {
      if (what === "param") x.blocks.push({ ...newParamBlock(x.array, at[0], at[1]), id });
      else if (metas[what]) x.blocks.push({ id, kind: "library", templateId: what, x: at[0], z: at[1], rot: 0, repeat: 1 });
      return x;
    });
    setSel({ kind: "block", id });
    setTab("structures");
  }

  // keyboard: Arka-style shortcuts, delete / nudge the selected item
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      // the letter whatever the keyboard layout (Ctrl+Z also works with a Bengali layout on)
      const k = keyLetter(e);
      const inField = (e.target as HTMLElement).closest("input,textarea,[contenteditable=true]");
      // undo / redo / save work everywhere except while typing in a text box (there the box undoes its text)
      if (mod && !inField) {
        if (k === "z") { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
        if (k === "y") { e.preventDefault(); redo(); return; }
        if (k === "s") { e.preventDefault(); if (!saving) save(); return; }
      }
      if (inField || (e.target as HTMLElement).closest("select")) return;
      // drawing in the 3D (plan hidden or locked): typed lengths, Enter and Esc go to the 3D drawing
      if (draw3.onKey(e)) { e.preventDefault(); return; }
      if (draw3.active && e.key === "Escape") { setTool("select"); return; }
      // picked things (orange): Delete removes them all, Esc lets them go — whichever tool is on
      if (picks.length > 1 && !mod && (e.key === "Delete" || e.key === "Backspace")) {
        e.preventDefault();
        const x = structuredClone(d);
        if (deleteTargets(x, picks)) update(() => x);
        setPicks([]); setSel(null); setSkSel(null);
        return;
      }
      if (picks.length && e.key === "Escape" && !scaleOp && (tool === "select" || tool === "paint" || tool === "scale" || tool === "followme" || tool === "erase")) { setPicks([]); setSel(null); setSkSel(null); return; }
      if (DRAW_TOOLS.includes(tool) && !mod && !planHidden) return; // the plan handles typed lengths while drawing (when it can be drawn in)
      if (!mod && (k === "2" || k === "3")) { setView((v) => (v === (k === "2" ? "2d" : "3d") ? "split" : k === "2" ? "2d" : "3d")); return; }
      if (!mod && (k === "?" || (k === "/" && e.shiftKey))) { setHelp((h) => !h); return; }
      const it = getItem(d, sel);
      // SketchUp keys: L line, R rectangle, F offset, P push/pull, E eraser, T tape measure, Space select
      const sk: Record<string, Tool> = { l: "line", f: "offset", p: "pushpull", e: "erase", t: "measure", c: "circle", q: "rotate", d: "dim", a: "arc", g: "polygon", k: "rrect", u: "protractor", w: "text", s: "scale", j: "followme", b: "paint", ...(it ? {} : { r: "rect", m: "move" }) };
      if (!mod && sk[k]) { pickTool(sk[k]); return; }
      if (!mod && k === " " && tool !== "select") { e.preventDefault(); setTool("select"); return; }
      if (mod && k === "c" && it) { clip.current = it; return; }
      if (mod && k === "v" && clip.current) { e.preventDefault(); const c = copyOf(clip.current); clip.current = c; addAndSelect([c]); return; }
      if (mod && k === "d" && it) { e.preventDefault(); addAndSelect([copyOf(it)]); return; }
      if (!mod && k === "r" && it) { setRepeatOpen(true); setTab(it.kind === "block" ? "structures" : "obstacles"); return; }
      if (!mod && k === "m" && it) { addAndSelect([mirrored(it, e.shiftKey ? "W" : "E", metas)]); return; }
      if (skSel && !mod && (e.key === "Delete" || e.key === "Backspace")) {
        e.preventDefault();
        const t = skSel.t;
        update((x) => {
          const s = x.sketch;
          if (!s) return x;
          if (skSel.line) x.sketch = { ...s, lines: eraseLine(s.lines, skSel.line) };
          else if (t?.kind === "solid") { const b = s.solids.find((q) => q.id === t.id); if (b) x.sketch = deleteShape(s, b); }
          else if (t?.kind === "face") x.sketch = deleteShape(s, t);
          return x;
        });
        setSkSel(null);
        return;
      }
      if (skSel && e.key === "Escape") { setSkSel(null); return; }
      if (!sel || lock2d) return; // nudging / deleting a structure is plan work
      const step = e.shiftKey ? 0.5 : 0.1;
      const mv: Record<string, Pt> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      if (e.key === "Delete" || e.key === "Backspace") {
        update((x) => { x.blocks = x.blocks.filter((b) => b.id !== sel.id); x.obstacles = x.obstacles.filter((o) => o.id !== sel.id); if (x.objects) x.objects = x.objects.filter((o) => o.id !== sel.id); return x; });
        setSel(null);
      } else if (mv[e.key]) {
        e.preventDefault();
        const [dx, dz] = mv[e.key];
        update((x) => {
          x.blocks = x.blocks.map((b) => (b.id === sel.id ? { ...b, x: b.x + dx, z: b.z + dz } : b));
          x.obstacles = x.obstacles.map((o) => (o.id === sel.id ? { ...o, x: o.x + dx, z: o.z + dz } : o));
          if (x.objects) x.objects = x.objects.map((o) => (o.id === sel.id ? { ...o, x: Math.round((o.x + dx) * 100) / 100, z: Math.round((o.z + dz) * 100) / 100 } : o));
          return x;
        });
      } else if (e.key === "Escape") { setSel(null); setTool("select"); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  /** The whole design as one .glb: what is drawn, the structures and objects, and the uploaded model as it is shown. */
  async function designGlb(): Promise<Blob> {
    const failed: string[] = [];
    const lib = await libraryFor(d, metas, failed);
    const objs = await objectsFor(d, failed);
    if (failed.length) throw new Error(`The 3D model of ${failed.join(", ")} could not be loaded — reload the page and try again.`);
    const scene = buildDesignScene(d, lib, objs);
    // the uploaded model goes into the saved model as it is shown (north-up, removed parts left out)
    if (placed && d.base) scene.add(placeBase(baseRaw!, d.base, p.base?.tags ?? null, d.array.wp).group);
    if (!scene.children.length) throw new Error("There is nothing to export yet: draw the roof or place something first.");
    return new Blob([(await new GLTFExporter().parseAsync(scene, { binary: true })) as ArrayBuffer], { type: "model/gltf-binary" });
  }

  const [exporting, setExporting] = useState(false);
  async function exportGlb() {
    if (p.base && !placed) { setError(baseError ? `The uploaded model could not be loaded: ${baseError}` : "The uploaded model is still loading — try again in a moment."); return; }
    setError(null); setExporting(true);
    try {
      const url = URL.createObjectURL(await designGlb());
      const a = document.createElement("a");
      a.href = url; a.download = `${p.projectCode}-design.glb`; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    setExporting(false);
  }

  async function save() {
    if (!stats.panels && !placed?.panels) { setError("Place at least one structure with panels first."); return; }
    if (p.base && !placed) { setError(baseError ? `The uploaded model could not be loaded: ${baseError}` : "The uploaded model is still loading — try again in a moment."); return; }
    if (warnings && !confirm(`${warnings} structure(s) are outside the roof or on an obstruction (shown in red). Save anyway?`)) return;
    setError(null);
    try {
      setSaving("Building the 3D model…");
      const blob = await designGlb();
      setSaving("Uploading…");
      const sent = await uploadFile(blob, (x) => setSaving(uploadText(x)), "studio-design.glb");
      const start = { id: sent.uploadId }, n = sent.chunks;
      setSaving("Saving the design…");
      const r = await fetch(`/api/team/projects/${p.projectId}/versions`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ uploadId: start.id, chunks: n, filename: "studio-design.glb", design: d }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `Save failed (${r.status})`);
      router.push(`/team/projects/${p.projectId}`);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSaving(null);
    }
  }

  const toolHint: Partial<Record<string, string>> = {
    outline: "Click each corner. Lines snap straight, 90° and 45° (red = east–west, green = north–south, pink = along the first side) and line up with other corners. Type a length and press Enter for an exact side. Click the first corner to close.",
    measure: "Tape measure (T): click two points to measure. In the 3D it measures true distances, with the upright and level parts (a parapet: click the roof by it, then its top edge); corners and edges snap.",
    line: "Line (L): click a start point, then each next point. Snaps to endpoints (green), midpoints (cyan), edges (red) and the axes (red line = east–west, green = north–south). Type a length and press Enter for an exact line; → / ← lock an axis. Closing a loop makes a face.",
    rect: "Rectangle (R): click one corner, then the opposite corner — or type width,depth (e.g. 5,3) and press Enter. Tap Ctrl to draw from the centre.",
    offset: "Offset (F): click a face (or the roof), move the mouse inside for an inward offset or outside for an outward one, or type a distance (e.g. 230mm for a parapet wall) and click/Enter. Then Push/Pull the ring up.",
    rotate: "Rotate (Q): grab a line near the end that should turn — it turns about its other end — then move round or type degrees (45, 20, 6 …) + Enter. Or click inside a face, click the point to turn about, click where the angle starts, and turn. Snaps every 15°; Esc cancels.",
    dim: "Dimension (D): click two points; the measurement stays on the drawing (like SketchUp's Dimension tool). Erase it with the Eraser.",
    arc: "Arc (A): click both ends, then how far it bulges — or type the bulge + Enter.",
    polygon: "Polygon (G): click the centre, then a corner or type the radius + Enter. Type 8s + Enter for 8 sides (default 6).",
    rrect: "Rotated rectangle (K): click two points for one side in any direction, then the width (or type it + Enter) — for roofs not square to north.",
    protractor: "Protractor (U): in the plan, click the corner, then along one side; it shows the angle to the mouse; click (or type degrees + Enter) to leave a guide line. In the 3D: click the corner and one point on each side for the true angle (panel tilt …).",
    text: "Text (W): click where the note goes and type it. The Eraser removes it.",
    move: "Move (M): click a line or inside a face, then click where it goes — or type a distance + Enter (→ / ← lock an axis). Lines joined to it stretch to follow.",
    pushpull: "Push/Pull (P): click a face or the roof, move the mouse up to raise it (down to lower it), or type how far — it goes that way — and press Enter. In the 3D view: pull it up or down and let go — it keeps following the mouse until you click again (or type a height + Enter). Esc cancels; Ctrl+Z undoes.",
    paint: "Paint bucket (B): pick a colour in the bar at the top, then click a block, an object, the roof, the walls or the parapet — in the plan or the 3D. Ctrl+Z undoes.",
    scale: "Scale (S): click a block, an object (tank, tree, stair room …), a library object or the roof; move the mouse right to grow it, left to shrink it, and click — or type a factor (1.5, 80%, or 2,1 = twice as wide, same height) + Enter. Esc puts it back.",
    followme: "Follow Me (J): type the wall in the bar at the top (width,height — e.g. 230mm,1m), then click the roof, a block or a drawn face: the wall runs along its whole edge, on the inside.",
    erase: "Eraser (E): click a line to delete it, inside a pulled block to remove the block, or on a panel of a structure to take it out (again to put it back).",
  };
  const hint = tool === "place:block:auto" ? "⚡ Auto layout: click on the roof (or on the block that is the building) to fill it with panels." : tool.startsWith("place:") ? "Click on the roof to place it (or drag from the list)." : toolHint[tool];
  const plan = <PlanView half={half} d={d} metas={metas} tool={tool} setTool={setTool} sel={sel} setSel={setSel} update={update} tileUrl={tileUrl} snap={snap} satellite={satellite} onPlace={place} underlay={underlay} heat={showHeat} skSel={skSel} setSkSel={(s) => { setSkSel(s); if (s) setSel(null); }} locked={lock2d} picks={picks} onPick={!lock2d && (tool === "paint" || tool === "scale" || tool === "followme") ? (t) => onPick(t) : undefined} />;
  const show2d = view !== "3d", show3d = view !== "2d";
  // drawing in the 3D: when only the 3D is shown (or the plan is locked), Line / Rectangle … work right in the 3D
  const surveyAt: "2d" | "3d" | null = !surveyOn || !p.survey ? null : view === "split" ? surveySide : view;
  const planHidden = view === "3d" || lock2d || surveyAt === "2d"; // the plan can't be drawn in: draw in the 3D
  const draw3 = useDraw3d({ d, tool, on: view !== "2d" && !lock3d && surveyAt !== "3d" && planHidden, update, setTool });
  /** Choose a tool. The view stays as it is: drawing, measuring and moving work in the 3D too; only Rotate needs the plan. */
  // ---- Paint bucket, Scale, Follow Me (the plan and the 3D both pick; the change is the same) ----
  const [paintHex, setPaintHex] = useState("#b4613f");
  const [followSpec, setFollowSpec] = useState("230mm,1m");
  const [scaleOp, setScaleOp] = useState<{ t: EditTarget[]; before: Design; f: number; fh: number; typed: string } | null>(null);
  const scaleRef = useRef(scaleOp); scaleRef.current = scaleOp;
  /** Runs an edit on a copy of the design: kept as one undo step, or the reason shown when it can't be done. */
  const tryEdit = (fn: (x: Design) => string | null) => {
    const x = structuredClone(dRef.current);
    const why = fn(x);
    if (why) { showEdgeAlert(`⛔ ${why}`); return false; }
    update(() => x);
    return true;
  };
  const onPick = (t0: EditTarget | null) => {
    // something picked first (pointer, Ctrl + click for more): the tool works on that only, wherever the click is
    const many = picks.length ? picks : null;
    const t = t0 ?? many?.[0] ?? null;
    if (!t) return;
    if (tool === "paint") { tryEdit((x) => { for (const q of many ?? [t]) { const why = paintTarget(x, q, paintHex); if (why && !many) return why; } return null; }); return; }
    if (tool === "followme") {
      const [w, h] = followSpec.split(/[,;]/).map((q) => parseLen(q.trim(), d.units));
      if (w == null || h == null) { showEdgeAlert("⛔ Type the wall as width,height in the bar at the top (e.g. 230mm,1m)."); return; }
      tryEdit((x) => { for (const q of many ?? [t]) { const why = followMe(x, q, w, h); if (why) return why; } return null; });
      return;
    }
    if (tool === "scale") startScale(many ?? [t]);
  };
  const startScale = (ts: EditTarget[]) => {
    const cur = dRef.current;
    if (cur.building.joined && ts.some((t) => t.kind === "solid" || t.kind === "face" || t.kind === "roof" || t.kind === "wall" || t.kind === "parapet")) { showEdgeAlert("⛔ The building is joined — unjoin it first (🔗 Joined at the top)."); return; }
    for (const t of ts) { const why = scaleTarget(structuredClone(cur), t, 1, 1); if (why) { showEdgeAlert(`⛔ ${ts.length > 1 ? `${targetName(cur, t)}: ` : ""}${why}`); return; } }
    const h = hist.current; h.past.push(cur); if (h.past.length > 80) h.past.shift(); h.future = []; h.at = 0;
    setScaleOp({ t: ts, before: cur, f: 1, fh: 1, typed: "" });
  };
  // a scale in progress: the mouse sets the factor, a click fixes it, typing + Enter gives an exact one, Esc puts it back
  useEffect(() => {
    if (!scaleOp) return;
    let x0: number | null = null;
    // kept in the ref at once, so quick typing (1 . 5) never reads an old value
    const setOp = (n: typeof scaleOp | null) => { scaleRef.current = n; setScaleOp(n); };
    const apply = (f: number, fh: number) => {
      const o = scaleRef.current;
      if (!o) return;
      const x = structuredClone(o.before);
      for (const t of o.t) if (scaleTarget(x, t, f, fh)) return;
      setD(x);
      setOp({ ...o, f, fh });
    };
    const stop = (keep: boolean) => {
      const o = scaleRef.current;
      setOp(null);
      if (!o) return;
      if (!keep || (o.f === 1 && o.fh === 1)) { hist.current.past.pop(); setD(o.before); }
    };
    const move = (e: PointerEvent) => {
      const o = scaleRef.current;
      if (!o || o.typed) return;
      if (x0 == null) { x0 = e.clientX; return; }
      let f = Math.exp((e.clientX - x0) / 180);
      const nice = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3].find((v) => Math.abs(v - f) < 0.03);
      f = nice ?? Math.round(f * 100) / 100;
      apply(f, f);
    };
    const down = (e: PointerEvent) => {
      if (e.button !== 0) return;
      if ((e.target as HTMLElement).closest?.("button,input,select,a")) return;
      e.stopPropagation(); e.preventDefault();
      stop(true);
    };
    const key = (e: KeyboardEvent) => {
      const o = scaleRef.current;
      if (!o) return;
      if ((e.target as HTMLElement).closest?.("input,textarea")) return;
      e.stopImmediatePropagation();
      if (e.key === "Escape") { e.preventDefault(); stop(false); return; }
      if (e.key === "Enter") {
        e.preventDefault();
        const v = o.typed ? parseScale(o.typed) : [o.f, o.fh] as [number, number];
        if (!v) { showEdgeAlert("⛔ Type a factor like 1.5, 80% or 2,1 (width, height)."); return; }
        apply(v[0], v[1]);
        queueMicrotask(() => stop(true));
        return;
      }
      if (e.key === "Backspace") { e.preventDefault(); setOp({ ...o, typed: o.typed.slice(0, -1) }); return; }
      if (/^[0-9.,%]$/.test(e.key)) { e.preventDefault(); const typed = (o.typed + e.key).slice(0, 12); setOp({ ...o, typed }); const v = parseScale(typed); if (v) apply(v[0], v[1]); }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerdown", down, { capture: true });
    window.addEventListener("keydown", key, { capture: true });
    return () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerdown", down, { capture: true }); window.removeEventListener("keydown", key, { capture: true }); };
  }, [!!scaleOp]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (tool !== "scale" && scaleRef.current) { const o = scaleRef.current; setScaleOp(null); setD(o.f === 1 && o.fh === 1 ? o.before : (cur) => cur); } }, [tool]);
  const picking = !lock3d && (tool === "paint" || tool === "scale" || tool === "followme");

  // The tools this designer chose to show (saved to their account)
  const [shownTools, setShownTools] = useState<Tool[] | null>(null);
  useEffect(() => {
    let live = true;
    fetch("/api/team/me/studio-tools").then((r) => (r.ok ? r.json() : null)).then((j) => { if (live && j && Array.isArray(j.tools)) setShownTools(j.tools); }).catch(() => {});
    return () => { live = false; };
  }, []);
  const toolPrefs = useMemo(() => ({
    shown: shownTools,
    save: (tools: Tool[]) => {
      setShownTools(tools);
      fetch("/api/team/me/studio-tools", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ tools: tools.filter((t) => !t.startsWith("place:") && t !== "outline") }) })
        .then((r) => { if (!r.ok) setError("Couldn't save your toolbar — try again."); }).catch(() => setError("Couldn't save your toolbar — check the connection."));
    },
  }), [shownTools]);
  const pickTool = (t: Tool) => {
    setTool(t);
    if (picks.length && !lock3d) {
      // a tool chosen with things picked: Scale starts on them, the Eraser takes them out
      if (t === "scale") queueMicrotask(() => startScale(picks));
      if (t === "erase") {
        const x = structuredClone(dRef.current);
        const n = deleteTargets(x, picks);
        if (n) { update(() => x); setPicks([]); setSel(null); setSkSel(null); }
      }
    }
    if (t === "pushpull") return; // works in both views
    // (Move in the 3D: drag a structure or an object; drawn lines move in the plan)
    const planNeeded = t !== "select" && t !== "measure" && t !== "protractor" && t !== "move" && t !== "paint" && t !== "scale" && t !== "followme" && !t.startsWith("place:") && !isDraw3d(t);
    if (planNeeded && view === "3d") setView0("split");
    if (planNeeded && surveyAt === "2d") setSurveySide("3d"); // the plan is needed: the survey goes to the other side
  };

  // the colours of the heat map and the height it looks from
  const heatKey = <>
    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 max-lg:gap-x-2">
      <b className="text-slate-700">🌡 Year&apos;s sun lost</b>
      {HEAT_LEGEND.map(([c, t]) => <span key={c} className="flex items-center gap-1 whitespace-nowrap"><span className="h-3 w-3 rounded-sm" style={{ background: c, opacity: 0.8 }} />{t}</span>)}
    </div>
    <div className="text-slate-500">{heatBusy ? "Working out the shade over the year…" : !heat ? noHeat : `At panel height (${heatHeightText(heat, (m) => fmtLen(m, d.units))} above the roof).${landNote}`}</div>
  </>;
  return (
    <ToolbarPrefs.Provider value={toolPrefs}>
    <div className="flex h-[calc(100dvh-57px)] flex-col lg:flex-row">
      {autoAt && (
        <AutoDialog d={d} at={autoAt} modules={p.modules ?? []} onClose={() => setAutoAt(null)}
          heatFor={(dd, h) => heatFor(dd, h)}
          onPlace={(blocks, replace, m) => {
            update((x) => {
              if (replace.length) x.blocks = x.blocks.filter((b) => !replace.includes(b.id));
              x.blocks.push(...blocks);
              x.array = { ...x.array, wp: m.wp, panelL: m.panelL, panelW: m.panelW };
              return x;
            });
            setSel(null);
          }} />
      )}
      {/* step rail */}
      <nav className="hidden w-[76px] shrink-0 flex-col items-center gap-1 border-r border-slate-200 bg-white py-3 lg:flex" aria-label="Design steps">
        {STEPS.map((s, i) => {
          const on = s.tab === tab, done = i < stepIdx;
          return (
            <button key={s.tab} onClick={() => setTab(s.tab)} aria-current={on ? "step" : undefined}
              className={`flex w-[64px] flex-col items-center gap-1 rounded-xl px-1 py-2 text-[10px] font-semibold leading-tight ${on ? "bg-brand-50 text-brand-700" : "text-slate-500 hover:bg-slate-50"}`}>
              <span className={`flex h-9 w-9 items-center justify-center rounded-full text-base ${on ? "bg-brand-600 text-white" : done ? "bg-green-500 text-white" : "bg-slate-100 text-slate-600"}`}>{done ? "✓" : s.icon}</span>
              {s.label}
            </button>
          );
        })}
      </nav>
      <div style={{ ["--studio-top" as string]: `${topH}px` }} className="relative flex min-h-[55vh] flex-1 overflow-hidden bg-slate-200 max-lg:min-h-[max(64dvh,calc(var(--studio-top)+300px))] max-lg:pt-[var(--studio-top)]">
        {show3d && (
          <div className={`relative h-full ${show2d ? "hidden w-1/2 border-r-2 border-white lg:block" : "w-full"}`}>
            {surveyAt === "3d" && p.survey && <SurveyPane survey={p.survey} onClose={() => setSurveyOn(false)} side="3d" under={view !== "split"} onSwap={view === "split" ? () => setSurveySide("2d") : undefined} onLocation={() => setImgOpen(true)} />}
            <Preview3D d={d} metas={metas} tileUrl={tileUrl} satellite={satellite} half={half} bad={badIds} compact={show2d}
              pulling={!lock3d && tool === "pushpull"} raise={tool === "pushpull"} moving={!lock3d && tool === "move"} setPulling={lock3d ? undefined : (on) => setTool(on ? "pushpull" : "select")} pull={lock3d ? undefined : pull}
              selected={skSel?.t ?? null} arm={lock3d ? null : arm} heat={showHeat}
              onDropPlace={lock3d ? undefined : (t, at) => { placeWithTool(t, at, update, setSel, place); setTool("select"); }}
              onPlace={draw3.onPlace ?? (!lock3d && tool.startsWith("place:") && tool !== "place:block:auto" ? (at) => { placeWithTool(tool, at, update, setSel, place); setTool("select"); } : undefined)}
              onHover={draw3.onHover} ghost={draw3.ghost} placeHint={draw3.hint} wallPlane={draw3.wallPlane}
              measure={tool === "measure" && surveyAt !== "3d"} angle={tool === "protractor" && surveyAt !== "3d"}
              dimTool={tool === "dim" && surveyAt !== "3d"}
              onDim={(a, b) => update((x) => { x.sketch = x.sketch ?? { lines: [], solids: [] }; x.sketch.dims = [...(x.sketch.dims ?? []), { id: dimId(), a: [a[0], a[2]], b: [b[0], b[2]], ya: a[1], yb: b[1] }]; return x; })}
              onDimDelete={tool === "dim" || tool === "erase" ? (id) => update((x) => { if (x.sketch) x.sketch.dims = (x.sketch.dims ?? []).filter((q) => q.id !== id); return x; }) : undefined}
              onPick={picking && surveyAt !== "3d" ? (t) => onPick(t) : undefined} highlight={picks}
              onSelect={lock3d ? undefined : (t) => {
                if (!t && sel) { setSel(null); return; } // a click on empty space lets everything go (Ctrl + click keeps it)
                if (tool === "place:block:auto" && (t?.kind === "roof" || t?.kind === "solid")) {
                  // the auto layout picked in the 3D: the roof, or the block clicked
                  const s = t.kind === "solid" ? d.sketch?.solids.find((q) => q.id === t.id) : null;
                  const at = s ? interiorPoint(s) : d.building.outline.length >= 3 ? interiorPoint({ outline: d.building.outline, holes: [] }) : null;
                  if (at) { setAutoAt(at); setTool("select"); return; }
                }
                if (t?.kind === "struct") { setSkSel(null); setSel({ kind: "block", id: t.id }); return; }
                if (t?.kind === "obstacle") { setSkSel(null); setSel({ kind: "obstacle", id: t.id }); setTab("obstacles"); return; } setSkSel(t ? { from: "3d", t } : null); if (t) setSel(null); }}
              onRemoveShaded={lock3d ? undefined : ({ refs, basePaths }) => update((x) => {
                // shaded studio panels are left out of their structure; shaded panels of the uploaded model are removed
                const by = new Map<string, string[]>();
                for (const r of refs) by.set(r.blockId, [...(by.get(r.blockId) ?? []), r.key]);
                x.blocks = x.blocks.map((b) => (b.kind === "param" && by.has(b.id) ? { ...b, removed: [...new Set([...b.removed, ...by.get(b.id)!])] } : b));
                if (x.base && basePaths.length) x.base.hidden = [...new Set([...x.base.hidden, ...basePaths])];
                return x;
              })}
              base={placed?.group ?? null} onHide={d.base && !lock3d ? (path) => update((x) => { x.base!.hidden = [...new Set([...x.base!.hidden, path])]; return x; }) : undefined}
              onHideSide={d.base && !lock3d ? (s) => update((x) => { x.base!.hiddenSides = [...(x.base!.hiddenSides ?? []), s]; return x; }) : undefined}
              putBack={d.base && !lock3d && ((d.base.hiddenSides?.length ?? 0) + d.base.hidden.length) ? {
                sides: d.base.hiddenSides?.length ?? 0, parts: d.base.hidden.length,
                sidesBack: () => update((x) => { x.base!.hiddenSides = []; return x; }),
                lastBack: () => update((x) => { if (x.base!.hiddenSides?.length) x.base!.hiddenSides = x.base!.hiddenSides.slice(0, -1); else x.base!.hidden = x.base!.hidden.slice(0, -1); return x; }),
                allBack: () => update((x) => { x.base!.hiddenSides = []; x.base!.hidden = []; return x; }),
              } : null} />
            {/* the plan hidden (3D only, locked, or the survey on its side): the drawing tools work right in the 3D */}
            {lock3d && <LockBadge what="3D" onUnlock={() => setLock3d(false)} />}
            {planHidden && !lock3d && surveyAt !== "3d" && (
              <SketchToolbar where="3d" tool={tool} units={d.units} setUnits={(u) => update((x) => { x.units = u; return x; })}
                setTool={pickTool} />
            )}
          </div>
        )}
        {show2d && <div className="relative h-full min-w-0 flex-1">{plan}{surveyAt === "2d" && p.survey && <SurveyPane survey={p.survey} onClose={() => setSurveyOn(false)} side="2d" under={view !== "split"} onSwap={view === "split" ? () => setSurveySide("3d") : undefined} onLocation={() => setImgOpen(true)} />}{lock2d && surveyAt !== "2d" && <LockBadge what="2D" onUnlock={() => setLock2d(false)} />}</div>}
        <div ref={topRef} data-topbar className={`absolute top-3 z-40 flex flex-wrap gap-1 rounded-xl bg-white/95 p-1 shadow-sm ring-1 ring-black/5 max-lg:inset-x-0 max-lg:top-0 max-lg:w-auto max-lg:max-w-none max-lg:rounded-none ${view === "split" ? `${surveyAt !== "2d" ? "lg:left-[calc(50%+12px)]" : "lg:left-3"} lg:max-w-[calc(50%-24px)]` : view === "3d" ? "lg:left-3 lg:w-fit lg:max-w-[calc(100%-340px)]" : "lg:left-3 lg:right-3 lg:w-fit"}`}>
          <Segmented ariaLabel="View" tone="brand" size="custom" value={view} onChange={setView} trackClassName="gap-1" itemClassName="rounded-lg px-3 py-1.5 text-xs"
            options={(["split", "2d", "3d"] as const).map((v) => ({ value: v, label: v === "split" ? "2D + 3D" : v === "2d" ? "Plan" : "3D view", className: v === "split" ? "max-lg:hidden" : "" }))} />
          {show2d && (
            <button onClick={() => setLock2d(!lock2d)} aria-pressed={lock2d} title={lock2d ? "The plan is locked (view only): you can still pan and zoom, but no tool works and nothing can be picked or moved. Click to unlock." : "Lock the plan (view only): you can still pan and zoom, but drawing, moving and picking do nothing until you unlock it."}
              className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold ${lock2d ? "bg-amber-500 text-white" : "text-slate-700 hover:bg-slate-100"}`}>{lock2d ? "🔒" : "🔓"} 2D</button>
          )}
          {show3d && (
            <button onClick={() => setLock3d(!lock3d)} aria-pressed={lock3d} title={lock3d ? "The 3D is locked (view only): you can still turn it, zoom and pan, but nothing can be pulled, picked or changed there. Click to unlock." : "Lock the 3D (view only): turn, zoom and pan still work and it shows what you draw in the plan, but no tool works there until you unlock it."}
              className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold ${lock3d ? "bg-amber-500 text-white" : "text-slate-700 hover:bg-slate-100"}`}>{lock3d ? "🔒" : "🔓"} 3D</button>
          )}
          <button onClick={() => update((x) => { x.building.joined = !x.building.joined; return x; })} aria-pressed={!!d.building.joined}
            title={d.building.joined ? "The building is joined into one piece: Push/Pull, Move, drawing and erasing can't change it. Structures still move, and pulling a structure in 3D raises or lowers only the structure. Click to unjoin." : "Join the finished building into one piece (like a SketchUp group): it can't be changed by mistake, and pulling a structure up or down in 3D moves only the structure."}
            className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold ${d.building.joined ? "bg-emerald-600 text-white" : "text-slate-700 hover:bg-slate-100"}`}>🔗 {d.building.joined ? "Joined" : "Join building"}</button>
          {p.survey && (
            <button onClick={() => {
              if (surveyOn) { setSurveyOn(false); return; }
              // wide screen: the survey on one side, the design on the other (the side being worked on stays)
              if (view !== "split" && window.innerWidth >= 1024) { setSurveySide(view === "3d" ? "2d" : "3d"); setView0("split"); }
              setSurveyOn(true);
            }} title={`Site survey ${p.survey.code}: on one side, the design on the other (⇄ in the survey swaps the sides)`}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${surveyOn ? "bg-energy-500 text-white" : "text-slate-700"}`}>📋 Site survey</button>
          )}
          <span className="mx-1 w-px bg-slate-200" />
          <button onClick={undo} title="Undo (Ctrl+Z)" className="rounded-lg px-2 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100">↶</button>
          <button onClick={redo} title="Redo (Ctrl+Shift+Z)" className="rounded-lg px-2 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100">↷</button>
          <button onClick={() => setImgOpen(!imgOpen)} title="Site location (sun path) and the satellite photo under the design"
            className={`rounded-lg px-2 py-1.5 text-xs font-semibold ${imgOpen ? "bg-slate-800 text-white" : "text-slate-700 hover:bg-slate-100"}`}>🛰 Location &amp; photo{d.site.imagery ? " ✓" : ""}{metresBetween(d.site, p) >= 0.5 ? " ⚠" : ""}</button>
          <button onClick={() => setHeatAll(!heatAll)} aria-pressed={heatAll}
            title={heatAll ? "Heat map on (every step, plan and 3D): green = full sun, yellow / orange / red = more of the year's sun lost to shade. Click to hide." : "Show the shade heat map of the roof (plan and 3D, on every step): see which side gets sun and where the parapet, tanks and trees shade it."}
            className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold ${heatAll ? "bg-orange-500 text-white" : "text-slate-700 hover:bg-slate-100"}`}>🌡 Heat map{heatAll && heatBusy ? " …" : ""}</button>
          {imgOpen && <ImageryPicker d={d} project={{ lat: p.lat, lng: p.lng }} update={update} onClose={() => setImgOpen(false)} projectId={p.projectId} onMoved={() => router.refresh()} wide={wideMap} setWide={setWideMap} />}
          <button onClick={exportGlb} disabled={exporting} title="Export the 3D design as a .glb file: the building, obstructions, panels and structures (with the uploaded model). The satellite photo is not in it."
            className="rounded-lg px-2 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50">{exporting ? "Exporting…" : "⬇ Export GLB"}</button>
          <button onClick={() => setHelp(!help)} title="Keyboard shortcuts (?)" className={`rounded-lg px-2 py-1.5 text-xs font-semibold ${help ? "bg-slate-800 text-white" : "text-slate-700 hover:bg-slate-100"}`}>⌨</button>
          <span role="status" title={auto.state === "error" ? `Not saved: ${auto.msg}. Trying again…` : "Every change is saved automatically. Save design makes the version with the 3D model."}
            className={`flex items-center rounded-lg px-2 py-1.5 text-[11px] font-semibold ${auto.state === "error" ? "bg-red-50 text-red-700" : auto.state === "saved" ? "text-green-700" : "text-slate-500"}`}>
            {auto.state === "saving" || auto.state === "pending" ? "☁ Saving…" : auto.state === "error" ? `⚠ Not saved${auto.msg ? ` (${auto.msg.slice(0, 60)})` : ""} — retrying` : auto.state === "saved" && auto.at ? `☁ Autosaved ${new Date(auto.at).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}` : "☁ Autosave on"}
          </span>
          {show2d && (
            <>
              <span className="mx-1 w-px bg-slate-200" />
              <button onClick={() => setTool(tool === "measure" ? "select" : "measure")} className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold ${tool === "measure" ? "bg-pink-600 text-white" : "text-slate-700"}`}>📏 Measure</button>
              <label className="flex items-center gap-1 px-2 text-xs text-slate-700">Map
                <input type="range" min={0} max={1} step={0.1} value={satellite} onChange={(e) => setSatellite(Number(e.target.value))} className="h-4 w-16" />
              </label>
            </>
          )}
          {/* on a phone in the bar itself: over the picture it would lie on the roof or on the 3D view's buttons */}
          {heatAll && <div data-heat-legend className="basis-full px-2 pb-1 text-[11px] lg:hidden">{heatKey}</div>}
        </div>
        {show2d && (
          <div className={`pointer-events-none absolute top-[60px] z-10 flex justify-center px-3 max-lg:top-[calc(var(--studio-top)+8px)] ${view === "split" ? "inset-x-0 lg:left-1/2" : "inset-x-0"}`}>
            {hint ? (
              <div className="pointer-events-auto max-w-[95%] rounded-xl bg-slate-900/90 px-3 py-2 text-xs text-white shadow">
                {hint} <button className="ml-2 font-semibold underline" onClick={() => setTool("select")}>Done</button>
              </div>
            ) : (
              <div className="max-w-[95%] rounded-xl bg-white/95 px-3 py-2 text-xs text-slate-700 shadow ring-1 ring-black/5">
                <b className="text-brand-700">Step {stepIdx + 1} · {STEPS[stepIdx]?.label}:</b> {STEPS[stepIdx]?.hint}
              </div>
            )}
          </div>
        )}
        {(tool === "paint" || tool === "followme" || scaleOp) && (
          <div className="absolute left-1/2 top-40 z-30 flex max-lg:top-[calc(var(--studio-top)+84px)] max-lg:w-max max-w-[95%] -translate-x-1/2 flex-wrap items-center gap-1.5 rounded-xl bg-white/95 px-2.5 py-1.5 text-xs shadow ring-1 ring-black/10">
            {tool === "paint" && <>
              <b className="text-slate-700">🪣 Paint</b>
              {[...BLOCK_COLORS, { name: "White", hex: "#f8fafc" }, { name: "Cream", hex: "#efe3c8" }, { name: "Terracotta", hex: "#c2410c" }, { name: "Sky blue", hex: "#38bdf8" }, { name: "Dark grey", hex: "#374151" }].map((c) => (
                <button key={c.hex} type="button" title={c.name} aria-label={c.name} onClick={() => { setPaintHex(c.hex); if (picks.length) tryEdit((x) => { for (const q of picks) paintTarget(x, q, c.hex); return null; }); }}
                  className={`h-6 w-6 rounded-md ring-1 ring-black/15 ${paintHex === c.hex ? "outline outline-2 outline-offset-1 outline-brand-600" : ""}`} style={{ background: c.hex }} />
              ))}
              <label className="flex items-center gap-1 text-slate-600" title="Any colour">
                <input type="color" value={paintHex} onChange={(e) => setPaintHex(e.target.value)} className="h-6 w-8 cursor-pointer rounded border-0 bg-transparent p-0" /> other
              </label>
              <span className="text-slate-500">{picks.length ? `colours the ${picks.length} picked (orange) · Esc lets them go` : "then click the roof, walls, parapet, a block or an object"}</span>
            </>}
            {tool === "followme" && <>
              <b className="text-slate-700">Follow Me wall</b>
              <input value={followSpec} onChange={(e) => setFollowSpec(e.target.value.slice(0, 24))} aria-label="Wall width,height" className="w-28 rounded-md border border-slate-300 px-1.5 py-0.5" />
              <span className="text-slate-500">width,height — {picks.length ? `then click anywhere: it goes round the ${picks.length} picked` : "then click the roof, a block or a drawn face"}</span>
            </>}
            {scaleOp && <>
              <b className="text-slate-700">⤡ Scale {scaleOp.t.length > 1 ? `${scaleOp.t.length} things` : targetName(d, scaleOp.t[0])}</b>
              <span className="rounded bg-slate-100 px-1.5 font-mono">{scaleOp.typed ? `typed ${scaleOp.typed}` : `× ${scaleOp.f.toFixed(2)}`}{scaleOp.fh !== scaleOp.f ? ` · height × ${scaleOp.fh.toFixed(2)}` : ""}</span>
              <span className="text-slate-500">move right / left, click to fix · type 1.5 or 2,1 + Enter · Esc puts it back</span>
            </>}
          </div>
        )}
        {edgeAlert && (
          <div className="pointer-events-none absolute inset-x-0 top-3 z-40 flex justify-center px-3">
            <div role="alert" className="pointer-events-auto flex max-w-[95%] items-start gap-2 rounded-xl bg-red-700 px-3 py-2 text-xs font-semibold text-white shadow-lg ring-2 ring-red-300">
              <span>{edgeAlert}</span>
              <button className="ml-1 rounded px-1 text-white/80 hover:bg-white/20" aria-label="Close" onClick={() => setEdgeAlert(null)}>✕</button>
            </div>
          </div>
        )}
        {warnings > 0 && (
          <div className={`pointer-events-none absolute bottom-8 z-10 flex justify-center px-3 max-lg:bottom-[140px] ${view === "split" ? "inset-x-0 lg:left-1/2" : "inset-x-0"}`}>
            <div className="rounded-xl bg-red-600 px-3 py-2 text-xs font-semibold text-white shadow">⚠ {warnings} structure(s) overlap an obstruction or go beyond the roof (red). Move or resize them to continue.</div>
          </div>
        )}
        {shadedBlocks.length > 0 && (
          <div className={`pointer-events-none absolute z-10 flex justify-center px-3 ${warnings > 0 ? "bottom-[76px] max-lg:bottom-[196px]" : "bottom-8 max-lg:bottom-[140px]"} ${view === "split" ? "inset-x-0 lg:left-1/2" : "inset-x-0"}`}>
            <div className="pointer-events-auto max-w-[95%] rounded-xl bg-orange-600 px-3 py-2 text-xs font-semibold text-white shadow">
              ⚠ Shade: {shadedBlocks.reduce((t, x) => t + x.s.bad.length, 0)} panel(s) in {shadedBlocks.length} structure(s) lose more than 15% of the year&apos;s sun
              {(() => { const c = [...new Set(shadedBlocks.flatMap((x) => x.s.causes))].slice(0, 3); return c.length ? ` — shade from ${c.join(", ")}` : ""; })()}.
              {shadedBlocks.some((x) => x.b.kind === "param" || (metas[x.b.templateId] && canRemoveModules(metas[x.b.templateId]))) && (
                <button className="ml-2 rounded-md bg-white/20 px-2 py-0.5 underline-offset-2 hover:bg-white/30" onClick={() => update((x) => {
                  for (const { b, s } of shadedBlocks) if (b.kind === "param" || (metas[b.templateId] && canRemoveModules(metas[b.templateId]))) x.blocks = x.blocks.map((q) => (q.id === b.id ? { ...q, removed: [...new Set([...(q.removed ?? []), ...s.bad])] } : q));
                  return x;
                })}>Leave those panels out</button>
              )}
              {shadedBlocks.some((x) => x.b.kind === "library" && !(metas[x.b.templateId] && canRemoveModules(metas[x.b.templateId]))) && <span className="ml-2 font-normal">Move the library structure(s) to green.</span>}
            </div>
          </div>
        )}
        {/* beside the plan it stays in the 3D half, clear of the plan's tools; on a phone it is in the bar at the top */}
        {heatAll && <div data-heat-legend className={`pointer-events-none absolute z-30 -translate-x-1/2 max-lg:hidden ${view === "split" ? "bottom-[148px] left-1/4" : "bottom-24 left-1/2"} rounded-xl bg-white/95 px-3 py-1.5 text-[11px] shadow ring-1 ring-black/10`}>{heatKey}</div>}
        {help && <ShortcutHelp onClose={() => setHelp(false)} />}
        {show2d && <div className="pointer-events-none absolute bottom-1 right-14 text-[10px] text-white/90 drop-shadow">{p.attribution}</div>}
      </div>

      {/* the panel folded away: a thin strip to bring it back */}
      {!panelOpen && (
        <button type="button" onClick={() => setPanelOpen(true)} title="Show the settings panel again"
          className="flex shrink-0 items-center justify-center gap-2 border-t border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-brand-50 lg:w-10 lg:flex-col lg:border-l lg:border-t-0 lg:px-0 lg:py-3">
          <span className="text-base leading-none">⟨</span>
          <span className="lg:[writing-mode:vertical-rl]">{STEPS[stepIdx]?.label ?? "Settings"} · show panel</span>
        </button>
      )}
      <aside className={`${panelOpen ? "flex" : "hidden"} max-h-[45vh] w-full flex-col border-t border-slate-200 bg-white lg:max-h-none lg:w-[400px] lg:border-l lg:border-t-0`}>
        <div className="relative border-b border-slate-100 p-3 pr-10">
          <button type="button" onClick={() => setPanelOpen(false)} title="Hide this panel: the drawing gets the whole width (bring it back with the strip at the side)" aria-label="Hide the panel"
            className="absolute right-2 top-2 rounded-lg px-2 py-1 text-sm font-bold text-slate-500 ring-1 ring-slate-200 hover:bg-slate-100">⟩</button>
          <div className="text-xs text-slate-500"><Link href={`/team/projects/${p.projectId}`} className="hover:underline">{p.projectCode}</Link> · {p.customerName}</div>
          {p.base && d.base && (
            <BaseCard src={p.base} d={d} update={update} loaded={!!placed} error={baseError} panels={placed?.panels ?? 0} roofFromModel={roofFromModel} />
          )}
          <div className="mt-2 grid grid-cols-4 gap-1.5 text-center">
            <Stat label="Panels" value={placed?.panels ? `${stats.panels} + ${placed.panels}` : String(stats.panels)} />
            <Stat label="System" value={`${stats.kwp.toFixed(2)} kWp`} />
            <Stat label="Roof" value={fmtArea(area, d.units, 0)} />
            <Stat label="Warnings" value={String(warnings)} bad={warnings > 0} />
          </div>
        </div>
        <div className="flex border-b border-slate-200 px-1 text-xs sm:text-sm lg:hidden">
          {STEPS.map((s, i) => (
            <button key={s.tab} onClick={() => setTab(s.tab)} className={`-mb-px flex-1 border-b-2 px-1 py-2.5 font-semibold ${tab === s.tab ? "border-brand-600 text-brand-700" : "border-transparent text-slate-500"}`}>{i + 1}. {s.label}</button>
          ))}
        </div>
        <div className="hidden items-center justify-between border-b border-slate-200 px-4 py-2.5 lg:flex">
          <span className="text-sm font-bold text-slate-900">{STEPS[stepIdx]?.label} settings</span>
          <span className="text-xs text-slate-500">Step {stepIdx + 1} of {STEPS.length}</span>
        </div>
        <div className="flex-1 space-y-4 overflow-y-auto p-4 text-sm">
          {tab === "roof" && <RoofTab d={d} update={update} tool={tool} setTool={pickTool} snap={snap} setSnap={setSnap} />}
          {tab === "structures" && (
            <div className="rounded-xl p-3 ring-1 ring-slate-200">
              <label className="flex items-center gap-2 font-semibold"><input type="checkbox" checked={heatOn} onChange={(e) => setHeatOn(e.target.checked)} /> 🌡 Shade map of the roof</label>
              {heatOn && (
                <>
                  <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-600">
                    {([["#22c55e", "full sun"], ["#facc15", "5–15% lost"], ["#f97316", "15–30%"], ["#dc2626", "over 30%"]] as const).map(([c, t]) => <span key={c} className="flex items-center gap-1"><span className="h-3 w-3 rounded-sm" style={{ background: c, opacity: 0.8 }} />{t}</span>)}
                  </div>
                  <p className="mt-1 text-[11px] text-slate-500">
                    {heatBusy ? "Working out the shade over the year…" : !heat ? noHeat : `Share of the year's direct sun lost at panel height (${heatHeightText(heat, (m) => fmtLen(m, d.units))} above the roof) to the parapet, tanks, trees, buildings… Put panels on green.${landNote}`}
                  </p>
                  {selBlock && (() => { const s = shadeOf(selBlock); return s && s.total ? (
                    <p className={`mt-1 text-xs font-semibold ${s.bad.length ? "text-orange-700" : "text-green-700"}`}>
                      This structure: {s.bad.length ? `${s.bad.length} of ${s.total} panels in shade${s.causes.length ? ` (${s.causes.join(", ")})` : ""}` : "all panels in good sun"} · about {Math.round(s.mean * 100)}% of the year&apos;s sun lost on average.
                    </p>
                  ) : null; })()}
                </>
              )}
            </div>
          )}
          {tab === "structures" && (
            <StructuresTab d={d} metas={metas} templates={p.templates} update={update} selBlock={selBlock} setSel={setSel} setBlock={setBlock}
              tool={tool} setTool={pickTool} isAdmin={p.isAdmin} modules={p.modules ?? []}
              tools={selBlock ? <ItemTools it={{ kind: "block", b: selBlock }} units={d.units} metas={metas} add={addAndSelect} open={repeatOpen} setOpen={setRepeatOpen} /> : null} />
          )}
          {tab === "obstacles" && <ObstaclesTab d={d} update={update} sel={selObstacle} setSel={setSel} setObstacle={setObstacle} tool={tool} setTool={pickTool}
            selObject={selObject} objLib={objLib} reloadObjLib={loadObjLib}
            tools={selObstacle ? <ItemTools it={{ kind: "obstacle", o: selObstacle }} units={d.units} metas={metas} add={addAndSelect} open={repeatOpen} setOpen={setRepeatOpen} /> : null} />}
          {tab === "inverter" && <InverterTab d={d} update={update} kwp={stats.kwp} inverters={p.inverters ?? []} />}
        </div>
        <div className="border-t border-slate-100 p-3">
          {error && <p className="mb-2 rounded-lg bg-red-50 p-2 text-xs text-red-700">{error}</p>}
          {warnings > 0 && <p className="mb-2 text-xs text-red-700">⚠ {warnings} structure(s) outside the roof or on an obstruction.</p>}
          {nextStep && (
            <button className="btn-secondary mb-2 w-full py-2.5" disabled={(tab === "roof" && !roofDone) || (tab === "structures" && warnings > 0)}
              title={tab === "roof" && !roofDone ? "Draw the roof first" : tab === "structures" && warnings > 0 ? "Fix the structures shown in red first" : undefined}
              onClick={() => { setTool("select"); setTab(nextStep.tab); }}>
              Next: {nextStep.label} →
            </button>
          )}
          <button className="btn-primary w-full py-3" disabled={!!saving} onClick={save}>{saving ?? (placed?.panels ? `Save design (${stats.panels + placed.panels} panels)` : `Save design (${stats.panels} panels, ${stats.kwp.toFixed(2)} kWp)`)}</button>
        </div>
      </aside>
    </div>
    </ToolbarPrefs.Provider>
  );
}

/** The object library: 3D models the design team uploaded (trees, ladders, stairs, walkways …), put in with a click. */
function ObjectLibrary({ d, update, tool, setTool, lib, reload, sel, setSel }: {
  d: Design; update: (fn: (x: Design) => Design) => void; tool: Tool; setTool: (t: Tool) => void;
  lib: { objects: LibraryObject[]; canUpload: boolean } | null; reload: () => void; sel: PlacedObject | null; setSel: (s: Selection) => void;
}) {
  const u = d.units;
  const [cat, setCat] = useState<ObjectCategory | "all">("all");
  const [up, setUp] = useState<{ file: File; name: string; category: ObjectCategory; size: [number, number, number] } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const objs = (lib?.objects ?? []).filter((o) => !hidden.has(o.id));
  const shown = objs.filter((o) => cat === "all" || o.category === cat);
  const setObj = (patch: Partial<PlacedObject>) => sel && update((x) => { x.objects = (x.objects ?? []).map((o) => (o.id === sel.id ? { ...o, ...patch } : o)); return x; });

  async function choose(f: File | null) {
    setMsg(null); setUp(null);
    if (!f) return;
    if (!/\.glb$/i.test(f.name)) { setMsg({ ok: false, text: "Choose a .glb file (SketchUp / Blender: export as glTF binary)." }); return; }
    if (f.size > 60 * 1024 * 1024) { setMsg({ ok: false, text: "That model is over 60 MB — simplify it first." }); return; }
    setBusy("Reading the model…");
    try {
      const { loadModel } = await import("@/lib/scene/load");
      const blobUrl = URL.createObjectURL(f);
      const o = await loadModel(blobUrl, "GLB").finally(() => URL.revokeObjectURL(blobUrl));
      const { size } = fitModel(o);
      const n = f.name.replace(/\.glb$/i, "").replace(/[_-]+/g, " ").trim().slice(0, 80);
      const guess = OBJECT_CATEGORIES.find((c) => n.toLowerCase().includes(c)) ?? "other";
      setUp({ file: f, name: n.length >= 2 ? n : "Object", category: guess, size });
    } catch (e) { setMsg({ ok: false, text: `Could not read it: ${e instanceof Error ? e.message : String(e)}` }); }
    setBusy(null);
  }
  async function send() {
    if (!up) return;
    setBusy("Uploading…"); setMsg(null);
    try {
      const sent = await uploadFile(up.file, (x) => setMsg({ ok: true, text: uploadText(x) }));
      const start = { id: sent.uploadId }, n = sent.chunks;
      const r = await fetch("/api/team/objects", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ uploadId: start.id, chunks: n, name: up.name, category: up.category, size: up.size }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? "Could not save");
      setMsg({ ok: true, text: `Added “${up.name}” — click it below, then click where it goes.` });
      setUp(null); setCat(up.category); reload();
    } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) }); }
    setBusy(null);
  }
  // Take out of the library: it goes from the list at once with Undo for a few seconds; only then is it sent
  // (designs that already use it keep it either way).
  function remove(o: LibraryObject) {
    const hide = (on: boolean) => setHidden((h) => { const n = new Set(h); if (on) n.add(o.id); else n.delete(o.id); return n; });
    hide(true);
    if (tool === `place:asset:${o.id}`) setTool("select");
    toast.undo(`“${o.name}” taken out of the library`, {
      onUndo: () => hide(false),
      onCommit: async () => {
        const r = await fetch(`/api/team/objects/${o.id}`, { method: "DELETE", keepalive: true }).catch(() => null);
        if (r?.ok) { reload(); return; }
        hide(false);
        toast.error(`Could not take “${o.name}” out of the library`);
      },
    });
  }

  return (
    <details className="rounded-xl p-3 ring-1 ring-slate-200" open>
      <summary className="cursor-pointer font-semibold">📦 Object library (3D models)</summary>
      <p className="mt-1 text-[11px] text-slate-500">Trees, ladders, stairs, walkways … uploaded by the design team. Click one, then click the plan or the 3D where it goes (or drag it there) — it stands on the roof, a block or the ground under it. Scale (S) makes it bigger or smaller; Move (M) moves it; Paint (B) colours it.</p>
      <div className="mt-2 flex flex-wrap gap-1">
        {(["all", ...OBJECT_CATEGORIES] as const).filter((c) => c === "all" || objs.some((o) => o.category === c)).map((c) => (
          <button key={c} onClick={() => setCat(c)} className={`rounded-full px-2 py-0.5 text-[11px] ring-1 ${cat === c ? "bg-brand-600 text-white ring-brand-600" : "ring-slate-200 text-slate-600 hover:bg-slate-50"}`}>{c === "all" ? "All" : CATEGORY_LABEL[c]}</button>
        ))}
      </div>
      {!lib ? <p className="mt-2 text-xs text-slate-500">Loading…</p> : !objs.length ? <p className="mt-2 text-xs text-slate-500">No objects yet.{lib.canUpload ? " Add the first one below." : ""}</p> : (
        <div className="mt-2 grid grid-cols-2 gap-1.5">
          {shown.map((o) => (
            <div key={o.id} className="group relative">
              <button onClick={() => setTool(`place:asset:${o.id}`)} {...dragPlace(`place:asset:${o.id}`)}
                className={`w-full rounded-lg px-2 py-1.5 text-left text-xs ring-1 ${tool === `place:asset:${o.id}` ? "bg-brand-50 ring-2 ring-brand-600" : "ring-slate-200 hover:bg-slate-50"}`}>
                <span className="font-semibold text-slate-800">{o.name}</span>
                <span className="block text-[10px] text-slate-500">{fmtLen(o.size[1], u)} high · {fmtLen(o.size[0], u)} × {fmtLen(o.size[2], u)}</span>
              </button>
              {o.canEdit && <button onClick={() => remove(o)} title="Take it out of the library" aria-label={`Remove ${o.name}`} className="absolute right-1 top-1 hidden rounded px-1 text-[11px] text-red-600 hover:bg-red-50 group-hover:block">✕</button>}
            </div>
          ))}
        </div>
      )}
      {lib?.canUpload && (
        <div className="mt-3 rounded-lg bg-slate-50 p-2">
          <label className="text-[11px] font-semibold text-slate-700">Add a model (.glb)
            <input type="file" accept=".glb" className="mt-1 block w-full text-[11px] file:mr-2 file:rounded-md file:border-0 file:bg-brand-50 file:px-2 file:py-1 file:font-semibold file:text-brand-700" onChange={(e) => { void choose(e.target.files?.[0] ?? null); e.target.value = ""; }} />
          </label>
          {up && (
            <div className="mt-2 space-y-1.5 text-xs">
              <input className="input py-1 text-xs" value={up.name} maxLength={80} onChange={(e) => setUp({ ...up, name: e.target.value })} aria-label="Name" />
              <select className="input py-1 text-xs" value={up.category} onChange={(e) => setUp({ ...up, category: e.target.value as ObjectCategory })} aria-label="Kind">
                {OBJECT_CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
              </select>
              <p className="text-[11px] text-slate-600">Size read from the model: {fmtLen(up.size[0], u)} wide · {fmtLen(up.size[2], u)} deep · {fmtLen(up.size[1], u)} high. If that is wrong (modelled in cm or inches), it can be scaled after placing.</p>
              <button className="btn-primary w-full py-1.5 text-xs" disabled={!!busy || up.name.trim().length < 2} onClick={send}>Add to the library</button>
            </div>
          )}
        </div>
      )}
      {busy && <p className="mt-2 text-xs text-slate-500">{busy}</p>}
      {msg && <p className={`mt-2 rounded-lg p-2 text-xs ${msg.ok ? "bg-green-50 text-green-800" : "bg-red-50 text-red-700"}`}>{msg.text}</p>}
      {sel && (
        <div className="mt-3 space-y-2 rounded-xl p-3 ring-2 ring-orange-300">
          <input className="input" value={sel.name} maxLength={80} onChange={(e) => setObj({ name: e.target.value })} aria-label="Name" />
          <div className="grid grid-cols-2 gap-2">
            <Num label="Size (%)" value={Math.round(sel.scale[1] * 100)} step={5} min={1} max={5000} onChange={(v) => { const k = v / 100 / (sel.scale[1] || 1); setObj({ scale: [Math.round(sel.scale[0] * k * 1000) / 1000, Math.round(v * 10) / 1000, Math.round(sel.scale[2] * k * 1000) / 1000] }); }} />
            <Num label="Rotate (°)" value={sel.rot} step={5} min={-180} max={180} onChange={(v) => setObj({ rot: v })} />
            <Len label="Height" value={sel.size[1] * sel.scale[1]} units={u} onChange={(m) => setObj({ scale: [sel.scale[0], Math.round((m / sel.size[1]) * 1000) / 1000, sel.scale[2]] })} />
            <Len label="Width" value={sel.size[0] * sel.scale[0]} units={u} onChange={(m) => setObj({ scale: [Math.round((m / sel.size[0]) * 1000) / 1000, sel.scale[1], sel.scale[2]] })} />
            <Len label="Depth" value={sel.size[2] * sel.scale[2]} units={u} onChange={(m) => setObj({ scale: [sel.scale[0], sel.scale[1], Math.round((m / sel.size[2]) * 1000) / 1000] })} />
            <Len label="Raised by" value={Math.max(0.001, sel.lift ?? 0)} units={u} onChange={(m) => setObj({ lift: m <= 0.001 ? undefined : m })} />
          </div>
          <label className="flex items-center gap-2 text-xs text-slate-700">
            <input type="checkbox" className="h-4 w-4 accent-brand-600" checked={sel.shade !== false} onChange={(e) => setObj({ shade: e.target.checked ? undefined : false })} />
            Casts shade on the panels (shade map)
          </label>
          {sel.color && <button className="btn-secondary w-full text-xs" onClick={() => setObj({ color: undefined })}>Back to its own colours</button>}
          <button className="btn-ghost w-full text-red-700" onClick={() => { update((x) => { x.objects = (x.objects ?? []).filter((o) => o.id !== sel.id); return x; }); setSel(null); }}>Delete</button>
        </div>
      )}
    </details>
  );
}

/** A button in the list that can also be dragged onto the plan or the 3D view and let go where the thing goes. */
const dragPlace = (tool: string) => ({
  draggable: true,
  onDragStart: (e: React.DragEvent) => { e.dataTransfer.setData("text/evg-place", tool); e.dataTransfer.effectAllowed = "copy"; },
});

// ---------------------------------------------------------------- the uploaded model

function BaseCard({ src, d, update, loaded, error, panels, roofFromModel }: {
  src: BaseSource; d: Design; update: (fn: (x: Design) => Design) => void; loaded: boolean; error: string | null; panels: number; roofFromModel: () => number | null;
}) {
  const b = d.base!;
  const [turn, setTurn] = useState(String(b.northOffsetDeg));
  return (
    <div className="mt-2 space-y-1.5 rounded-xl bg-indigo-50 p-2.5 text-xs text-indigo-950 ring-1 ring-indigo-200">
      <div className="flex items-center justify-between gap-2">
        <b className="truncate">Uploaded model v{b.number} · {src.filename}</b>
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${error ? "bg-red-100 text-red-700" : loaded ? "bg-green-100 text-green-700" : "bg-white text-slate-600"}`}>{error ? "Failed" : loaded ? "Loaded" : "Loading…"}</span>
      </div>
      {error && <p className="text-red-700">{error}</p>}
      <p className="text-indigo-900/80">{panels} panel{panels === 1 ? "" : "s"} in the model. Click a part in the 3D view to remove it; draw, add structures and blocks on top. Saving makes a new version with everything.</p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <label className="flex items-center gap-1">North rotation
          <input className="input w-16 px-1.5 py-0.5 text-xs" inputMode="decimal" value={turn} onChange={(e) => setTurn(e.target.value)}
            onBlur={() => { const v = Number(turn); if (Number.isFinite(v)) update((x) => { x.base!.northOffsetDeg = ((v % 360) + 360) % 360; return x; }); }} />°
        </label>
        {b.hidden.length > 0 && <button className="font-semibold text-indigo-700 underline" onClick={() => update((x) => { x.base!.hidden = []; return x; })}>Bring back {b.hidden.length} removed part{b.hidden.length > 1 ? "s" : ""}</button>}
        {d.building.outline.length >= 3 && (
          <button className="font-semibold text-indigo-700 underline" onClick={() => { const y = roofFromModel(); if (y != null) update((x) => { x.building.floors = 1; x.building.floorHeight = Math.max(0.1, y); return x; }); else alert("No roof of the model under the outline's centre."); }}>Roof height from the model</button>
        )}
      </div>
      <label className="flex items-center gap-2"><input type="checkbox" checked={!!d.building.ghost} onChange={(e) => update((x) => { x.building.ghost = e.target.checked; return x; })} />
        Roof outline marks the roof area only (the building comes from the model)</label>
    </div>
  );
}

// ---------------------------------------------------------------- small inputs

function Stat({ label, value, bad }: { label: string; value: string; bad?: boolean }) {
  return <div className={`rounded-lg px-1 py-1.5 ${bad ? "bg-red-50 text-red-700" : "bg-brand-50"}`}><div className="text-[10px] text-slate-500">{label}</div><div className="text-xs font-semibold tabular-nums sm:text-sm">{value}</div></div>;
}

function Num({ label, value, onChange, step, min, max }: { label: string; value: number; onChange: (v: number) => void; step: number; min: number; max: number }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <label className="block">
      <span className="mb-1 block text-[11px] font-medium text-slate-600">{label}</span>
      <input className="input px-2 py-1.5 text-sm" inputMode="decimal" type="number" step={step} min={min} max={max} value={text}
        onChange={(e) => { setText(e.target.value); const v = parseFloat(e.target.value); if (Number.isFinite(v)) onChange(Math.min(max, Math.max(min, v))); }} />
    </label>
  );
}

/** Length input in the design's units (accepts 40' 6", 40 6, 12.3m). */
function Len({ label, value, units, onChange, zero }: { label?: string; value: number; units: Units; onChange: (m: number) => void; zero?: boolean }) {
  const [text, setText] = useState(fmtLen(value, units));
  const [bad, setBad] = useState(false);
  useEffect(() => { setText(fmtLen(value, units)); setBad(false); }, [value, units]);
  const commit = () => {
    if (text === fmtLen(value, units)) return setBad(false); // left as it was: the exact length stays, not the rounded text
    const m = parseLen(text, units);
    if (m != null && Number.isFinite(m) && (m > 0 || (zero && m === 0))) onChange(m); else setBad(true);
  };
  return (
    <label className="block">
      {label && <span className="mb-1 block text-[11px] font-medium text-slate-600">{label}</span>}
      <input className={`input px-2 py-1.5 text-sm ${bad ? "ring-red-400" : ""}`} value={text} placeholder={units === "ft" ? `40' 6"` : units === "mm" ? "12300" : "12.3"}
        onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} />
    </label>
  );
}

function Stepper({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (v: number) => void }) {
  return (
    <div>
      <span className="mb-1 block text-[11px] font-medium text-slate-600">{label}</span>
      <div className="flex items-center gap-1">
        <button className="btn-secondary h-8 w-8 p-0" disabled={value <= min} onClick={() => onChange(value - 1)}>−</button>
        <span className="w-8 text-center font-semibold tabular-nums">{value}</span>
        <button className="btn-secondary h-8 w-8 p-0" disabled={value >= max} onClick={() => onChange(value + 1)}>+</button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Roof

function RoofTab({ d, update, tool, setTool, snap, setSnap }: {
  d: Design; update: (fn: (x: Design) => Design) => void; tool: Tool; setTool: (t: Tool) => void; snap: boolean; setSnap: (v: boolean) => void;
}) {
  const u = d.units;
  const [rw, setRw] = useState(12.19), [rd, setRd] = useState(9.14); // 40' × 30'
  const [steps, setSteps] = useState<{ bearing: number; length: number }[]>([{ bearing: 90, length: 12.19 }, { bearing: 180, length: 9.14 }, { bearing: 270, length: 12.19 }]);
  const edges = edgesOf(d.building.outline);
  const walked = walk([0, 0], steps);
  const gap = closingGap(walked);
  const centre = (pts: Pt[]): Pt[] => {
    const cx = pts.reduce((s, q) => s + q[0], 0) / pts.length, cz = pts.reduce((s, q) => s + q[1], 0) / pts.length;
    return pts.map(([x, z]) => [Math.round((x - cx) * 1000) / 1000, Math.round((z - cz) * 1000) / 1000]);
  };
  const setOutline = (pts: Pt[]) => update((x) => { x.building.outline = pts; return x; });
  const shift = (dx: number, dz: number) => update((x) => { x.building.outline = x.building.outline.map(([a, b]) => [a + dx, b + dz]); return x; });
  const rotate = (deg: number) => update((x) => {
    const o = x.building.outline;
    const cx = o.reduce((s, q) => s + q[0], 0) / o.length, cz = o.reduce((s, q) => s + q[1], 0) / o.length;
    const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
    x.building.outline = o.map(([a, b]) => [cx + (a - cx) * c - (b - cz) * s, cz + (a - cx) * s + (b - cz) * c]);
    return x;
  });

  return (
    <>
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-slate-600">Units</span>
        <Segmented ariaLabel="Units" tone="brand" value={u} onChange={(x) => update((q) => { q.units = x; return q; })} trackClassName="rounded-full bg-slate-100 p-0.5"
          options={(["ft", "m", "mm"] as const).map((x) => ({ value: x, label: UNIT_NAMES[x] }))} />
      </div>

      <details className="rounded-xl p-3 ring-1 ring-slate-200" open={!d.building.outline.length}>
        <summary className="cursor-pointer font-semibold">▭ Rectangle roof</summary>
        <div className="mt-2 grid grid-cols-2 gap-2">
          <Len label="East–west length" value={rw} units={u} onChange={setRw} />
          <Len label="North–south length" value={rd} units={u} onChange={setRd} />
        </div>
        <button className="btn-secondary mt-2 w-full" onClick={() => setOutline(rectangle(rw, rd))}>Draw rectangle</button>
      </details>

      <details className="rounded-xl p-3 ring-1 ring-slate-200">
        <summary className="cursor-pointer font-semibold">↳ Site survey: walk the edges</summary>
        <p className="mt-1 text-xs text-slate-500">Start at any corner and enter each side in order: direction and length. The last side closes the roof automatically.</p>
        <ol className="mt-2 space-y-1.5">
          {steps.map((s, i) => (
            <li key={i} className="grid grid-cols-[20px_88px_1fr_24px] items-center gap-1.5">
              <span className="text-xs text-slate-400">{i + 1}.</span>
              <select className="input px-1.5 py-1.5 text-sm" value={DIRS.find(([, b]) => b === s.bearing) ? s.bearing : -1}
                onChange={(e) => setSteps(steps.map((x, k) => (k === i ? { ...x, bearing: Number(e.target.value) } : x)))}>
                {DIRS.map(([n, b]) => <option key={n} value={b}>{bearingLong(b)}</option>)}
              </select>
              <Len value={s.length} units={u} onChange={(m) => setSteps(steps.map((x, k) => (k === i ? { ...x, length: m } : x)))} />
              <button className="text-red-500" onClick={() => setSteps(steps.filter((_, k) => k !== i))} title="Remove">✕</button>
            </li>
          ))}
        </ol>
        <div className="mt-2 flex items-center justify-between text-xs">
          <button className="font-semibold text-brand-700" onClick={() => setSteps([...steps, { bearing: ((steps[steps.length - 1]?.bearing ?? 0) + 90) % 360, length: 3 }])}>+ Add side</button>
          <span className="text-slate-500">Closing side: {gap > 0.005 ? `${bearingLong(bearingOf(walked[0][0] - walked[walked.length - 1][0], walked[0][1] - walked[walked.length - 1][1]))} ${fmtLen(gap, u)}` : "closed ✓"}</span>
        </div>
        <button className="btn-secondary mt-2 w-full" disabled={steps.length < 2} onClick={() => setOutline(centre(walked))}>Draw from survey</button>
      </details>

      <details className="rounded-xl p-3 ring-1 ring-slate-200">
        <summary className="cursor-pointer font-semibold">✎ Trace on the satellite map</summary>
        <label className="mt-2 flex items-center gap-2 text-xs"><input type="checkbox" className="h-4 w-4 accent-brand-600" checked={snap} onChange={(e) => setSnap(e.target.checked)} /> Smart snapping: straight, 90°, 45°, line up with corners</label>
        <p className="mt-1 text-[11px] text-slate-500">Click corners; type a length + Enter for an exact side; Backspace removes the last corner; click the first corner, press Enter or right-click to finish. Afterwards drag corners, drag the small squares to add a corner, select a corner and press Delete to remove it. Ctrl+Z undoes.</p>
        <button className="btn-secondary mt-2 w-full" onClick={() => { update((x) => { x.building.outline = []; return x; }); setTool("outline"); }}>{tool === "outline" ? "Tracing… (click corners)" : "Start tracing"}</button>
      </details>

      {edges.length >= 3 && (
        <div className="rounded-xl p-3 ring-1 ring-brand-200">
          <div className="font-semibold">Sides of the roof</div>
          <p className="text-xs text-slate-500">{isRectangle(d.building.outline) ? "Rectangle: changing a side also changes the opposite side." : "Change a length to match your survey; the following corners move with it."}</p>
          <ul className="mt-2 space-y-1.5">
            {edges.map((e) => (
              <li key={e.i} className="grid grid-cols-[1fr_110px] items-center gap-2">
                <span className="text-xs"><b>{bearingLong(e.side)}</b> side <span className="text-slate-400">({bearingName(e.bearing)}-running)</span></span>
                {e.i < edges.length - 1 || isRectangle(d.building.outline)
                  ? <Len value={e.length} units={u} onChange={(m) => update((x) => { x.building.outline = setSideLength(x.building.outline, e.i, m); return x; })} />
                  : <span className="text-right text-xs font-semibold">{fmtLen(e.length, u)} <span className="font-normal text-slate-400">(closing)</span></span>}
              </li>
            ))}
          </ul>
          <div className="mt-3">
            <div className="text-[11px] font-medium text-slate-600">Line up with the satellite photo</div>
            <div className="mt-1 flex flex-wrap gap-1">
              {([["←", -0.25, 0], ["→", 0.25, 0], ["↑", 0, -0.25], ["↓", 0, 0.25]] as const).map(([l, dx, dz]) => <button key={l} className="btn-secondary h-8 w-8 p-0" onClick={() => shift(dx, dz)}>{l}</button>)}
              <button className="btn-secondary h-8 px-2 text-xs" onClick={() => rotate(-1)}>⟲ 1°</button>
              <button className="btn-secondary h-8 px-2 text-xs" onClick={() => rotate(1)}>⟳ 1°</button>
              <button className="btn-secondary h-8 px-2 text-xs" onClick={() => rotate(-5)}>⟲ 5°</button>
              <button className="btn-secondary h-8 px-2 text-xs" onClick={() => rotate(5)}>⟳ 5°</button>
            </div>
          </div>
        </div>
      )}

      <div className="grid grid-cols-3 gap-2">
        <Num label="Floors" value={d.building.floors} step={1} min={1} max={30} onChange={(v) => update((x) => { x.building.floors = v; return x; })} />
        <Len label="Floor height" value={d.building.floorHeight} units={u} onChange={(m) => update((x) => { x.building.floorHeight = m; return x; })} />
        <Len label="Parapet height" value={Math.max(0.01, d.building.parapet)} units={u} onChange={(m) => update((x) => { x.building.parapet = m; return x; })} />
      </div>
      <p className="text-xs text-slate-500">Roof level {fmtLen(roofHeight(d), u)} above ground.</p>

      <div className="rounded-xl p-3 ring-1 ring-slate-200">
        <div className="font-semibold">Roof type</div>
        <div className="mt-2 flex gap-1">
          <button className={`chip ${d.building.roof.type === "flat" ? "bg-brand-600 text-white ring-brand-600" : "bg-white text-slate-700 ring-slate-300"}`} onClick={() => update((x) => { x.building.roof = { type: "flat" }; return x; })}>Flat (RCC)</button>
          <button className={`chip ${d.building.roof.type === "mono" ? "bg-brand-600 text-white ring-brand-600" : "bg-white text-slate-700 ring-slate-300"}`} onClick={() => update((x) => { x.building.roof = { type: "mono", slopeDeg: 10, downBearing: 180 }; return x; })}>Sloped (tin shed)</button>
        </div>
        {d.building.roof.type === "mono" && (
          <div className="mt-2 grid grid-cols-2 gap-2">
            <Num label="Slope (°)" value={d.building.roof.slopeDeg} step={1} min={1} max={45} onChange={(v) => update((x) => { if (x.building.roof.type === "mono") x.building.roof.slopeDeg = v; return x; })} />
            <label className="block"><span className="mb-1 block text-[11px] font-medium text-slate-600">Slopes down towards</span>
              <select className="input px-2 py-1.5 text-sm" value={d.building.roof.downBearing} onChange={(e) => update((x) => { if (x.building.roof.type === "mono") x.building.roof.downBearing = Number(e.target.value); return x; })}>
                {DIRS.map(([n, b]) => <option key={n} value={b}>{bearingLong(b)}</option>)}
              </select>
            </label>
          </div>
        )}
        <RoofParts d={d} update={update} />
        {d.building.roof.type === "mono" && d.building.outline.length < 3 && (
          <p className="mt-2 text-[11px] text-slate-600">
            {shedOf(d)
              ? "No roof outline is drawn, so the slope goes on the blocks pulled up from the ground (your building): the block height is the low edge, and the roof rises from there."
              : "Draw the roof (rectangle, site survey or tracing), or pull a block up from the ground as the building: the slope goes on its top."}
          </p>
        )}
      </div>
    </>
  );
}

// ---------------------------------------------------------------- Structures

/** A project uses one panel: picking a module sets Wp and size for the auto-fill and every structure. */
function applyPanel(x: Design, m: StudioModule): Design {
  const L = Math.max(m.lengthMm, m.widthMm) / 1000, W = Math.min(m.lengthMm, m.widthMm) / 1000;
  x.array = { ...x.array, wp: m.wp, panelL: L, panelW: W };
  x.blocks = x.blocks.map((b) => ("panelL" in b ? { ...b, wp: m.wp, panelL: L, panelW: W } : b));
  return x;
}

function ModuleSelect({ modules, wp, onPick }: { modules: StudioModule[]; wp: number; onPick: (m: StudioModule) => void }) {
  if (!modules.length) return null;
  const makes = [...new Set(modules.map((m) => m.make))];
  return (
    <div>
      <label className="mb-1 block text-[11px] font-medium text-slate-600">Module (sets Wp and panel size of every structure)</label>
      <select className="input py-1.5 text-xs" value="" onChange={(e) => { const m = modules.find((x) => x.id === e.target.value); if (m) onPick(m); }}>
        <option value="">Choose make &amp; model… (now {wp} Wp)</option>
        {makes.map((mk) => (
          <optgroup key={mk} label={mk}>
            {modules.filter((m) => m.make === mk).map((m) => <option key={m.id} value={m.id}>{m.wp} Wp · {m.model} · {m.tech}{m.dcr ? " · DCR" : ""}</option>)}
          </optgroup>
        ))}
      </select>
    </div>
  );
}

function StructuresTab({ d, metas, templates, update, selBlock, setSel, setBlock, tool, setTool, isAdmin, modules, tools }: {
  d: Design; metas: Record<string, TemplateMeta>; templates: TemplateMeta[]; update: (fn: (x: Design) => Design) => void;
  selBlock: Block | null; setSel: (s: Selection) => void; setBlock: (id: string, patch: Record<string, unknown>) => void;
  tool: Tool; setTool: (t: Tool) => void; isAdmin: boolean; modules: StudioModule[]; tools: React.ReactNode;
}) {
  const u = d.units;
  const a = d.array;
  const dragProps = (what: string) => ({
    draggable: true,
    onDragStart: (e: React.DragEvent) => { e.dataTransfer.setData("text/evg-block", what); e.dataTransfer.effectAllowed = "copy"; },
    onClick: () => setTool(`place:block:${what}`),
  });
  const setA = <K extends keyof Design["array"]>(k: K, v: Design["array"][K]) => update((x) => { x.array[k] = v; return x; });
  const dup = (b: Block) => { const id = uid(); update((x) => { x.blocks.push({ ...structuredClone(b), id, x: b.x + 1, z: b.z + 1 }); return x; }); setSel({ kind: "block", id }); };
  const del = (b: Block) => { update((x) => { x.blocks = x.blocks.filter((q) => q.id !== b.id); return x; }); setSel(null); };

  return (
    <>
      <div>
        <div className="mb-1 flex items-center justify-between">
          <span className="font-semibold">Add a structure</span>
          {isAdmin && <Link href="/team/library" className="text-xs font-semibold text-brand-700">Manage library →</Link>}
        </div>
        <p className="mb-2 text-xs text-slate-500">Drag onto the roof, or click then click the roof.</p>
        <button onClick={() => setTool("place:block:auto")}
          className={`mb-2 w-full rounded-xl p-2.5 text-left text-xs ring-1 ${tool === "place:block:auto" ? "bg-amber-100 ring-2 ring-amber-500" : "bg-gradient-to-r from-amber-50 to-white ring-amber-300 hover:bg-amber-50"}`}>
          <div className="font-semibold text-slate-900">⚡ Auto layout (pre-sale)</div>
          <div className="text-slate-600">{tool === "place:block:auto" ? "Now click on the roof (or the block that is the building)…" : "Click here, then click the roof: pick the module and tilt — panels go on the shade-free part, rows spaced so they don't shade each other, with the total kWp."}</div>
        </button>
        <div className="grid grid-cols-2 gap-2">
          <div {...dragProps("param")} className={`cursor-grab rounded-xl p-2 text-xs ring-1 ${tool === "place:block:param" ? "ring-2 ring-brand-500" : "ring-slate-200"} hover:bg-slate-50`}>
            <div className="flex h-16 items-center justify-center rounded-lg bg-blue-50 text-2xl">▦</div>
            <div className="mt-1 font-semibold">Adjustable structure</div>
            <div className="text-slate-500">rows × columns, any Wp</div>
          </div>
          {templates.map((t) => (
            <div key={t.id} {...dragProps(t.id)} className={`cursor-grab rounded-xl p-2 text-xs ring-1 ${tool === `place:block:${t.id}` ? "ring-2 ring-brand-500" : "ring-slate-200"} hover:bg-slate-50`}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {t.thumbUrl ? <img src={t.thumbUrl} alt="" draggable={false} className="h-16 w-full rounded-lg object-cover" /> : <div className="h-16 rounded-lg bg-slate-100" />}
              <div className="mt-1 font-semibold leading-tight">{t.name}</div>
              <div className="text-slate-500">{t.panelCount} × {t.wp} Wp = {((t.panelCount * t.wp) / 1000).toFixed(2)} kWp</div>
            </div>
          ))}
        </div>
        {templates.length === 0 && <p className="mt-2 text-xs text-slate-500">No ready-made structures yet{isAdmin ? " — add them in the library." : "."}</p>}
      </div>

      {selBlock && (
        <div className="space-y-3 rounded-xl p-3 ring-2 ring-orange-300">
          <div className="flex items-center justify-between">
            <span className="font-semibold">{selBlock.kind === "param" ? `Structure ${selBlock.rows} × ${selBlock.cols}` : metas[selBlock.templateId]?.name ?? "Structure"}</span>
            <span className="text-xs text-slate-600">{blockStats(selBlock, metas).panels} panels · {blockStats(selBlock, metas).kwp.toFixed(2)} kWp</span>
          </div>
          {blockIssues(d, selBlock, metas).map((w) => <p key={w} className="rounded-lg bg-red-50 p-1.5 text-xs text-red-700">⚠ {w}</p>)}
          {selBlock.kind === "param" ? (
            <>
              <div className="flex gap-4">
                <Stepper label="Rows" value={selBlock.rows} min={1} max={12} onChange={(v) => setBlock(selBlock.id, { rows: v })} />
                <Stepper label="Panels per row" value={selBlock.cols} min={1} max={40} onChange={(v) => setBlock(selBlock.id, { cols: v })} />
              </div>
              <ModuleSelect modules={modules} wp={selBlock.wp} onPick={(m) => update((x) => applyPanel(x, m))} />
              <div className="grid grid-cols-3 gap-2">
                <Num label="Panel Wp" value={selBlock.wp} step={5} min={100} max={1000} onChange={(v) => setBlock(selBlock.id, { wp: v })} />
                <Num label="Tilt (°)" value={selBlock.tilt} step={1} min={0} max={45} onChange={(v) => setBlock(selBlock.id, { tilt: v })} />
                <Len label="Structure height" value={Math.max(0.01, selBlock.height)} units={u} onChange={(m) => setBlock(selBlock.id, { height: m })} />
                <Len label="Panel length" value={selBlock.panelL} units={u} onChange={(m) => setBlock(selBlock.id, { panelL: m })} />
                <Len label="Panel width" value={selBlock.panelW} units={u} onChange={(m) => setBlock(selBlock.id, { panelW: m })} />
                <Len label="Gap between rows" value={Math.max(0.01, selBlock.rowGap)} units={u} onChange={(m) => setBlock(selBlock.id, { rowGap: m })} />
              </div>
              <div>
                <span className="mb-1 block text-[11px] font-medium text-slate-600">Panels face: {bearingLong(selBlock.facing)} ({Math.round(selBlock.facing)}°){selBlock.eastWest ? ` and ${bearingLong((selBlock.facing + 180) % 360)} (alternate rows)` : ""}</span>
                <div className="flex flex-wrap gap-1">
                  {([["S", 180], ["E", 90], ["W", 270], ["N", 0]] as const).map(([n, b]) => <button key={n} className="btn-secondary h-8 px-2.5 text-xs" onClick={() => setBlock(selBlock.id, { facing: b })}>{n}</button>)}
                  <button className="btn-secondary h-8 px-2 text-xs" onClick={() => setBlock(selBlock.id, { facing: (selBlock.facing + 355) % 360 })}>⟲ 5°</button>
                  <button className="btn-secondary h-8 px-2 text-xs" onClick={() => setBlock(selBlock.id, { facing: (selBlock.facing + 5) % 360 })}>⟳ 5°</button>
                  <button className="btn-secondary h-8 px-2 text-xs" onClick={() => setBlock(selBlock.id, { orientation: selBlock.orientation === "portrait" ? "landscape" : "portrait" })}>{selBlock.orientation === "portrait" ? "Portrait" : "Landscape"} ⇄</button>
                </div>
              </div>
              <label className="flex items-start gap-2 rounded-lg bg-slate-50 p-2 text-xs">
                <input type="checkbox" className="mt-0.5" checked={!!selBlock.eastWest}
                  onChange={(e) => setBlock(selBlock.id, e.target.checked ? { eastWest: true, facing: [0, 180].includes(Math.round(selBlock.facing)) ? 90 : selBlock.facing, tilt: Math.min(selBlock.tilt, 12), rows: Math.max(2, selBlock.rows + (selBlock.rows % 2)) } : { eastWest: false })} />
                <span><b>East–West structure (tent)</b> — rows back to back, one row faces east and the next west. Low wind load, more panels on the roof; the two sides need separate MPPTs (see Electrical design).</span>
              </label>
              {d.building.roof.type === "mono" && (
                <button className="btn-secondary w-full text-xs" onClick={() => d.building.roof.type === "mono" && setBlock(selBlock.id, { tilt: d.building.roof.slopeDeg, facing: d.building.roof.downBearing, height: 0.12, rowGap: 0.02 })}>Flush on the sloped roof</button>
              )}
              <p className="text-xs text-slate-500">To take a panel out: Eraser (E) on it; do it again to put it back.</p>
              {selBlock.removed.length > 0 && <button className="text-xs font-semibold text-brand-700" onClick={() => setBlock(selBlock.id, { removed: [] })}>Restore {selBlock.removed.length} removed panel(s)</button>}
            </>
          ) : (
            <>
              <Stepper label="Copies side by side" value={selBlock.repeat} min={1} max={20} onChange={(v) => setBlock(selBlock.id, { repeat: v })} />
              <Len label="Raise the structure by" zero value={selBlock.lift ?? 0} units={u} onChange={(m) => setBlock(selBlock.id, { lift: Math.max(0, m) })} />
              {metas[selBlock.templateId] && (canRemoveModules(metas[selBlock.templateId])
                ? <p className="text-xs text-slate-500">To take a panel out: Eraser (E) on it; do it again to put it back. The panel count and kWp follow.</p>
                : <p className="text-xs text-slate-500">Single panels of this model can&apos;t be taken out: its modules aren&apos;t named in the file (name each one “Solar Panel …” in SketchUp and upload it again).</p>)}
              {(selBlock.removed?.length ?? 0) > 0 && <button className="text-xs font-semibold text-brand-700" onClick={() => setBlock(selBlock.id, { removed: [] })}>Restore {selBlock.removed!.length} removed panel(s)</button>}
              <div>
                <span className="mb-1 block text-[11px] font-medium text-slate-600">Rotate ({Math.round(selBlock.rot)}°)</span>
                <div className="flex flex-wrap gap-1">
                  {[-90, -15, -5, 5, 15, 90].map((r) => <button key={r} className="btn-secondary h-8 px-2 text-xs" onClick={() => setBlock(selBlock.id, { rot: (selBlock.rot + r + 360) % 360 })}>{r > 0 ? `⟳ ${r}°` : `⟲ ${-r}°`}</button>)}
                </div>
              </div>
            </>
          )}
          {tools}
          <p className="text-[11px] text-slate-500">Move tool (M) to move · arrows nudge (Shift = bigger) · Ctrl+C / Ctrl+V copy · R repeat · M mirror · Ctrl+Z undo · Delete removes.</p>
          <div className="flex gap-2">
            <button className="btn-secondary flex-1" onClick={() => dup(selBlock)}>⧉ Duplicate</button>
            <button className="btn-ghost flex-1 text-red-700" onClick={() => del(selBlock)}>Delete</button>
          </div>
        </div>
      )}

      <details className="rounded-xl p-3 ring-1 ring-slate-200">
        <summary className="cursor-pointer font-semibold">⚡ Fill the roof automatically</summary>
        <div className="mt-2"><ModuleSelect modules={modules} wp={a.wp} onPick={(m) => update((x) => applyPanel(x, m))} /></div>
        <p className="mt-1 text-[11px] text-slate-500">Panel {Math.round(Math.max(a.panelL, a.panelW) * 1000)} × {Math.round(Math.min(a.panelL, a.panelW) * 1000)} mm · {a.wp} Wp — the Electrical design must use a module of this size.</p>
        <div className="mt-2 grid grid-cols-3 gap-2">
          <Num label="Panel Wp" value={a.wp} step={5} min={100} max={1000} onChange={(v) => setA("wp", v)} />
          <Num label="Tilt (°)" value={a.tilt} step={1} min={0} max={45} onChange={(v) => setA("tilt", v)} />
          <Num label="Facing (°)" value={a.azimuth} step={5} min={0} max={359} onChange={(v) => setA("azimuth", v)} />
          <Len label="Structure height" value={a.structureHeight} units={u} onChange={(m) => setA("structureHeight", m)} />
          <Len label="Row gap" value={Math.max(0.01, a.rowGap)} units={u} onChange={(m) => setA("rowGap", m)} />
          <Len label="Edge setback" value={Math.max(0.01, a.setback)} units={u} onChange={(m) => setA("setback", m)} />
        </div>
        <FillCompare d={d} onFill={(o) => { update((x) => { x.array.orientation = o; x.blocks = autoFillBlocks(x); return x; }); setSel(null); }} />
      </details>

      {d.blocks.length > 0 && (
        <div>
          <div className="mb-1 font-semibold">Structures on this roof</div>
          <ul className="space-y-1">
            {d.blocks.map((b, i) => {
              const s = blockStats(b, metas);
              const bad = blockIssues(d, b, metas).length > 0;
              return (
                <li key={b.id}>
                  <button className={`flex w-full justify-between rounded-lg px-2 py-1.5 text-left text-xs ${selBlock?.id === b.id ? "bg-orange-50" : "hover:bg-slate-50"}`} onClick={() => setSel({ kind: "block", id: b.id })}>
                    <span>{i + 1}. {b.kind === "param" ? `Structure ${b.rows}×${b.cols}` : metas[b.templateId]?.name ?? "Missing template"}{b.kind === "library" && b.repeat > 1 ? ` ×${b.repeat}` : ""}{bad ? " ⚠" : ""}</span>
                    <span className="tabular-nums text-slate-600">{s.panels} × {s.wp} Wp</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------- Obstructions & inverter

/** Blocks drawn SketchUp-style (lines → face → push/pull): name, height, on the roof or on the ground. */
function SketchBlocks({ d, update, setTool }: { d: Design; update: (fn: (x: Design) => Design) => void; setTool: (t: Tool) => void }) {
  const solids = d.sketch?.solids ?? [];
  const lines = d.sketch?.lines.length ?? 0;
  const set = (id: string, patch: Partial<import("@/lib/design/sketch").Solid>) => update((x) => { x.sketch!.solids = x.sketch!.solids.map((s) => (s.id === id ? { ...s, ...patch } : s)); return x; });
  return (
    <div className="space-y-2 rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200">
      <div className="flex items-center justify-between">
        <span className="text-xs font-bold text-slate-700">Draw like SketchUp</span>
        <span className="text-[11px] text-slate-500">{lines} line{lines === 1 ? "" : "s"} · {solids.length} block{solids.length === 1 ? "" : "s"}</span>
      </div>
      <div className="flex flex-wrap gap-1">
        {([["line", "✎ Line"], ["rect", "▭ Rectangle"], ["circle", "◯ Circle"], ["move", "✥ Move"], ["rotate", "⟳ Rotate"], ["offset", "⧈ Offset"], ["pushpull", "⇕ Push/Pull"], ["erase", "⌫ Eraser"]] as const).map(([t, l]) => (
          <button key={t} className="btn-secondary px-2 py-1 text-xs" onClick={() => setTool(t)}>{l}</button>
        ))}
      </div>
      <p className="text-[11px] leading-snug text-slate-500">Parapet: Offset (F) the roof by the wall thickness (e.g. 230mm), then Push/Pull (P) the ring up (e.g. 1m). Mumty or any block: draw a Rectangle (R) and Push/Pull it. Draw on top of a block to build on it (floor by floor). Drawn from the ground with no roof yet? Pull it to the building height and press “Make this the building”.</p>
      {solids.map((s) => (
        <div key={s.id} className="grid grid-cols-[1fr_110px_auto] items-end gap-2 rounded-lg bg-white p-2 ring-1 ring-slate-200">
          <input className="input px-2 py-1.5 text-xs" value={s.name} onChange={(e) => set(s.id, { name: e.target.value.slice(0, 60) })} aria-label="Block name" />
          <Len label="Height" value={Math.max(0.001, s.h)} units={d.units} onChange={(m) => set(s.id, { h: m })} />
          <button className="pb-2 text-xs font-semibold text-red-600" onClick={() => update((x) => { x.sketch!.solids = x.sketch!.solids.filter((q) => q.id !== s.id); return x; })}>Delete</button>
          <div className="col-span-3 flex flex-wrap items-center gap-1 text-[11px] text-slate-500">
            Colour:
            {BLOCK_COLORS.map((c) => (
              <button key={c.hex} title={c.name} aria-label={c.name} onClick={() => set(s.id, { color: c.hex })}
                className={`h-5 w-5 rounded-full ring-1 ring-black/15 ${(s.color ?? "#e9e4d8") === c.hex ? "outline outline-2 outline-offset-1 outline-brand-600" : ""}`} style={{ background: c.hex }} />
            ))}
          </div>
          {s.base != null ? (
            <div className="col-span-3 flex items-center gap-2 text-[11px] text-slate-600">
              Stands on another block, {fmtLen(s.base, d.units)} above the ground ·
              <button className="font-semibold text-brand-700 underline" onClick={() => update((x) => { x.sketch!.solids = x.sketch!.solids.map((q) => { if (q.id !== s.id) return q; const { base: _b, ...rest } = q; void _b; return rest; }); return x; })}>Put it down</button>
            </div>
          ) : (
            <label className="col-span-3 flex items-center gap-2 text-[11px] text-slate-600"><input type="checkbox" checked={s.onRoof} onChange={(e) => set(s.id, { onRoof: e.target.checked })} /> Stands on the roof (untick: on the ground)</label>
          )}
          {d.building.outline.length < 3 && !s.onRoof && s.base == null && s.h > 0 && !s.holes.length && (
            <button className="col-span-3 rounded-lg bg-brand-50 px-2 py-1.5 text-left text-[11px] font-semibold text-brand-700 ring-1 ring-brand-200"
              onClick={() => update((x) => {
                // the block drawn from the ground becomes the building: its top is the roof for the panels
                const floors = Math.max(1, Math.round(s.h / 3));
                x.building.outline = s.outline.map((q) => [q[0], q[1]] as Pt);
                x.building.floors = floors;
                x.building.floorHeight = Math.round((s.h / floors) * 1000) / 1000;
                x.sketch!.solids = x.sketch!.solids.filter((q) => q.id !== s.id);
                return x;
              })}>🏠 Make this the building (its top becomes the roof for panels)</button>
          )}
        </div>
      ))}
      {lines > 0 && <button className="text-[11px] font-semibold text-slate-500 underline" onClick={() => { if (confirm("Remove all drawn lines? Pulled blocks stay.")) update((x) => { x.sketch!.lines = []; return x; }); }}>Clear all lines</button>}
    </div>
  );
}

function ObstaclesTab({ d, update, sel, setSel, setObstacle, tool, setTool, tools, selObject, objLib, reloadObjLib }: {
  d: Design; update: (fn: (x: Design) => Design) => void; sel: Obstacle | null; setSel: (s: Selection) => void;
  setObstacle: (id: string, patch: Partial<Obstacle>) => void; tool: Tool; setTool: (t: Tool) => void; tools: React.ReactNode;
  selObject: PlacedObject | null; objLib: { objects: LibraryObject[]; canUpload: boolean } | null; reloadObjLib: () => void;
}) {
  const u = d.units;
  return (
    <>
      <ObjectLibrary d={d} update={update} tool={tool} setTool={setTool} lib={objLib} reload={reloadObjLib} sel={selObject} setSel={setSel} />
      <p className="text-xs text-slate-500">Add everything that can cast shade. Click a button, then click the plan or the 3D view where it goes — or drag the button onto either. To move one, choose the Move tool (M) and drag it in the 3D, or click it, move and click again in the plan (it stands on whatever roof it is on).</p>
      <div className="grid grid-cols-2 gap-2">
        {(Object.keys(OBSTACLE_PRESETS) as ObstacleKind[]).filter((k) => k !== "tree").map((k) => (
          <button key={k} className={`btn-secondary px-2 py-2 text-xs ${tool === `place:obstacle:${k}` ? "ring-2 ring-brand-500" : ""}`} onClick={() => setTool(`place:obstacle:${k}`)} {...dragPlace(`place:obstacle:${k}`)}>+ {OBSTACLE_PRESETS[k].name}</button>
        ))}
      </div>
      <details className="rounded-xl p-3 ring-1 ring-slate-200" open>
        <summary className="cursor-pointer font-semibold">🌳 Trees and plants (গাছ)</summary>
        <p className="mt-1 text-[11px] text-slate-500">Pick the kind, then click the map. It comes with its usual height and spread (change them after if the real one differs). Pots stand on the roof.</p>
        <div className="mt-2 grid grid-cols-2 gap-1.5">
          {TREE_SPECIES.map((s) => (
            <button key={s.key} onClick={() => setTool(`place:obstacle:tree:${s.key}`)} {...dragPlace(`place:obstacle:tree:${s.key}`)}
              className={`rounded-lg px-2 py-1.5 text-left text-xs ring-1 ${tool === `place:obstacle:tree:${s.key}` ? "bg-green-50 ring-2 ring-green-600" : "ring-slate-200 hover:bg-slate-50"}`}>
              <span className="font-semibold text-slate-800">{s.bn}</span> <span className="text-slate-600">{s.name}</span>
              <span className="block text-[10px] text-slate-500">{fmtLen(s.h, u)} high · {fmtLen(s.w, u)} wide</span>
            </button>
          ))}
          <button onClick={() => setTool("place:obstacle:tree")} {...dragPlace("place:obstacle:tree")} className={`rounded-lg px-2 py-1.5 text-left text-xs ring-1 ${tool === "place:obstacle:tree" ? "ring-2 ring-green-600" : "ring-slate-200 hover:bg-slate-50"}`}>
            <span className="font-semibold text-slate-800">Other tree</span><span className="block text-[10px] text-slate-500">set the size yourself</span>
          </button>
        </div>
      </details>
      <SketchBlocks d={d} update={update} setTool={setTool} />
      {sel ? (
        <div className="space-y-3 rounded-xl p-3 ring-2 ring-orange-300">
          <input className="input" value={sel.name} onChange={(e) => setObstacle(sel.id, { name: e.target.value })} />
          {sel.kind === "tree" && (
            <select className="input" value={sel.species ?? ""} aria-label="Kind of tree" onChange={(e) => {
              const sp = speciesOf(e.target.value);
              setObstacle(sel.id, sp ? { species: sp.key, name: `${sp.name} (${sp.bn})`, h: sp.h, w: sp.w, d: sp.w, onRoof: !!sp.onRoof } : { species: undefined });
            }}>
              <option value="">Other tree</option>
              {TREE_SPECIES.map((s) => <option key={s.key} value={s.key}>{s.bn} · {s.name} ({fmtLen(s.h, u)})</option>)}
            </select>
          )}
          <div className="grid grid-cols-2 gap-2">
            <Len label={ROUND_KINDS.includes(sel.kind) ? "Diameter" : sel.kind === "walkway" ? "Width" : "East–west size"} value={sel.w} units={u} onChange={(m) => setObstacle(sel.id, ROUND_KINDS.includes(sel.kind) ? { w: m, d: m } : { w: m })} />
            {!ROUND_KINDS.includes(sel.kind) && <Len label={sel.kind === "walkway" ? "Length" : "North–south size"} value={sel.d} units={u} onChange={(m) => setObstacle(sel.id, { d: m })} />}
            {sel.kind !== "walkway" && <Len label="Height" value={sel.h} units={u} onChange={(m) => setObstacle(sel.id, { h: m })} />}
            <Num label="Rotate (°)" value={sel.rot} step={5} min={-180} max={180} onChange={(v) => setObstacle(sel.id, { rot: v })} />
            {!sel.ignore && <Len label="Keep panels away by" value={Math.max(0.001, sel.clearance ?? 0.3)} units={u} onChange={(m) => setObstacle(sel.id, { clearance: m })} />}
          </div>
          <label className="flex items-start gap-2 text-xs text-slate-700">
            <input type="checkbox" className="mt-0.5 h-4 w-4 accent-brand-600" checked={!!sel.ignore} onChange={(e) => setObstacle(sel.id, { ignore: e.target.checked })} />
            <span><b>Panels can go over it</b> (pillar, tank or skylight under a raised structure). It still casts shade.</span>
          </label>
          {sel.kind === "skylight" && <button className="btn-secondary w-full text-xs" onClick={() => setObstacle(sel.id, { h: 0.1, clearance: 0.05 })}>Flush skylight ({fmtLen(0.1, u)} high, {fmtLen(0.05, u)} clearance)</button>}
          {tools}
          <label className="flex items-center gap-2 text-xs text-slate-700">
            <input type="checkbox" className="h-4 w-4 accent-brand-600" checked={sel.onRoof} onChange={(e) => setObstacle(sel.id, { onRoof: e.target.checked })} />
            Stands on the roof (untick if it stands on the ground)
          </label>
          <button className="btn-ghost w-full text-red-700" onClick={() => { update((x) => { x.obstacles = x.obstacles.filter((o) => o.id !== sel.id); return x; }); setSel(null); }}>Delete</button>
        </div>
      ) : (
        <ul className="space-y-1 text-xs text-slate-600">
          {d.obstacles.length === 0 && <li>No obstructions yet.</li>}
          {d.obstacles.map((o) => <li key={o.id}><button className="hover:underline" onClick={() => setSel({ kind: "obstacle", id: o.id })}>{o.name}</button> · {fmtLen(o.h, u)} {o.onRoof ? "on roof" : "from ground"}</li>)}
        </ul>
      )}
    </>
  );
}

function InverterTab({ d, update, kwp, inverters }: { d: Design; update: (fn: (x: Design) => Design) => void; kwp: number; inverters: StudioInverter[] }) {
  const ratio = d.inverter?.kw ? kwp / d.inverter.kw : null;
  const makes = [...new Set(inverters.map((m) => m.make))];
  return (
    <>
      {inverters.length > 0 && (
        <div>
          <label className="label" htmlFor="invpick">Choose from the equipment list</label>
          <select id="invpick" className="input" value="" onChange={(e) => { const i = inverters.find((x) => x.id === e.target.value); if (i) update((x) => { x.inverter = { name: `${i.make} ${i.model}`, kw: i.acKw }; return x; }); }}>
            <option value="">Select make &amp; model…</option>
            {makes.map((mk) => (
              <optgroup key={mk} label={mk}>
                {inverters.filter((m) => m.make === mk).map((m) => <option key={m.id} value={m.id}>{m.acKw} kW · {m.model} · {m.phase === 1 ? "1-ph" : "3-ph"} · {m.mpptCount === 1 ? "single MPPT" : `${m.mpptCount} MPPT`}</option>)}
              </optgroup>
            ))}
          </select>
          <p className="mt-1 text-[11px] text-slate-500">After saving, open <b>Electrical design</b> on the project page for strings per MPPT, SLD, earthing and BOM.</p>
        </div>
      )}
      <div>
        <label className="label" htmlFor="inv">Inverter make & model</label>
        <input id="inv" className="input" placeholder="e.g. Growatt MIN 6000TL-X" value={d.inverter?.name ?? ""}
          onChange={(e) => update((x) => { x.inverter = { name: e.target.value, kw: x.inverter?.kw ?? Math.max(1, Math.round(kwp)) }; return x; })} />
      </div>
      <Num label="Inverter rating (kW AC)" value={d.inverter?.kw ?? 0} step={0.5} min={0} max={500} onChange={(v) => update((x) => { x.inverter = { name: x.inverter?.name ?? "", kw: v }; return x; })} />
      {ratio !== null && (
        <p className={`rounded-lg p-2 text-xs ${ratio < 0.9 || ratio > 1.35 ? "bg-amber-50 text-amber-900" : "bg-green-50 text-green-800"}`}>
          DC/AC ratio {ratio.toFixed(2)} — {ratio < 0.9 ? "inverter is larger than needed" : ratio > 1.35 ? "inverter may be too small (clipping)" : "good match"} (usual range 0.9–1.35).
        </p>
      )}
    </>
  );
}

// ---------------------------------------------------------------- speed tools (Arka-style)

function ItemTools({ it, units, metas, add, open, setOpen }: { it: Item; units: Units; metas: Record<string, TemplateMeta>; add: (items: Item[]) => void; open: boolean; setOpen: (v: boolean) => void }) {
  const [dir, setDir] = useState<Dir>("E");
  const [n, setN] = useState(3);
  const [spacing, setSpacing] = useState<number | null>(null);
  const id = it.kind === "block" ? it.b.id : it.o.id;
  useEffect(() => setSpacing(null), [id, dir]);
  const sp = spacing ?? defaultSpacing(it, dir, metas);
  return (
    <div className="rounded-lg bg-slate-50 p-2">
      <div className="flex flex-wrap gap-1">
        <button className={`btn-secondary h-8 px-2 text-xs ${open ? "ring-2 ring-brand-500" : ""}`} onClick={() => setOpen(!open)} title="R">⟹ Repeat…</button>
        {(["W", "E", "N", "S"] as Dir[]).map((x) => (
          <button key={x} className="btn-secondary h-8 px-2 text-xs" title={x === "E" ? "M" : x === "W" ? "Shift+M" : undefined} onClick={() => add([mirrored(it, x, metas)])}>
            ⇋ Mirror {x === "E" ? "→ east" : x === "W" ? "← west" : x === "N" ? "↑ north" : "↓ south"}
          </button>
        ))}
      </div>
      {open && (
        <div className="mt-2 grid grid-cols-[1fr_1fr_1fr_auto] items-end gap-1.5">
          <label className="block"><span className="mb-1 block text-[11px] text-slate-600">Copies</span>
            <input autoFocus className="input px-2 py-1.5 text-sm" type="number" min={1} max={50} value={n} onChange={(e) => setN(Math.max(1, Math.min(50, Number(e.target.value) || 1)))}
              onKeyDown={(e) => { if (e.key === "Enter") { add(repeated(it, n, dir, sp)); setOpen(false); } }} />
          </label>
          <label className="block"><span className="mb-1 block text-[11px] text-slate-600">Towards</span>
            <select className="input px-1.5 py-1.5 text-sm" value={dir} onChange={(e) => setDir(e.target.value as Dir)}>
              <option value="E">East →</option><option value="W">← West</option><option value="S">South ↓</option><option value="N">North ↑</option>
            </select>
          </label>
          <Len label="Every" value={sp} units={units} onChange={(m) => setSpacing(Math.max(0.1, m))} />
          <button className="btn-primary h-9 px-3 text-xs" onClick={() => { add(repeated(it, n, dir, sp)); setOpen(false); }}>Add</button>
          <p className="col-span-4 text-[11px] text-slate-500">Centre to centre. Default = its own size plus a gap, so copies sit side by side.</p>
        </div>
      )}
    </div>
  );
}

function FillCompare({ d, onFill }: { d: Design; onFill: (o: "portrait" | "landscape") => void }) {
  const counts = useMemo(() => {
    if (d.building.outline.length < 3) return null;
    const c = (o: "portrait" | "landscape") => layoutPanels({ building: d.building, obstacles: d.obstacles, array: { ...d.array, orientation: o, removed: [] } }).length;
    return { portrait: c("portrait"), landscape: c("landscape") };
  }, [d.building, d.obstacles, d.array]);
  if (!counts) return <p className="mt-2 text-xs text-slate-500">Draw the roof first.</p>;
  const best = counts.portrait >= counts.landscape ? "portrait" : "landscape";
  const kw = (n: number) => ((n * d.array.wp) / 1000).toFixed(2);
  return (
    <div className="mt-2 grid grid-cols-2 gap-2">
      {(["portrait", "landscape"] as const).map((o) => (
        <button key={o} className={`rounded-xl p-2 text-left text-xs ring-1 ${o === best ? "bg-green-50 ring-green-400" : "bg-white ring-slate-200"} hover:ring-brand-400`} onClick={() => onFill(o)}>
          <div className="font-semibold capitalize">{o}{o === best ? " · most panels" : ""}</div>
          <div className="mt-0.5 tabular-nums text-slate-700">{counts[o]} panels · {kw(counts[o])} kWp</div>
          <div className="mt-1 font-semibold text-brand-700">Fill roof →</div>
        </button>
      ))}
      <p className="col-span-2 text-[11px] text-slate-500">Replaces the current structures. Ctrl+Z brings them back.</p>
    </div>
  );
}

function ShortcutHelp({ onClose }: { onClose: () => void }) {
  // every tool on the toolbar with its key, then the keys that work on what is picked
  const tools = SKETCH_TOOLBAR.map((t) => [t.key, t.name] as [string, string]);
  const groups: [string, [string, string][]][] = [
    ["Tools", tools],
    ["Picking", [
      ["Click", "Pick a thing with the pointer (it turns orange)"], ["Ctrl / ⌘ + click", "Pick more (click again to drop one)"],
      ["Esc", "Let everything go / stop the tool"], ["Delete", "Remove what is picked"],
      ["B, S, J, E", "With things picked: Paint, Scale, Follow Me and the Eraser work on those only"],
      ["Space", "Back to the pointer"],
    ]],
    ["While drawing", [
      ["Type + Enter", "Exact length, distance, height, angle or factor (5, 2.5m, 230mm, 12', 45, 1.5)"],
      ["→ / ←", "Lock to an axis (Line, Move)"], ["Ctrl (tap)", "Copy (Move / Rotate) · from the centre (Rectangle)"],
      ["8s + Enter", "Polygon with 8 sides"], ["Middle mouse drag", "Turn the 3D view (also while pulling)"], ["Right mouse drag", "Pan the 3D view"],
    ]],
    ["Edit", [
      ["Ctrl + Z / Ctrl + Shift + Z", "Undo / redo"], ["Ctrl + S", "Save design"], ["Ctrl + C, Ctrl + V", "Copy and paste the selected item"], ["Ctrl + D", "Duplicate"],
      ["R", "Repeat: several copies at equal spacing"], ["M / Shift + M", "Mirror copy to the east / west (other slope of a shed)"],
      ["Arrows (Shift = bigger)", "Nudge the selected item"],
    ]],
    ["View", [["2 / 3", "Plan / 3D view (again = both)"], ["?", "Show / hide this list"]]],
  ];
  return (
    <div className="absolute right-3 top-3 z-50 max-h-[calc(100%-24px)] w-96 overflow-y-auto rounded-2xl bg-white/97 p-4 text-xs shadow-lg ring-1 ring-black/10">
      <div className="mb-2 flex items-center justify-between"><b className="text-sm">Keyboard shortcuts</b><button onClick={onClose} aria-label="Close" className="text-slate-500">✕</button></div>
      {groups.map(([g, rows]) => (
        <section key={g} className="mb-2.5">
          <h4 className="mb-1 text-[10px] font-bold uppercase tracking-wide text-slate-400">{g}</h4>
          <dl className={g === "Tools" ? "grid grid-cols-2 gap-x-3 gap-y-1" : "space-y-1"}>
            {rows.map(([k, v]) => (
              <div key={k + v} className={g === "Tools" ? "flex items-center gap-2" : "grid grid-cols-[130px_1fr] gap-2"}>
                <dt><kbd className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-800">{k}</kbd></dt><dd className="text-slate-600">{v}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}

/** The site survey (design request from the ERP) inside the studio, over one of the views. */
function SurveyPane({ survey, onClose, side, under, onSwap, onLocation }: { survey: { id: string; code: string }; onClose: () => void; side: "2d" | "3d"; under: boolean; onSwap?: () => void; onLocation?: () => void }) {
  return (
    <div className="absolute inset-0 z-30 flex flex-col bg-white">
      <div className={`flex flex-wrap items-center gap-1.5 border-b border-slate-200 bg-energy-50 px-3 py-2 text-xs ${under ? "lg:pt-14" : ""}`}>
        <b className="text-ink">📋 Site survey {survey.code}</b>
        <span className="ml-auto" />
        {onSwap && <button className="rounded-md bg-white px-2 py-0.5 font-semibold text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50" onClick={onSwap} title="Show the survey on the other side; the design moves here">⇄ Show on the {side === "2d" ? "3D" : "plan"} side</button>}
        {onLocation && <button className="rounded-md bg-white px-2 py-0.5 font-semibold text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50" onClick={onLocation} title="The survey's latitude / longitude is wrong? Correct it: the design follows the corrected point">📍 Correct location</button>}
        <a className="font-semibold text-brand-700" href={`/team/surveys/${survey.id}`} target="_blank" rel="noreferrer" title="The full request page, in a new tab">Full page ↗</a>
        <button className="rounded-md px-2 py-0.5 font-semibold text-slate-600 hover:bg-white" onClick={onClose} aria-label="Close the site survey">✕</button>
      </div>
      <iframe src={`/team/surveys/${survey.id}?embed=1`} title={`Site survey ${survey.code}`} className="min-h-0 w-full flex-1 border-0" />
    </div>
  );
}

/** Over a locked view: takes every click, drag, scroll and touch, so nothing there changes. */
/** A locked view is view-only: it can still be turned, zoomed and panned, but no tool works and nothing can be picked. */
function LockBadge({ what, onUnlock }: { what: string; onUnlock: () => void }) {
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-16 z-[35] flex justify-center max-lg:bottom-24 max-lg:pr-16 max-lg:pl-3">
      <div className="pointer-events-auto flex items-center gap-2 rounded-full max-lg:rounded-2xl bg-amber-500/95 px-3 py-1.5 text-xs font-semibold text-white shadow" role="status">
        🔒 {what} locked — view only ({what === "3D" ? "turn, zoom and pan still work" : "pan and zoom still work"}); no tool works
        <button className="cursor-pointer rounded-full bg-white/25 px-2 py-0.5 hover:bg-white/40" onClick={onUnlock}>Unlock</button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- pre-sale auto layout

/**
 * Pre-sale auto layout, opened by clicking a roof (or the block that is the building) with the Auto layout tool:
 * the module, how it is mounted (flush on a tin shed, or a raised structure at a tilt), the edge setback and how much
 * shade is acceptable. It works out the shade map, spaces the rows and fills the shade-free part of the roof.
 */
function AutoDialog({ d, at, modules, onClose, onPlace, heatFor }: {
  d: Design; at: Pt; modules: StudioModule[]; onClose: () => void;
  onPlace: (blocks: Block[], replace: string[], m: { wp: number; panelL: number; panelW: number }) => void;
  heatFor: (d: Design, at: number) => Promise<HeatMap | null>;
}) {
  const u = d.units;
  const a = d.array;
  const slope = slopeAt(d, at);
  const [o, setO] = useState<AutoOptions>(() => ({
    wp: a.wp, panelL: Math.max(a.panelL, a.panelW), panelW: Math.min(a.panelL, a.panelW), orientation: "best", flush: !!slope,
    tilt: a.tilt, facing: a.azimuth, height: a.structureHeight, setback: a.setback, colGap: a.colGap, shadeLimit: 0.1, targetKw: 0,
  }));
  const [replace, setReplace] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const set = <K extends keyof AutoOptions>(k: K, v: AutoOptions[K]) => { setO((x) => ({ ...x, [k]: v })); setMsg(null); };
  const where = (() => { try { const lv = levelKey(d, at); return lv === "roof" ? "the roof" : lv === "ground" ? null : "the top of the building block"; } catch { return null; } })();

  const run = async () => {
    setBusy(true); setMsg(null);
    try {
      // the shade map at the height the panels will be (flush: just above the sheet)
      const h = await heatFor(d, o.flush && slope ? 0.15 : Math.max(0.3, o.height));
      const lossAt = h ? (p: Pt) => heatAt(h, p).loss : undefined;
      const r = autoLayout(d, at, o, lossAt);
      if ("error" in r) { setMsg({ ok: false, text: r.error }); return; }
      onPlace(r.blocks, replace ? blocksOnLevel(d, r.level) : [], o);
      setMsg({
        ok: true,
        text: `Placed ${r.panels} panels = ${r.kw.toFixed(2)} kWp (${r.orientation}, ${r.tilt}° facing ${bearingLong(r.facing)}).`
          + (r.shaded ? ` ${r.shaded} spot${r.shaded === 1 ? "" : "s"} left out for shade.` : " No spot left out for shade.")
          + (o.flush && slope ? " Flush on the sheet." : ` Rows ${fmtLen(r.rowGap, u)} apart, so no row shades the next from 9 am to 3 pm in December.`)
          + (h ? "" : " (No shade map: nothing was left out for shade.)"),
      });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally { setBusy(false); }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-black/30 p-3 pt-20" role="dialog" aria-modal="true" aria-label="Auto layout" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="w-full max-w-md rounded-2xl bg-white p-4 text-sm shadow-xl ring-1 ring-black/10">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-slate-900">⚡ Auto layout (pre-sale)</h2>
          <button className="btn-ghost px-2 py-1 text-xs" onClick={onClose} disabled={busy} aria-label="Close">✕</button>
        </div>
        <p className="mt-1 text-xs text-slate-600">{where ? `Fills ${where} with panels: off obstructions and the edge setback, and off the spots in shade.` : "That point is not on a roof. Close this and click on the roof."}</p>

        <div className="mt-3 space-y-3">
          <div>
            <span className="mb-1 block text-[11px] font-medium text-slate-600">Module</span>
            {modules.length > 0 && <ModuleSelect modules={modules} wp={o.wp} onPick={(m) => setO((x) => ({ ...x, wp: m.wp, panelL: Math.max(m.lengthMm, m.widthMm) / 1000, panelW: Math.min(m.lengthMm, m.widthMm) / 1000 }))} />}
            <div className="mt-1 grid grid-cols-3 gap-2">
              <Num label="Wp" value={o.wp} step={5} min={100} max={1000} onChange={(v) => set("wp", v)} />
              <Len label="Length" value={o.panelL} units={u} onChange={(m) => set("panelL", m)} />
              <Len label="Width" value={o.panelW} units={u} onChange={(m) => set("panelW", m)} />
            </div>
          </div>

          {slope && (
            <div className="rounded-xl bg-amber-50 p-2 ring-1 ring-amber-200">
              <div className="text-xs font-semibold text-slate-800">Tin shed roof ({slope.slopeDeg}°, slopes down to the {bearingLong(slope.downBearing).toLowerCase()})</div>
              <div className="mt-1 flex flex-wrap gap-1">
                <button className={`chip ${o.flush ? "bg-brand-600 text-white ring-brand-600" : "bg-white text-slate-700 ring-slate-300"}`} onClick={() => set("flush", true)}>Flush on the sloped sheet</button>
                <button className={`chip ${!o.flush ? "bg-brand-600 text-white ring-brand-600" : "bg-white text-slate-700 ring-slate-300"}`} onClick={() => set("flush", false)}>Raised structure at a tilt</button>
              </div>
              {o.flush && <p className="mt-1 text-[11px] text-slate-600">The panels lie on the sheet: {slope.slopeDeg}° facing {bearingLong(slope.downBearing).toLowerCase()}, rows close together (they can't shade each other).</p>}
            </div>
          )}

          {!(o.flush && slope) && (
            <div className="grid grid-cols-3 gap-2">
              <Num label="Tilt (°)" value={o.tilt} step={1} min={0} max={45} onChange={(v) => set("tilt", v)} />
              <Num label="Facing (°)" value={o.facing} step={5} min={0} max={359} onChange={(v) => set("facing", v)} />
              <Len label="Height" value={o.height} units={u} onChange={(m) => set("height", m)} />
            </div>
          )}
          <div className="grid grid-cols-3 gap-2">
            <label className="block"><span className="mb-1 block text-[11px] font-medium text-slate-600">Panels</span>
              <select className="input px-2 py-1.5 text-sm" value={o.orientation} onChange={(e) => set("orientation", e.target.value as AutoOptions["orientation"])}>
                <option value="best">Whichever fits more</option><option value="portrait">Portrait</option><option value="landscape">Landscape</option>
              </select>
            </label>
            <Len label="Edge setback" value={Math.max(0.01, o.setback)} units={u} onChange={(m) => set("setback", m)} />
            <Num label="Shade limit (%)" value={Math.round(o.shadeLimit * 100)} step={1} min={1} max={60} onChange={(v) => set("shadeLimit", v / 100)} />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Num label="Capacity wanted, kW (0 = all that fits)" value={o.targetKw} step={0.5} min={0} max={500} onChange={(v) => set("targetKw", v)} />
            <label className="flex items-end gap-2 pb-2 text-xs"><input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} /> Replace the structures already on this roof</label>
          </div>
        </div>

        {msg && <p className={`mt-3 rounded-lg p-2 text-xs ${msg.ok ? "bg-green-50 text-green-800" : "bg-red-50 text-red-700"}`} role="status">{msg.text}</p>}
        <div className="mt-3 flex gap-2">
          <button className="btn-primary flex-1" onClick={run} disabled={busy || !where}>{busy ? "Working out the shade…" : msg?.ok ? "Place again" : "Place panels"}</button>
          <button className="btn-secondary" onClick={onClose} disabled={busy}>{msg?.ok ? "Done" : "Cancel"}</button>
        </div>
        <p className="mt-2 text-[11px] text-slate-500">Ctrl+Z undoes it. Spots losing more than the shade limit of the year&apos;s sun (to the parapet, tanks, trees, nearby buildings…) are left empty.</p>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- a roof in parts, each with its own slope

/**
 * The parts of the roof: the blocks that make the building (no roof outline drawn), parts given their own slope,
 * and — when lines drawn across the roof outline cut it into parts — those parts. Each can slope its own way:
 * one side down to the east and the other to the west (a gable), or north and west …
 */
function RoofParts({ d, update }: { d: Design; update: (fn: (x: Design) => Design) => void }) {
  const solids = d.sketch?.solids ?? [];
  const ol = d.building.outline;
  const blocks = solids.filter((x) => x.roof || (!x.onRoof && x.base == null && x.h > 0.5 && !x.holes.length));
  // the roof outline cut into parts by lines drawn across it (parts not given a slope yet)
  const cut = ol.length >= 3 && (d.sketch?.lines.length ?? 0) > 0
    ? sketchFacesOf(addLoop(d.sketch!.lines, ol)).filter((f) => !f.holes.length && f.area > 0.5 && pointInPolygon(interiorPoint(f), ol) && !solidOf(solids, f))
    : [];
  const roofParts = cut.length >= 2 || (cut.length === 1 && solids.some((x) => x.roof && x.onRoof)) ? cut : [];
  if (blocks.length + roofParts.length < 2 && !blocks.some((x) => x.roof)) {
    return ol.length >= 3 ? <p className="mt-2 text-[11px] text-slate-500">To slope parts of the roof different ways (a gable: one side east, the other west), draw a line across the roof with the Line tool (L): each part then gets its own slope here.</p> : null;
  }
  const setRoof = (id: string, roof: Solid["roof"]) => update((x) => { x.sketch!.solids = x.sketch!.solids.map((q) => (q.id === id ? { ...q, roof } : q)); return x; });
  const sloped = d.building.roof.type === "mono";
  // (called as a function, not a component, so its inputs keep focus while typing)
  const row = (key: string, { name, value, deg, onDir, onDeg }: { name: string; value: string; deg: number | null; onDir: (v: string) => void; onDeg: (v: number) => void }) => (
    <div key={key} className="grid grid-cols-[1fr_auto_64px] items-end gap-2">
      <span className="truncate pb-2 text-xs font-medium text-slate-700" title={name}>{name}</span>
      <select className="input px-2 py-1.5 text-xs" value={value} onChange={(e) => onDir(e.target.value)} aria-label={`${name}: roof`}>
        <option value="same">{sloped ? "Same as above" : "Flat"}</option>
        <option value="flat">Flat</option>
        {DIRS.map(([n, b]) => <option key={n} value={b}>Slopes down to {bearingLong(b).toLowerCase()}</option>)}
      </select>
      {deg != null ? <Num label="Slope °" value={deg} step={1} min={1} max={45} onChange={onDeg} /> : <span />}
    </div>
  );
  return (
    <div className="mt-3 space-y-2 border-t border-slate-100 pt-2">
      <div className="text-xs font-semibold text-slate-800">Each part of the roof</div>
      <p className="text-[11px] text-slate-500">Give a part its own slope, e.g. one side down to the east and the other to the west.</p>
      {blocks.map((b, i) => (
        row(b.id, { name: b.name && b.name !== "Wall / block" ? `${i + 1}. ${b.name}` : `${i + 1}. ${b.onRoof ? "Roof part" : "Block"}`,
          value: b.roof ? (b.roof.slopeDeg > 0 ? String(b.roof.downBearing) : "flat") : "same", deg: b.roof && b.roof.slopeDeg > 0 ? b.roof.slopeDeg : null,
          onDir: (v) => {
            if (v === "same") {
              // a part of the roof outline made only to carry a slope goes back to being plain roof
              if (b.onRoof && b.h <= 0.06) update((x) => { x.sketch!.solids = x.sketch!.solids.filter((q) => q.id !== b.id); return x; });
              else setRoof(b.id, null);
            } else setRoof(b.id, v === "flat" ? { slopeDeg: 0, downBearing: 0 } : { slopeDeg: b.roof?.slopeDeg || (sloped && d.building.roof.type === "mono" ? d.building.roof.slopeDeg : 10), downBearing: Number(v) });
          },
          onDeg: (v) => { if (b.roof) setRoof(b.id, { ...b.roof, slopeDeg: v }); } })
      ))}
      {roofParts.map((f, i) => (
        row(f.key, { name: `Roof part ${blocks.length + i + 1} (${fmtArea(polygonArea(f.outline), d.units)})`, value: "same", deg: null,
          onDir: (v) => {
            if (v === "same") return;
            // the part becomes a thin sheet on the roof that carries its own slope
            update((x) => {
              x.sketch = x.sketch ?? { lines: [], solids: [] };
              const sol = pushPull(x.sketch.solids, f, 0.05, true, "Roof part");
              const made = solidOf(sol, f);
              x.sketch.solids = sol.map((q) => (q === made ? { ...q, roof: v === "flat" ? { slopeDeg: 0, downBearing: 0 } : { slopeDeg: 10, downBearing: Number(v) } } : q));
              return x;
            });
          },
          onDeg: () => {} })
      ))}
    </div>
  );
}
