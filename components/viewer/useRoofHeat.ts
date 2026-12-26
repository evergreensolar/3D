"use client";
// The year's shade heat map of the open design (lib/scene/roofheat.ts), worked out in this browser the first time it
// is switched on and kept while the design is open.
import { useEffect, useState } from "react";
import type { ShadingEngine } from "@/lib/scene/shading";
import { buildRoofHeat, type RoofHeat } from "@/lib/scene/roofheat";

const done = new WeakMap<ShadingEngine, RoofHeat | "none">();

export type RoofHeatState = { state: "off" | "busy" | "none" | "failed"; heat: null } | { state: "ready"; heat: RoofHeat };

export function useRoofHeat(o: { on: boolean; engine: ShadingEngine | null; lat: number; lng: number; northOffsetDeg: number; lite: boolean }): RoofHeatState {
  const { on, engine, lat, lng, northOffsetDeg, lite } = o;
  const [s, setS] = useState<RoofHeatState>({ state: "off", heat: null });
  useEffect(() => {
    if (!on || !engine) { setS({ state: "off", heat: null }); return; }
    const put = (h: RoofHeat | "none") => setS(h === "none" ? { state: "none", heat: null } : { state: "ready", heat: h });
    const had = done.get(engine);
    if (had) { put(had); return; }
    let stop = false;
    setS({ state: "busy", heat: null });
    const small = lite || /Mobi|Android/i.test(navigator.userAgent);
    // after the button has been drawn as pressed
    const t = setTimeout(() => {
      buildRoofHeat({ engine, lat, lng, northOffsetDeg, maxCells: small ? 2500 : 6000, cancelled: () => stop })
        .then((h) => { if (stop) return; const r = h ?? "none"; done.set(engine, r); put(r); })
        .catch((e) => { console.error("Heat map:", e); if (!stop) setS({ state: "failed", heat: null }); });
    }, 60);
    return () => { stop = true; clearTimeout(t); };
  }, [on, engine, lat, lng, northOffsetDeg, lite]);
  return s;
}
