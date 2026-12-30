"use client";
import dynamic from "next/dynamic";
import type { ElectricalView } from "@/lib/engineering/store";
import { ElectricalPanel } from "@/components/engineering/ElectricalPanel";
import { SavingsPanel } from "@/components/finance/SavingsPanel";
import type { FinanceInputs, FinanceResult } from "@/lib/finance/model";
import { Component, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { fetchFile, fileOf, mbText, type FetchProgress } from "@/lib/net/fetchFile";
import { browserLabel, gpuInfo, type GpuInfo } from "@/lib/scene/gpu";
import type { SunResult } from "@/lib/scene/stage";
import type { ShadingEngine, ShadingSummary } from "@/lib/scene/shading";
import { heatHeightText, HEAT_LEGEND } from "@/lib/scene/heatmap";
import { DATE_PRESETS, MONTH_DAY, SIM_YEAR, compassPoint, dayLight } from "@/lib/scene/sun";
import { MONTHS, formatHour, istDate } from "@/lib/time";
import { ShadingChart } from "./ShadingChart";
import { ShadeLoss } from "./ShadeLoss";
import { GenerationPanel } from "./GenerationPanel";
import { NavPad } from "./NavPad";
import { CommentsPanel } from "./CommentsPanel";
import type { CommentDTO } from "@/lib/comments";
import type { Measure, Vec3, ViewApi } from "./Scene3D";
import type { SiteGround } from "@/lib/site-photo";
import { useSitePhoto } from "./useSitePhoto";
import { useRoofHeat } from "./useRoofHeat";
import { LAND_LEFT_OUT } from "@/lib/scene/roofheat";
import { useShadeArea } from "./useShadeArea";
import { BelowView, ShadeAreaCard, ShadeAreaChip, ShadeAreaSection } from "./ShadeAreaCard";
import { shownTypes, type RoofFix } from "@/lib/scene/shade-area-result";
import { instantOutputKw, type EnergyEstimate } from "@/lib/energy/model";
import { ucFor } from "@/lib/energy/losschain";
import { momentFactor } from "@/lib/energy/shadeloss";
import { deserializePanels, type Panel, type PanelsFile } from "@/lib/scene/panels";
import { Segmented } from "@/components/ui/Segmented";

const Scene3D = dynamic(() => import("./Scene3D"), { ssr: false });

export interface DesignViewerProps {
  modelUrl: string;
  /** The same model gzipped (much smaller); used where the browser can unpack it. */
  modelGzUrl?: string | null;
  /** panels.json from processing (exact tagged/detected panels). */
  panelsUrl?: string | null;
  lat: number;
  lng: number;
  northOffsetDeg: number;
  summary: ShadingSummary | null;
  /** Per-kWp generation estimate: the final one (lib/engineering/yield.ts finalEstimate) — with the saved electrical
   *  design when there is one, else the estimate from processing. */
  energy?: EnergyEstimate | null;
  /** System size the figures are for (the design's kWp in strings, else the project's size); null until known. */
  kwp?: number | null;
  /** Whether `energy` includes the electrical design ("design") or is the processing estimate alone ("base"). */
  energySource?: "design" | "base";
  /** Live output at a moment: the processing model's kW × this factor (design P50 ÷ base P50 per kWp; default 1). */
  liveFactor?: number | null;
  /** A line at the top of the Generation tab (e.g. the approved package's own yearly figure). */
  energyNotice?: string | null;
  /** Show the P50 to P99 table (default); false for a version approved before it (lib/processing/server.ts showsPxx). */
  showPxx?: boolean;
  details: { label: string; value: string }[];
  reportUrl?: string;
  /** Extra panel content (e.g. team actions) shown in the "Details" tab. */
  extra?: React.ReactNode;
  /** Saved dimension lines (shown to everyone). */
  annotations?: Measure[] | null;
  /** Team: allow saving measurements for the customer to see. */
  annotateVersionId?: string | null;
  /** Comments on this version (customer link or team page). */
  comments?: { endpoint: string; versionId?: string; team: boolean; locked: boolean } | null;
  /** Shown above the tabs (e.g. customer actions: meeting, approval). */
  topBar?: React.ReactNode;
  /** Shown over the 3D view (e.g. the video call). */
  overlay?: React.ReactNode;
  /** Saved electrical design: equipment, SLD and earthing. */
  electrical?: ElectricalView | null;
  /** Structure front/back height lines measured from the model. */
  heightMarks?: { a: Vec3; b: Vec3; label: string }[] | null;
  /** Bill savings from the saved tariff and consumption. */
  savings?: { inputs: FinanceInputs; result: FinanceResult } | null;
  /** The site's satellite photo under the model (lib/site-photo.ts); null = plain ground. */
  ground?: SiteGround | null;
  /** Team: report how long the 3D took to open on this computer (admin Logs → 3D loading). */
  loadLogVersionId?: string | null;
  /** What the team and the survey say about the kind of roof (lib/shade-area-types.ts), for the shade-free area. */
  shadeArea?: { fixes: RoofFix[]; survey: string | null } | null;
  /** Team: where a corrected kind of roof is saved; null = no control. */
  roofTypesUrl?: string | null;
  /** Something else has the customer's attention (approval, booking a meeting, the call): the shade-free area stays away. */
  hold?: boolean;
  /** The viewer is in a box of fixed height that cuts off what is taller: on a phone the tabs then scroll to their end inside it. */
  boxed?: boolean;
}

type Tab = "sun" | "energy" | "savings" | "comments" | "summary" | "details" | "electrical";
const PLAY_SECONDS = 14;

/**
 * The same file keeps the link it was first loaded with. A page refresh (after cancelling a meeting, sending to the
 * customer …) signs every file link afresh; a new link for the same model would make the 3D load it all over again.
 */
function useSameFile<T extends string | null | undefined>(url: T): T {
  const r = useRef(url);
  const path = (u: string | null | undefined) => (u ? fileOf(u) : u); // the same file, from the portal or straight from R2
  if (path(url) !== path(r.current)) r.current = url;
  return r.current;
}

export function DesignViewer(p0: DesignViewerProps) {
  const modelUrl = useSameFile(p0.modelUrl), panelsUrl = useSameFile(p0.panelsUrl), modelGzUrl = useSameFile(p0.modelGzUrl);
  const p = useMemo(() => ({ ...p0, modelUrl, panelsUrl, modelGzUrl }), [p0, modelUrl, panelsUrl, modelGzUrl]);
  const [month, setMonth] = useState(() => new Date().getMonth() + 1);
  const [day, setDay] = useState(MONTH_DAY);
  const [hour, setHour] = useState(11);
  const [playing, setPlaying] = useState(false);
  const [highlight, setHighlight] = useState(true);
  const [tab, setTab] = useState<Tab>("sun");
  const [sun, setSun] = useState<SunResult | null>(null);
  const [panelCount, setPanelCount] = useState<number | null>(null);
  const [api, setApi] = useState<ViewApi | null>(null);
  // Full screen: the browser's fullscreen where available (desktop / Android), CSS-only otherwise (iPhone).
  const viewRef = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);
  const enterFull = () => {
    setFull(true);
    history.pushState({ evgFull: true }, ""); // phone "back" leaves full screen instead of the page
    viewRef.current?.requestFullscreen?.().catch(() => {});
  };
  const exitFull = useCallback(() => {
    setFull(false);
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }, []);
  useEffect(() => {
    if (!full) return;
    const onPop = () => exitFull();
    const onFs = () => { if (!document.fullscreenElement) { setFull(false); if (history.state?.evgFull) history.back(); } };
    window.addEventListener("popstate", onPop);
    document.addEventListener("fullscreenchange", onFs);
    return () => { window.removeEventListener("popstate", onPop); document.removeEventListener("fullscreenchange", onFs); };
  }, [full, exitFull]);
  const [dragMode, setDragModeState] = useState<"rotate" | "move">("rotate");
  const setDragMode = (m: "rotate" | "move") => { setDragModeState(m); api?.setDragMode(m); };
  const [measuring, setMeasuring] = useState(false);
  const [pending, setPending] = useState<Vec3 | null>(null);
  const [savedMeasures, setSavedMeasures] = useState<Measure[]>(() => (p.annotations ?? []).map((m) => ({ ...m, saved: true })));
  const [sessionMeasures, setSessionMeasures] = useState<Measure[]>([]);
  const [measureMsg, setMeasureMsg] = useState<string | null>(null);
  const onPick = useCallback((pt: Vec3) => {
    setPending((first) => {
      if (!first) return pt;
      setSessionMeasures((s) => [...s, { a: first, b: pt }]);
      return null;
    });
  }, []);
  // ---- comments
  const [comments, setComments] = useState<CommentDTO[]>([]);
  const [commentPicking, setCommentPicking] = useState(false);
  const [commentPoint, setCommentPoint] = useState<Vec3 | null>(null);
  const [activeComment, setActiveComment] = useState<string | null>(null);
  const cfg = p.comments;
  const commentsUrl = cfg ? `${cfg.endpoint}${cfg.versionId ? `?versionId=${cfg.versionId}` : ""}` : null;
  useEffect(() => {
    if (!commentsUrl) return;
    fetch(commentsUrl).then((r) => r.json()).then((j) => setComments(j.comments ?? [])).catch(() => {});
  }, [commentsUrl]);
  const onCommentPick = useCallback((pt: Vec3) => { setCommentPoint(pt); setCommentPicking(false); setTab("comments"); }, []);
  async function postComment(body: string, opts: { pinned: boolean; parentId?: string }): Promise<string | null> {
    if (!cfg) return "Comments are not available";
    const r = await fetch(cfg.endpoint, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ body, versionId: cfg.versionId, parentId: opts.parentId ?? null, anchor: opts.pinned && commentPoint ? { point: commentPoint } : null }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return j.error ?? "Could not send";
    setComments(j.comments ?? []);
    if (opts.pinned) setCommentPoint(null);
    return null;
  }
  async function resolveComment(id: string, resolved: boolean) {
    await fetch(`/api/team/comments/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ resolved }) });
    if (commentsUrl) setComments((await (await fetch(commentsUrl)).json()).comments ?? []);
  }
  const pins = useMemo(() => [
    ...comments.filter((c) => c.anchor).map((c) => ({ id: c.id, n: c.n, point: c.anchor!.point, resolved: !!c.resolvedAt, active: c.id === activeComment })),
    ...(commentPoint ? [{ id: "new", n: comments.filter((c) => c.anchor).length + 1, point: commentPoint, resolved: false, active: true }] : []),
  ], [comments, commentPoint, activeComment]);
  const openComments = comments.filter((c) => !c.resolvedAt).length;

  async function saveMeasures() {
    if (!p.annotateVersionId) return;
    const items = [...savedMeasures, ...sessionMeasures].map(({ a, b, label }) => ({ a, b, label: label?.trim() || undefined }));
    const r = await fetch(`/api/team/versions/${p.annotateVersionId}/annotations`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ items }) });
    if (r.ok) { setSavedMeasures(items.map((m) => ({ ...m, saved: true }))); setSessionMeasures([]); setMeasureMsg("Saved — the customer now sees these measurements."); }
    else setMeasureMsg("Could not save the measurements.");
  }
  const [normals, setNormals] = useState<[number, number, number][]>([]);
  const [weights, setWeights] = useState<number[]>([]);
  // undefined = still loading panels.json; null = none (detect from model)
  const [panels, setPanels] = useState<Panel[] | null | undefined>(p.panelsUrl ? undefined : null);
  // each panel's cooling (Uc from its height) and sky-view loss, as the generation estimate used them
  const [panelThermal, setPanelThermal] = useState<{ uc: number[]; sky: number[] } | null>(null);
  useEffect(() => {
    setPanelThermal(null);
    if (!p.panelsUrl) { setPanels(null); return; }
    const ac = new AbortController();
    fetchFile(p.panelsUrl, { signal: ac.signal, tries: 4, stallMs: 20_000 })
      .then((buf) => JSON.parse(new TextDecoder().decode(buf)) as PanelsFile)
      .then((j) => {
        if (ac.signal.aborted) return;
        setPanels(j?.panels?.length ? deserializePanels(j) : null);
        if (j?.panels?.length) setPanelThermal({ uc: j.panels.map((x) => ucFor(x.heightM)), sky: j.panels.map((x) => x.skyShade ?? 0) });
      })
      .catch(() => { if (!ac.signal.aborted) setPanels(null); }); // the model can still find its panels itself
    return () => ac.abort();
  }, [p.panelsUrl]);
  const [error, setError] = useState<string | null>(null);
  // The model is downloaded here (byte progress, 4 MB parts, retries, a copy kept in this browser) and handed to the
  // 3D as a local blob: a stalled download no longer leaves "Loading 3D design…" on screen for ever.
  const [attempt, setAttempt] = useState(0);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [dl, setDl] = useState<FetchProgress | null>(null);
  const [gpu, setGpu] = useState<GpuInfo | null>(null);
  const timing = useRef<{ t0: number; downloaded?: number; bytes?: number; cached?: boolean; retries: number; logged?: boolean }>({ t0: 0, retries: 0 });
  useEffect(() => { setGpu(gpuInfo()); }, []);
  useEffect(() => {
    const ac = new AbortController();
    let url: string | null = null;
    let last = 0;
    setBlobUrl(null); setDl(null); setError(null); setPanelCount(null);
    timing.current = { t0: performance.now(), retries: 0 };
    const onProgress = (x: FetchProgress) => {
      if (x.retry) timing.current.retries++;
      const now = performance.now();
      if (x.retry || x.cached || x.loaded === x.total || now - last > 250) { last = now; setDl(x); }
    };
    const plain = () => fetchFile(p.modelUrl, { cache: true, signal: ac.signal, onProgress });
    // the gzipped copy (several times smaller), unpacked here; the plain model where that is not possible
    const load = p.modelGzUrl && typeof DecompressionStream !== "undefined"
      ? fetchFile(p.modelGzUrl, { cache: true, signal: ac.signal, onProgress })
        .then((gz) => new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer())
        .catch((e: Error) => { if (ac.signal.aborted) throw e; return plain(); })
      : plain();
    load.then((buf) => {
      if (ac.signal.aborted) return;
      Object.assign(timing.current, { downloaded: performance.now(), bytes: buf.byteLength });
      url = URL.createObjectURL(new Blob([buf], { type: "model/gltf-binary" }));
      setBlobUrl(url);
    }).catch((e: Error) => { if (!ac.signal.aborted) setError(e.message || "Download failed"); });
    return () => { ac.abort(); if (url) URL.revokeObjectURL(url); };
  }, [p.modelUrl, p.modelGzUrl, attempt]);
  useEffect(() => { if (dl?.cached) timing.current.cached = true; }, [dl]);
  // the satellite photo under the model: after the model itself, which matters more on a slow phone
  const site = useSitePhoto(p.ground ?? null, !!blobUrl);
  // a model with a terrain of its own has no ground of ours for the photo (a studio design keeps its map tiles then)
  const [ownTerrain, setOwnTerrain] = useState(false);
  const photo = ownTerrain ? null : site.photo, tiles = ownTerrain ? p.ground?.tiles : site.tiles;
  const imageryBy = photo?.attribution || tiles?.attribution;
  // One line per opening in the admin log: which computer, how long the download and the 3D took, what went wrong.
  const post = useCallback((ok: boolean, err: string | undefined, now: number) => {
    const t = timing.current;
    if (!p.loadLogVersionId) return;
    const g = gpuInfo();
    void fetch("/api/team/viewer-log", {
      method: "POST", headers: { "content-type": "application/json" }, keepalive: true,
      body: JSON.stringify({
        versionId: p.loadLogVersionId, ok, error: err?.slice(0, 500),
        bytes: t.bytes ?? null, cached: !!t.cached, retries: t.retries,
        downloadMs: t.downloaded ? Math.round(t.downloaded - t.t0) : null,
        openMs: t.downloaded ? Math.round(now - t.downloaded) : null,
        totalMs: Math.round(now - t.t0),
        browser: browserLabel(), gpu: g.renderer || (g.webgl ? "unknown" : "no WebGL"), software: g.software,
        cores: navigator.hardwareConcurrency || null, memoryGb: (navigator as { deviceMemory?: number }).deviceMemory ?? null,
      }),
    }).catch(() => {});
  }, [p.loadLogVersionId]);
  const report = useCallback((ok: boolean, err?: string) => {
    const t = timing.current;
    if (!p.loadLogVersionId || t.logged || !t.t0) return;
    t.logged = true;
    // measured once the browser has drawn the 3D (a computer without graphics acceleration can hang on the first frame)
    requestAnimationFrame(() => requestAnimationFrame(() => post(ok, err, performance.now())));
  }, [p.loadLogVersionId, post]);
  // Still not open after a minute: a line now, with where it is stuck — the person often closes the tab before the end.
  const dlRef = useRef<FetchProgress | null>(null);
  dlRef.current = dl;
  useEffect(() => {
    if (!p.loadLogVersionId) return;
    const timer = setTimeout(() => {
      const t = timing.current, d = dlRef.current;
      if (t.logged) return;
      const where = t.downloaded ? "downloaded, opening the 3D on this computer"
        : d ? `downloading: ${mbText(d)}${d.retry ? ` (${d.retry.reason})` : ""}` : "download not started";
      post(false, `Still loading after 60 s — ${where}${t.retries ? `, ${t.retries} ${t.retries === 1 ? "retry" : "retries"}` : ""}`, performance.now());
    }, 60_000);
    return () => clearTimeout(timer);
  }, [p.loadLogVersionId, post, attempt]);
  useEffect(() => { if (panelCount !== null) report(true); }, [panelCount, report]);
  useEffect(() => { if (error) report(false, error); }, [error, report]);
  const compassRef = useRef<HTMLDivElement>(null);

  // ---- heat map: how much of the year's sun each spot of the roof and the panels loses to shade
  const [engine, setEngine] = useState<ShadingEngine | null>(null);
  const [heatOn, setHeatOn] = useState(false);
  // ---- shade-free area: opens by itself once the 3D is there, and stays out of the way of everything else
  const area = useShadeArea({ summary: p.summary, engine: panelCount === null ? null : engine, lat: p.lat, lng: p.lng, northOffsetDeg: p.northOffsetDeg });
  const heat = useRoofHeat({ on: heatOn, engine: panelCount === null ? null : engine, lat: p.lat, lng: p.lng, northOffsetDeg: p.northOffsetDeg, lite: !!gpu?.software, heights: area.heights });
  const [fixes, setFixes] = useState<RoofFix[]>(p.shadeArea?.fixes ?? []);
  const fixesKey = JSON.stringify(p.shadeArea?.fixes ?? []);
  useEffect(() => setFixes(JSON.parse(fixesKey) as RoofFix[]), [fixesKey]);
  const survey = p.shadeArea?.survey ?? null;
  const areaTypes = useMemo(() => (area.state === "ready" ? shownTypes(area.area.surfaces, { fixes, survey }) : []), [area, fixes, survey]);
  const [areaOpen, setAreaOpen] = useState(true);
  const [areaKeys, setAreaKeys] = useState(false); // opened or closed with the keyboard: the focus goes along
  const turnArea = useCallback((open: boolean, byKeys = false) => { setAreaOpen(open); setAreaKeys(byKeys); }, []);
  const closeArea = useCallback((byKeys: boolean) => turnArea(false, byKeys), [turnArea]);
  const areaReady = area.state !== "none" && panelCount !== null && !error;
  const areaHeld = full || measuring || commentPicking || !!p.hold || !!p.overlay || tab === "summary"; // the "Shading" tab has the same figures at its top
  const areaShown = areaReady && areaOpen && !areaHeld;
  // something else was started while the card was open: it has done its part, the small button brings it back
  const wasShown = useRef(false);
  useEffect(() => {
    if (areaHeld && wasShown.current && tab !== "summary") turnArea(false);
    wasShown.current = areaShown;
  }, [areaHeld, areaShown, tab, turnArea]);
  // on a phone it lies over the lower part of the controls, which can be scrolled out from under it; on a computer it stands below the controls, which scroll in the rest of
  // their column: neither the panels nor a control is ever behind it
  // a small 3D view has no room for the camera arrows above the box at its bottom
  const [small, setSmall] = useState({ tight: false, narrow: false });
  useEffect(() => {
    const e = viewRef.current;
    if (!e) return;
    const ro = new ResizeObserver(() => {
      const w = e.clientWidth, h = e.clientHeight;
      const tight = h < (w < 640 ? (full ? 474 : 338) : full ? 306 : 288), narrow = w < 316;
      setSmall((s) => (s.tight === tight && s.narrow === narrow ? s : { tight, narrow }));
    });
    ro.observe(e);
    return () => ro.disconnect();
  }, [full]);
  const [room, setRoom] = useState<"sheet" | "column" | null>(null);
  const controlsRef = useRef<HTMLDivElement>(null), tabBodyRef = useRef<HTMLDivElement>(null);
  const [covered, setCovered] = useState(0);
  // room to scroll behind the sheet; only where the tab scrolls anyway (the page keeps its height) and is taller than the sheet
  useLayoutEffect(() => {
    const e = tabBodyRef.current;
    if (!e) return;
    e.style.paddingBottom = e.style.scrollPaddingBottom = "";
    if (covered && e.clientHeight > covered && e.scrollHeight > e.clientHeight + 1) e.style.paddingBottom = e.style.scrollPaddingBottom = `${covered + 16}px`;
  }, [covered, tab]);
  useEffect(() => {
    const wide = window.matchMedia("(min-width: 1024px)"); // where the controls stand beside the 3D (lg)
    const look = () => setRoom(wide.matches ? "column" : "sheet");
    look();
    wide.addEventListener("change", look);
    return () => wide.removeEventListener("change", look);
  }, []);

  const light = useMemo(() => dayLight(SIM_YEAR, month, day, p.lat, p.lng), [month, day, p.lat, p.lng]);
  const date = useMemo(() => istDate(SIM_YEAR, month, day, hour), [month, day, hour]);
  const opts = useMemo(() => ({ lat: p.lat, lng: p.lng, northOffsetDeg: p.northOffsetDeg }), [p.lat, p.lng, p.northOffsetDeg]);
  // the processing model's instantaneous output, scaled by what the electrical design changes (module, strings, inverter)
  const liveK = p.liveFactor && Number.isFinite(p.liveFactor) && p.liveFactor > 0 ? p.liveFactor : 1;
  const thermal = panelThermal && panelThermal.uc.length === normals.length ? panelThermal : null;
  // panels in a string share one current: the strings' power at this moment (a big roof follows a moment later)
  const [elec, setElec] = useState<{ f: number[]; clear: number; average: number } | null>(null);
  const slow = useRef(false);
  const series = p.energy?.series;
  useEffect(() => {
    if (!sun?.sections || !series?.mppts.length || !thermal || !sun.sun.up || !sun.fractions.length) { setElec(null); return; }
    const run = () => {
      const t = performance.now(), shade = sun.sections!();
      const o = { lat: p.lat, lng: p.lng, northOffsetDeg: p.northOffsetDeg, date, month, panels: normals.map((n, i) => ({ normal: n, skyShade: thermal.sky[i] })), shade, mppts: series.mppts, fullCell: series.fullCell };
      setElec({ f: shade.map((s) => s[0]), clear: momentFactor({ ...o, sky: "clear" }), average: momentFactor({ ...o, sky: "average" }) });
      slow.current = performance.now() - t > 25;
    };
    if (!slow.current) { run(); return; }
    const t = setTimeout(run, 150);
    return () => clearTimeout(t);
    // `date` and `month` belong to `sun`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sun, series, thermal, normals]);
  const out = (sky: "clear" | "average", cleaned = true) =>
    sun && p.kwp && normals.length
      ? instantOutputKw({
        lat: p.lat, lng: p.lng, northOffsetDeg: p.northOffsetDeg, date, month, normals, weights, fractions: elec?.f.length === normals.length ? elec.f : sun.fractions, kwp: p.kwp, sky, cleaned, seriesK: elec?.[sky] ?? 1,
        // the same panel cooling, sky-view loss and assumptions as the stored estimate (panels.json is in the same order)
        ...(thermal ? { uc: thermal.uc, skyShade: thermal.sky } : {}),
        assumptions: p.energy?.assumptions,
      }) * liveK
      : null;
  const sunnyKw = out("clear"), sunnyDustyKw = out("clear", false), avgKw = out("average");
  const activePreset = DATE_PRESETS.find((d) => d.month === month && d.day === day)?.id;

  // "Animate the day": sunrise → sunset in PLAY_SECONDS.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const span = light.sunset - light.sunrise;
    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      let stop = false;
      setHour((h) => {
        const start = h < light.sunrise || h >= light.sunset - 0.01 ? light.sunrise : h;
        const next = start + (span * dt) / PLAY_SECONDS;
        if (next >= light.sunset) { stop = true; return light.sunset; }
        return next;
      });
      if (stop) setPlaying(false);
      else raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, light.sunrise, light.sunset]);

  const onHeading = useCallback((deg: number) => {
    if (compassRef.current) compassRef.current.style.transform = `rotate(${-deg}deg)`;
  }, []);

  const pickPreset = (m: number, d: number) => { setMonth(m); setDay(d); };

  return (
    <div className="flex h-full w-full flex-col lg:flex-row bg-white">
      {/* 3D canvas */}
      <div ref={viewRef} className={full ? "fixed inset-0 z-50 bg-sky-200" : "relative min-h-[46vh] min-w-0 flex-1 overflow-hidden bg-sky-200 lg:min-h-0"}>
        <ErrorCatcher key={attempt} onError={setError}>
          <Suspense fallback={null}>
            {panels !== undefined && blobUrl && <Scene3D
              url={blobUrl}
              lite={!!gpu?.software}
              opts={opts}
              panels={panels}
              date={date}
              highlight={highlight && !heatOn}
              heat={heat.heat}
              onEngine={setEngine}
              onSun={setSun}
              photo={photo}
              tiles={tiles}
              onReady={(i) => { setOwnTerrain(i.ownTerrain); setPanelCount(i.panelCount); setNormals(i.normals); setWeights(i.weights); }}
              onHeading={onHeading}
              onApi={setApi}
              onPick={measuring ? onPick : commentPicking ? onCommentPick : null}
              pins={pins}
              onPinClick={(id) => { if (id === "new") return; setActiveComment(id); setTab("comments"); setTimeout(() => document.getElementById(`c-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 50); }}
              measures={[...(p.heightMarks ?? []).map((m) => ({ ...m, auto: true })), ...savedMeasures, ...sessionMeasures]}
              pending={pending}
            />}
          </Suspense>
        </ErrorCatcher>
        <LoadingOverlay done={panelCount !== null} error={error} dl={dl} downloaded={!!blobUrl && panels !== undefined} gpu={gpu}
          team={!!p.loadLogVersionId} onRetry={() => { setError(null); setAttempt((a) => a + 1); }} />

        {/* whose satellite photo it is: in the free strip below the status and time bars */}
        {imageryBy && panelCount !== null && (
          <div className="pointer-events-none absolute bottom-0 right-0 z-10 max-w-full truncate rounded-tl bg-white/60 px-1.5 text-[9px] leading-3 text-slate-700" data-imagery>{imageryBy}</div>
        )}
        {full ? (
          <button className="absolute left-3 top-3 z-40 rounded-full bg-brand-600 px-4 py-2 text-sm font-semibold text-white shadow-[0_8px_20px_rgba(15,30,69,0.3)]" onClick={() => (history.state?.evgFull ? history.back() : exitFull())}>
            ← Back
          </button>
        ) : (
          <button className="absolute bottom-3 right-3 z-30 hidden glass rounded-full px-4 py-2 text-xs font-semibold text-ink sm:block" onClick={enterFull} title="Full screen">⛶ Full screen</button>
        )}
        {/* time readout */}
        <div className={`pointer-events-none absolute z-30 left-3 ${full ? "top-16" : "top-3"} glass flex items-center gap-2.5 rounded-2xl px-3 py-2 text-xs`}>
          <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-sun-50 text-sun-600"><svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg></span>
          <div>
          <div className="num text-[13px] font-bold text-ink">{day} {MONTHS[month - 1]} · {formatHour(hour)} IST</div>
          {sun && (sun.sun.up ? (
            <div className="text-slate-600">Sun {Math.round(sun.sun.altitudeDeg)}° high, from {compassPoint(sun.sun.azimuthDeg)}</div>
          ) : <div className="text-slate-600">Sun is below the horizon</div>)}
          </div>
        </div>

        {areaReady && !areaShown && !areaHeld && <ShadeAreaChip focus={areaKeys} onOpen={(byKeys) => turnArea(true, byKeys)} className="absolute left-3 top-[110px] z-30" />}

        {/* compass HUD */}
        <div className="glass pointer-events-none absolute right-3 top-3 h-12 w-12 rounded-full" title="North">
          <div ref={compassRef} className="h-full w-full transition-transform duration-75">
            <svg viewBox="0 0 48 48" className="h-full w-full">
              <path d="M24 6 L29 24 L19 24 Z" fill="#f43f5e" />
              <path d="M24 42 L29 24 L19 24 Z" fill="#c3cfea" />
              <text x="24" y="17" textAnchor="middle" fontSize="7" fontWeight="700" fill="#fff">N</text>
            </svg>
          </div>
        </div>

        {p.overlay}
        {commentPicking && (
          <div className="absolute left-1/2 top-3 z-40 -translate-x-1/2 rounded-full bg-meet-600 px-4 py-2 text-xs text-white shadow-[0_8px_20px_rgba(124,58,237,0.3)]">
            Tap the spot on the model your comment is about · <button className="underline" onClick={() => setCommentPicking(false)}>Cancel</button>
          </div>
        )}
        <NavPad {...small} api={api} dragMode={dragMode} setDragMode={setDragMode} measuring={measuring} full={full} onFull={() => (full ? (history.state?.evgFull ? history.back() : exitFull()) : enterFull())}
          setMeasuring={(on) => { setMeasuring(on); setPending(null); if (on) setTab("details"); }} />
        {measuring && (
          <div className={`absolute left-3 z-30 ${full ? "top-[162px]" : "top-[110px]"} max-w-[calc(100%-148px)] rounded-2xl bg-alert-500 sm:max-w-[60%] px-3 py-2 text-xs text-white shadow-[0_8px_20px_rgba(244,63,94,0.3)]`}>
            {pending ? "Tap the second point" : "Tap the first point on the model"}
            <div className="mt-1 flex gap-3 font-semibold">
              {sessionMeasures.length > 0 && <button className="underline" onClick={() => setSessionMeasures((s) => s.slice(0, -1))}>Undo</button>}
              <button className="underline" onClick={() => { setMeasuring(false); setPending(null); }}>Done</button>
            </div>
          </div>
        )}

        {panelCount !== null && !error && (
          <button type="button" aria-pressed={heatOn} onClick={() => setHeatOn(!heatOn)} data-heat={heat.state}
            title={heatOn ? "Hide the heat map" : "Colour the roof and the panels by how much of the year's sun they lose to shade"}
            className={`absolute left-3 z-30 ${full ? "top-[120px]" : "top-[68px]"} ${p.overlay ? "max-sm:bottom-[104px] max-sm:top-auto" : ""} min-h-9 rounded-full border px-3 py-1.5 text-xs font-semibold ${heatOn ? "border-orange-600 bg-orange-600 text-white shadow-[0_8px_20px_rgba(234,88,12,0.35)]" : "glass text-ink"}`}>
            🌡 Heat map{heat.state === "busy" ? " …" : ""}
          </button>
        )}
        {heatOn && panelCount !== null && !(measuring && small.tight) && (
          <div className={`pointer-events-none absolute z-30 ${full ? "bottom-20" : "bottom-3"} left-3 right-3 glass rounded-2xl px-3.5 py-2.5 text-xs ${p.overlay ? "sm:bottom-16 sm:left-[480px]" : "sm:right-auto sm:max-w-[70%]"}`} role="status">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <b className="text-ink">Sun lost to shade in a year</b>
              {HEAT_LEGEND.map(([c, t]) => <span key={c} className="flex items-center gap-1 text-slate-700"><i className="inline-block h-3 w-3 rounded-sm" style={{ background: c }} />{t}</span>)}
            </div>
            <div className="mt-0.5 text-slate-600">
              {heat.state === "busy" || heat.state === "off" ? "Working out the shade for the whole year…"
                : heat.state === "none" ? "No roof could be found in this model."
                : heat.state === "failed" ? "The heat map could not be made on this device."
                : `Green gets nearly all the sun. Roof: ${panelCount ? "at the height of the panels, " : ""}${heatHeightText(heat.heat!, (m) => `${m.toFixed(1)} m`)} above it.${heat.heat!.landLeftOut ? ` ${LAND_LEFT_OUT}` : ""}`}
            </div>
          </div>
        )}
        {/* shading status */}
        {!heatOn && !(measuring && small.tight) && sun?.sun.up && panelCount !== null && panelCount > 0 && (
          <div className={`pointer-events-none absolute z-30 ${full ? "bottom-20" : "bottom-3"} left-3 right-3 glass flex flex-wrap items-center gap-x-3 rounded-2xl ${small.narrow ? "px-2.5 py-1" : "gap-y-1 px-3.5 py-2.5"} text-xs sm:right-auto sm:max-w-[70%]`}>
            <span className={`chip px-2.5 py-1 ${sun.shadedPanels === 0 ? "bg-money-50 text-money-600 ring-money-500/20" : "bg-sun-50 text-sun-600 ring-sun-100"}`}>
              {sun.shadedPanels === 0 ? "No shade on any panel" : `${sun.shadedPanels} of ${panelCount} panels have shade`}
            </span>
            <span className="text-slate-600">{sun.areaShadedPct.toFixed(1)}% of panel area</span>
            {sunnyKw !== null && (
              <span className="basis-full text-slate-700">
                Output at this time: <b className="num text-ink">sunny day ≈ {sunnyKw.toFixed(1)} kW</b> clean · {sunnyDustyKw!.toFixed(1)} kW dusty
                <span className="text-slate-500"> · average weather ≈ {avgKw!.toFixed(1)} kW{avgKw! > sunnyKw + 0.05 ? " (shaded panels get more light from a bright cloudy sky)" : ""}</span>
              </span>
            )}
            {highlight && sun.shadedPanels > 0 && (
              <span className="flex items-center gap-2 text-slate-600">
                <i className="inline-block h-2.5 w-2.5 rounded-sm bg-amber-500" />partly
                <i className="inline-block h-2.5 w-2.5 rounded-sm bg-red-600" />mostly
              </span>
            )}
          </div>
        )}
        {/* inside the 3D box: that box alone is what the browser shows in full screen */}
        {full && (
          <div className="glass absolute bottom-3 left-3 right-3 z-[60] flex items-center gap-3 rounded-full px-3 py-2">
            <button className="btn-primary h-9 w-9 shrink-0 rounded-full p-0" onClick={() => setPlaying((x) => !x)} aria-label={playing ? "Pause" : "Animate the day"}>{playing ? "❚❚" : "▶"}</button>
            <input aria-label="Time of day" type="range" min={5} max={19} step={1 / 12} value={hour} onChange={(e) => { setPlaying(false); setHour(Number(e.target.value)); }} className="min-w-0 flex-1" />
            <span className="w-24 shrink-0 text-right text-xs font-semibold">{day} {MONTHS[month - 1]} {formatHour(hour)}</span>
          </div>
        )}
      </div>

      {/* controls */}
      <div ref={controlsRef} className={`flex max-h-[54vh] flex-col border-t border-slate-100 bg-white ${p.boxed ? "min-h-0" : ""} lg:max-h-none lg:w-[380px] lg:border-l lg:border-t-0`}>
        {areaShown && room === "sheet" && (
          <BelowView view={viewRef} controls={controlsRef} onHeight={setCovered}>
            <ShadeAreaCard s={area} types={areaTypes} brief focus={areaKeys} onClose={closeArea}
              className={`reveal min-h-0 overflow-y-auto ${p.boxed ? "rounded-3xl" : "rounded-t-3xl"} bg-white px-4 pb-[max(0.375rem,env(safe-area-inset-bottom))] pt-0.5 shadow-[0_-8px_24px_rgba(20,30,60,0.14)] ring-1 ring-black/5`} />
          </BelowView>
        )}
        <div className="shrink-0">{p.topBar}</div>
        {p.reportUrl && (
          <a className="mx-3 mt-2 flex shrink-0 items-center justify-center gap-1.5 rounded-full py-1.5 text-xs font-semibold text-brand-600 ring-1 ring-brand-600/20 hover:bg-brand-50" href={p.reportUrl}>
            <svg viewBox="0 0 20 20" className="h-3.5 w-3.5"><path d="M10 3v9m0 0l-4-4m4 4l4-4M4 15h12" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" /></svg>
            Download PDF report
          </a>
        )}
        {/* tabs wrap onto a second row instead of running off the side */}
        <Segmented kind="tabs" tone="brand" wrap stretch size="custom" ariaLabel="Design sections" value={tab} onChange={(t) => { setTab(t); if (room === "sheet" && t !== "summary" && areaShown) turnArea(false); }}
          className="mx-3 mt-2 shrink-0" trackClassName="gap-0.5 rounded-2xl bg-slate-100 p-1" itemClassName="rounded-full px-2.5 py-2 text-xs"
          options={([["sun", "Sun"], ["energy", "Generation"], ...(p.savings ? [["savings", "Savings"]] : []), ...(cfg ? [["comments", `Comments${openComments ? ` (${openComments})` : ""}`]] : []), ["summary", "Shading"], ...(p.electrical ? [["electrical", "Electrical"]] : []), ["details", "Details"]] as [Tab, string][]).map(([t, label]) => ({ value: t, label }))} />
        <div ref={tabBodyRef} className="min-h-0 flex-1 overflow-y-auto p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          {tab === "sun" && (
            <div className="space-y-4">
              <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:none]">
                {DATE_PRESETS.map((d) => (
                  <button
                    key={d.id} onClick={() => pickPreset(d.month, d.day)}
                    className={`chip shrink-0 ${activePreset === d.id ? "bg-sun-400 text-ink ring-sun-400 shadow-[0_6px_14px_rgba(245,163,0,0.3)]" : "bg-white text-slate-600 ring-black/8 hover:text-ink"}`}
                  >
                    {d.label} <span className="ml-1 opacity-75">{d.short}</span>
                  </button>
                ))}
              </div>

              <div>
                <div className="flex justify-between text-sm">
                  <label htmlFor="month" className="eyebrow">Month</label>
                  <span className="num font-bold text-ink">{day} {MONTHS[month - 1]}</span>
                </div>
                <input id="month" type="range" min={1} max={12} step={1} value={month}
                  onChange={(e) => { setMonth(Number(e.target.value)); setDay(MONTH_DAY); }} />
                <div className="flex justify-between text-[10px] text-slate-400">{MONTHS.map((m) => <span key={m}>{m[0]}</span>)}</div>
              </div>

              <div>
                <div className="flex justify-between text-sm">
                  <label htmlFor="hour" className="eyebrow">Time of day</label>
                  <span className="num font-bold text-ink">{formatHour(hour)}</span>
                </div>
                <input id="hour" type="range" min={5} max={19} step={1 / 12} value={hour}
                  onChange={(e) => { setPlaying(false); setHour(Number(e.target.value)); }} />
                <div className="flex justify-between text-[11px] text-slate-500">
                  <span>☀ rise {formatHour(light.sunrise)}</span>
                  <span>set {formatHour(light.sunset)}</span>
                </div>
              </div>

              <div className="flex items-center gap-3">
                <button className="btn-primary flex-1" onClick={() => setPlaying((x) => !x)}>
                  {playing ? (
                    <><svg viewBox="0 0 20 20" className="h-4 w-4" fill="currentColor"><rect x="4" y="3" width="4" height="14" rx="1" /><rect x="12" y="3" width="4" height="14" rx="1" /></svg>Pause</>
                  ) : (
                    <><svg viewBox="0 0 20 20" className="h-4 w-4" fill="currentColor"><path d="M5 3l12 7-12 7z" /></svg>Animate the day</>
                  )}
                </button>
                <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-slate-700">
                  <input type="checkbox" className="toggle" checked={highlight} onChange={(e) => setHighlight(e.target.checked)} />
                  Show shade
                </label>
              </div>
              {panelCount === 0 && (
                <p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-800">No solar panels were recognised in this model, so shading cannot be highlighted.</p>
              )}
              <p className="text-xs text-slate-500">Use the buttons on the right to move (▲▼◀▶), rotate (⟲⟳) and zoom (+ −); ⌂ resets the view. “Rotate / Move” sets what a one-finger drag does. 📏 measures between two points. Sun position is calculated for the exact site location.</p>
            </div>
          )}

          {tab === "energy" && (
            p.energy ? <GenerationPanel energy={p.energy} kwp={p.kwp ?? null} source={p.energySource} notice={p.energyNotice} showPxx={p.showPxx} month={month} hour={hour} onMonth={(m) => { setMonth(m); setDay(MONTH_DAY); }} />
              : <p className="text-sm text-slate-500">The generation estimate is not available for this version yet. Re-process it to calculate.</p>
          )}

          {tab === "savings" && p.savings && <SavingsPanel r={p.savings.result} tariff={p.savings.inputs.tariff} />}

          {tab === "comments" && cfg && (
            <CommentsPanel comments={comments} team={cfg.team} locked={cfg.locked} picking={commentPicking} pendingPoint={!!commentPoint}
              activeId={activeComment}
              onStartPin={() => { setMeasuring(false); setCommentPoint(null); setCommentPicking(true); }}
              onCancelPin={() => { setCommentPicking(false); setCommentPoint(null); }}
              onPost={postComment} onResolve={cfg.team ? resolveComment : undefined}
              onSelect={(id) => setActiveComment(id)} />
          )}

          {tab === "summary" && <ShadeAreaSection s={area} survey={survey} fixes={fixes} onFixes={setFixes} url={p.roofTypesUrl ?? null} />}
          {tab === "summary" && (
            p.summary ? <><ShadeLoss energy={p.energy} kwp={p.kwp} month={month} onMonth={(m) => { setMonth(m); setDay(MONTH_DAY); setTab("sun"); }} team={p.comments?.team} /><ShadingChart summary={p.summary} month={month} onMonth={(m) => { setMonth(m); setDay(MONTH_DAY); setTab("sun"); }} /></>
              : <p className="text-sm text-slate-500">The yearly summary is not available yet.</p>
          )}

          {tab === "electrical" && p.electrical && <ElectricalPanel e={p.electrical} energy={p.energy} kwp={p.kwp} />}

          {tab === "details" && (
            <div className="space-y-4">
              <dl className="divide-y divide-slate-100 rounded-2xl bg-canvas px-4 text-sm ring-1 ring-black/5">
                {p.details.map((d) => (
                  <div key={d.label} className="flex justify-between gap-4 py-2">
                    <dt className="text-slate-500">{d.label}</dt>
                    <dd className="text-right font-semibold text-ink">{d.value}</dd>
                  </div>
                ))}
              </dl>
              {p.reportUrl && (
                <a className="btn-secondary w-full" href={p.reportUrl}>
                  <svg viewBox="0 0 20 20" className="h-4 w-4" fill="currentColor"><path d="M10 3v9m0 0l-4-4m4 4l4-4M4 15h12" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" /></svg>
                  Download PDF report
                </a>
              )}
              {(savedMeasures.length > 0 || sessionMeasures.length > 0) && (
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">Measurements</h3>
                  <ul className="mt-2 space-y-2 text-sm">
                    {[...savedMeasures.map((m, i) => ({ m, i, saved: true })), ...sessionMeasures.map((m, i) => ({ m, i, saved: false }))].map(({ m, i, saved }) => {
                      const dist = Math.hypot(m.b[0] - m.a[0], m.b[1] - m.a[1], m.b[2] - m.a[2]);
                      const dh = Math.abs(m.b[1] - m.a[1]);
                      const setLabel = (label: string) => (saved ? setSavedMeasures : setSessionMeasures)((list) => list.map((x, k) => (k === i ? { ...x, label } : x)));
                      const remove = () => (saved ? setSavedMeasures : setSessionMeasures)((list) => list.filter((_, k) => k !== i));
                      return (
                        <li key={`${saved}-${i}`} className="flex items-center gap-2">
                          <i className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${saved ? "bg-amber-500" : "bg-pink-500"}`} />
                          {p.annotateVersionId ? (
                            <input className="input min-w-0 flex-1 px-2 py-1 text-xs" placeholder="Label, e.g. Structure height" value={m.label ?? ""} onChange={(e) => setLabel(e.target.value)} />
                          ) : <span className="min-w-0 flex-1 truncate text-xs text-slate-600">{m.label || (saved ? "Dimension" : "Your measurement")}</span>}
                          <span className="shrink-0 text-xs font-semibold tabular-nums">{dist.toFixed(2)} m{dh > 0.05 && Math.abs(dh - dist) > 0.05 ? ` · ↕${dh.toFixed(2)}` : ""}</span>
                          {(!saved || p.annotateVersionId) && <button className="text-xs text-red-600" onClick={remove} title="Remove">✕</button>}
                        </li>
                      );
                    })}
                  </ul>
                  {p.annotateVersionId && (
                    <button className="btn-secondary mt-2 w-full" onClick={saveMeasures}>Save measurements for the customer</button>
                  )}
                  {measureMsg && <p className="mt-1 text-xs text-slate-600">{measureMsg}</p>}
                </div>
              )}
              {p.extra}
            </div>
          )}
        </div>
        {areaShown && room === "column" && (
          <ShadeAreaCard s={area} types={areaTypes} focus={areaKeys} onClose={closeArea}
            className="reveal max-h-[60%] shrink-0 overflow-y-auto border-t border-slate-100 bg-white px-4 pb-3 pt-2 shadow-[0_-8px_24px_rgba(20,30,60,0.08)]" />
        )}
      </div>
    </div>
  );
}

function LoadingOverlay({ done, error, dl, downloaded, gpu, team, onRetry }: {
  done: boolean; error: string | null; dl: FetchProgress | null; downloaded: boolean; gpu: GpuInfo | null; team?: boolean; onRetry: () => void;
}) {
  // elapsed clock, so a slow computer shows that it is still working
  const [t0] = useState(() => Date.now());
  const [, tick] = useState(0);
  useEffect(() => {
    if (done || error) return;
    const i = setInterval(() => tick((x) => x + 1), 1000);
    return () => clearInterval(i);
  }, [done, error]);
  if (done && !error) return null;
  const sec = Math.floor((Date.now() - t0) / 1000);
  const clock = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
  const pct = dl?.total ? (100 * dl.loaded) / dl.total : 0;
  const noGl = gpu && !gpu.webgl;
  return (
    <div className="keep-light absolute inset-0 z-20 flex items-center justify-center bg-gradient-to-b from-[#d9e8ff] to-[#fff4dc] p-4" data-viewer-loading>
      <div className="w-72 max-w-full text-center">
        {error || noGl ? (
          <div className="text-sm text-red-700">
            <p className="font-semibold">{noGl ? "This browser cannot show 3D." : "Could not load the 3D model."}</p>
            {noGl ? <p className="mt-1 text-xs text-slate-700">Turn on <b>hardware acceleration</b> in the browser settings (Chrome / Edge: Settings → System → “Use graphics acceleration when available”), restart the browser and open this page again.</p>
              : <p className="mt-1 text-xs text-red-600">{error}</p>}
            {!noGl && <button type="button" className="btn-primary mt-3 px-4 py-1.5 text-xs" onClick={onRetry} data-viewer-retry>Try again</button>}
          </div>
        ) : (
          <>
            <p className="text-sm font-medium text-slate-700">
              {!downloaded ? (dl?.cached ? "Opening the copy kept on this computer…" : "Downloading the 3D design…") : "Opening the 3D design on this computer…"}
            </p>
            <div className="mt-2 h-2 rounded-full bg-white">
              <div className="h-2 rounded-full bg-gradient-to-r from-sun-300 to-sun-500 transition-all" style={{ width: `${downloaded ? 100 : Math.max(5, pct)}%` }} />
            </div>
            <p className="mt-1.5 text-[11px] text-slate-600 num" data-viewer-progress>
              {dl && !downloaded ? `${mbText(dl)} · ` : ""}{clock}
            </p>
            {dl?.retry && !downloaded && (
              <p className="mt-1 text-[11px] text-amber-700">Connection slow ({dl.retry.reason}) — trying again ({dl.retry.attempt} of {dl.retry.of})…</p>
            )}
            {gpu?.software && (
              <p className="mt-2 rounded-lg bg-amber-50 px-2 py-1.5 text-[11px] text-amber-800" data-viewer-software>
                This computer draws 3D without its graphics card, so it is slow. Turn on <b>hardware acceleration</b> in the browser (Chrome / Edge: Settings → System → “Use graphics acceleration when available”) and restart it.
              </p>
            )}
            {sec >= 45 && !gpu?.software && (
              <p className="mt-2 text-[11px] text-slate-600">Taking long? An antivirus that scans web pages (HTTPS / web protection) can hold big downloads — add this site to its exceptions.{team && <> <a href="/team/network" target="_blank" className="font-semibold text-brand-600 underline">Test this computer&apos;s connection</a></>}</p>
            )}
          </>
        )}
      </div>
    </div>
  );
}

class ErrorCatcher extends Component<{ onError: (m: string) => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(e: Error) { this.props.onError(e.message); }
  render() { return this.state.failed ? null : this.props.children; }
}
