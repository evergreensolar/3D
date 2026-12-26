"use client";
// Browser-side processing of an uploaded SketchUp export: DAE→GLB conversion, panel detection,
// yearly shading and report snapshots. Runs in a background thread (Web Worker) of the designer's
// browser, so the page never freezes; falls back to the page itself on old browsers. The headless
// worker (/render page) runs the same code.
import * as THREE from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { loadModel } from "@/lib/scene/load";
import { DesignStage, VIEWS, type ViewName } from "@/lib/scene/stage";
import { bearingVector, sunState, SIM_YEAR } from "@/lib/scene/sun";
import { estimateEnergy, PROFILE_HOURS } from "@/lib/energy/model";
import { ucFor } from "@/lib/energy/losschain";
import { panelSkyShade } from "@/lib/scene/shading";
import { traceYear } from "@/lib/scene/yearshade";
import { typicalSeries } from "@/lib/engineering/typical";
import { measureLayout, panelHeights } from "@/lib/scene/layout";
import { computeShadeArea } from "@/lib/scene/shade-area";
import { serializePanels, wpFromName } from "@/lib/scene/panels";
import { istDate } from "@/lib/time";
import type { ProcessingInput, ProcessingOutput } from "./types";

const W = 1600, H = 1000;

/** Lets the page (or the worker's message loop) breathe between heavy steps. */
const breathe = () => new Promise((r) => setTimeout(r, 0));

async function capture(canvas: HTMLCanvasElement | OffscreenCanvas): Promise<string> {
  if ("toDataURL" in canvas) return canvas.toDataURL("image/jpeg", 0.86);
  const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.86 });
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result as string);
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(blob);
  });
}

export async function runProcessing(p: ProcessingInput, say: (m: string) => void = () => {}, opts: { canvas?: OffscreenCanvas } = {}): Promise<ProcessingOutput> {
  const log: string[] = [];
  const note = async (m: string) => { log.push(`${new Date().toISOString()} ${m}`); say(m); await breathe(); };

  await note(`Loading the ${p.format} model`);
  // how much has come down, so a slow line or a stuck file shows (and the page knows it is still alive)
  let shown = 0;
  const mb = (n: number) => (n / 1048576).toFixed(n < 10485760 ? 1 : 0);
  const root = await loadModel(p.modelUrl, p.format, (f, loaded, total) => {
    const now = Date.now();
    if (now - shown < 700 && f < 1) return;
    shown = now;
    say(f >= 1 ? `Downloaded ${mb(total)} MB — opening the model (a big model takes a minute)` : `Loading the ${p.format} model — ${mb(loaded)} of ${mb(total)} MB`);
  });
  await note(`Model opened`);
  let glb: ArrayBuffer | undefined;
  if (p.format !== "GLB") {
    await note("Converting COLLADA to GLB");
    glb = (await new GLTFExporter().parseAsync(root, { binary: true })) as ArrayBuffer;
  }
  await note("Finding the solar panels");
  const stage = new DesignStage(root, { lat: p.lat, lng: p.lng, northOffsetDeg: p.northOffsetDeg, shadowMapSize: 4096, tags: p.tags });
  // Each panel's rating: its own tag, else the project default.
  stage.panels.forEach((x) => {
    if (!x.wp) x.wp = wpFromName(x.name) ?? p.defaultWp ?? undefined; // "Solar Panel 615Wp#3" → 615
  });
  const knownWp = stage.panels.length > 0 && stage.panels.every((x) => !!x.wp);
  const totalWp = knownWp ? stage.panels.reduce((sum, x) => sum + (x.wp ?? 0), 0) : null;
  await note(`Panels: ${stage.panels.length}${p.tags?.length ? " (tagged by designer)" : " (auto-detected)"}${totalWp ? `, ${totalWp / 1000} kWp` : ""}`);

  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, ...(opts.canvas ? { canvas: opts.canvas } : {}) });
  try {
    renderer.setPixelRatio(1);
    renderer.setSize(W, H, false);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.outputColorSpace = THREE.SRGBColorSpace;

    const scene = new THREE.Scene();
    scene.add(stage.group);
    const camera = new THREE.PerspectiveCamera(40, W / H, Math.max(0.05, stage.focusRadius / 300), Math.max(stage.radius * 50, stage.hasTerrain ? 3000 : 0));
    const north = new THREE.Vector3(...bearingVector(0, p.northOffsetDeg));
    const shot = async (view: ViewName) => {
      // close-up on the panels (with the roof around them), not the whole site / terrain
      camera.position.copy(stage.viewPositionAt(view, camera.fov, W / H, stage.focus, stage.focusRadius));
      camera.up.copy(view === "top" ? north : new THREE.Vector3(0, 1, 0));
      camera.lookAt(stage.focus);
      scene.background = stage.skyColor();
      renderer.render(scene, camera);
      const url = await capture(renderer.domElement);
      await breathe();
      return url;
    };

    await note("Rendering report pictures");
    const snapshots: ProcessingOutput["snapshots"] = [];
    stage.setHighlight(false);
    stage.setTime(istDate(SIM_YEAR, 3, 20, 10.5));
    for (const v of ["se", "sw", "ne", "nw", "south", "east", "top"] as ViewName[]) {
      snapshots.push({ name: `view-${v}`, label: VIEWS[v].label, kind: "view", dataUrl: await shot(v) });
    }
    stage.setHighlight(true);
    for (const [season, month] of [["Summer (21 Jun)", 6], ["Winter (21 Dec)", 12]] as const) {
      for (const hour of [9, 12, 15]) {
        const r = stage.setTime(istDate(SIM_YEAR, month, 21, hour));
        const hh = hour === 12 ? "12 noon" : hour < 12 ? `${hour} AM` : `${hour - 12} PM`;
        snapshots.push({
          name: `shade-${month}-${hour}`, label: `${season}, ${hh}`, kind: "shading", month, hour,
          shadedPct: Math.round(r.areaShadedPct * 10) / 10, shadedPanels: r.shadedPanels, dataUrl: await shot("shading"),
        });
      }
    }
    await note("Calculating a year of shading");
    const summary = stage.engine.yearlySummary(p.lat, p.lng, p.northOffsetDeg);
    await note(`Year-average shading ${summary.annualPct}%`);
    await note("Measuring tilt, direction and structure height");
    const layout = measureLayout(stage.panels, stage.engine, p.northOffsetDeg);
    // each panel's height above the roof: tells panels on a tin shed (flush) from those on a raised structure,
    // and sets how well the panel is cooled (PVsyst Uc)
    const heights = panelHeights(stage.panels, stage.engine);
    await note("Measuring each panel's view of the sky (shade on sky light)");
    const skyShade = panelSkyShade(stage.engine);
    await note("Measuring the shade-free roof area");
    // shown when the design is opened; without it the viewer works it out itself, so it never stops the processing
    try {
      const area = await computeShadeArea({ engine: stage.engine, lat: p.lat, lng: p.lng, northOffsetDeg: p.northOffsetDeg, sliceMs: 40 });
      if (area) summary.shadeArea = area;
      await note(area?.kind === "area" ? `Shade-free roof area: ${area.surfaces.map((s) => `${s.type} ${s.totalM2} m² (100 %: ${s.classes[0].m2}, 75 %: ${s.classes[5].m2})`).join(", ")}` : "Shade-free roof area: no surface found under the panels");
    } catch (e) {
      await note(`Shade-free roof area skipped: ${(e as Error).message}`);
    }
    await note("Estimating generation for every month");
    await note("Following the shade over every cell of the panels");
    const traced = await traceYear(stage.engine, { lat: p.lat, lng: p.lng, northOffsetDeg: p.northOffsetDeg }, breathe);
    const geoms = stage.panels.map((x, i) => ({
      center: x.center.toArray(), tris: x.tris, normal: x.normal.toArray(), heightM: heights[i], wp: x.wp, skyShade: skyShade[x.index] ?? 0,
    }));
    // panels in a string share one current: a usual stringing until the electrical design is saved
    const elec = typicalSeries({ lat: p.lat, lng: p.lng, northOffsetDeg: p.northOffsetDeg, panels: geoms, shade: traced.shade, from: "traced", defaultWp: p.defaultWp, casters: traced.casters });
    // shade on each panel's bypass sections at every step, for the string-wise shading loss
    const bypass = stage.panels.map(() => new Array<string>(12 * PROFILE_HOURS.length).fill("000"));
    const energy = estimateEnergy({
      lat: p.lat, lng: p.lng, northOffsetDeg: p.northOffsetDeg,
      panels: stage.panels.map((x, i) => ({
        normal: [x.normal.x, x.normal.y, x.normal.z] as [number, number, number], weight: x.wp ?? 1,
        skyShade: skyShade[x.index] ?? 0, uc: ucFor(heights[i]),
      })),
      shadeAt: (month, hour) => {
        const r = stage.engine.panelShadingDetail(sunState(istDate(SIM_YEAR, month, 21, hour), p.lat, p.lng, p.northOffsetDeg).direction);
        const k = (month - 1) * PROFILE_HOURS.length + PROFILE_HOURS.indexOf(hour);
        r.codes.forEach((c, i) => { bypass[i][k] = c; });
        return stage.panels.map((_, i) => traced.shade.area(i, month - 1, PROFILE_HOURS.indexOf(hour)));
      },
      series: elec.series, shade: elec.shade,
    });
    const panelsFile = serializePanels(stage.panels);
    panelsFile.panels.forEach((x, i) => { x.bypass = bypass[i].join(""); x.heightM = heights[i]; x.skyShade = Math.round((skyShade[stage.panels[i].index] ?? 0) * 1e4) / 1e4; x.shade = traced.shade.encode(i); });
    panelsFile.shadeMoments = traced.shade.moments;
    const lost = energy.annual.noShade > 0 ? Math.round((1 - energy.annual.clean / energy.annual.noShade) * 1000) / 10 : 0;
    await note(`Shade costs ${lost}% of the units a year (usual stringing: ${elec.series.mppts.flat().map((x) => x.length).join(" + ") || "none"} panels in series)`);
    const skyAvg = skyShade.length ? skyShade.reduce((a, b) => a + b, 0) / skyShade.length : 0;
    await note(`About ${Math.round(energy.annual.clean)} kWh per kWp per year (P50, average year; poor year P90 ${Math.round(energy.annual.p90 ?? 0)}), PR ${energy.performanceRatio}, sky light shaded ${Math.round(skyAvg * 1000) / 10}%`);
    return { glb, snapshots, summary, energy, layout, totalWp, panelsFile, panelCount: stage.panels.length, bbox: { min: stage.bbox.min.toArray(), max: stage.bbox.max.toArray() }, log };
  } finally {
    renderer.dispose();
    renderer.forceContextLoss();
    stage.dispose();
  }
}
