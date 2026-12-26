"use client";
// The shade-free area for the viewer: kept with the design since it was processed or, for older designs (also approved,
// locked ones), worked out here from the 3D that is open anyway: same code, same figures. Nothing is written back.
import { useEffect, useMemo, useState } from "react";
import type { ShadingEngine } from "@/lib/scene/shading";
import { storedShadeArea, type ShadeArea } from "@/lib/scene/shade-area-result";

/** "none": no roof could be found for sure (or still being looked for), so nothing is shown. */
export type ShadeAreaState = { state: "none" } | { state: "working" } | { state: "ready"; area: ShadeArea };
const NONE: ShadeAreaState = { state: "none" };

export function useShadeArea(o: { summary: { shadeArea?: unknown } | null; engine: ShadingEngine | null; lat: number; lng: number; northOffsetDeg: number }): ShadeAreaState {
  const { engine, lat, lng, northOffsetDeg } = o;
  const kept = useMemo(() => storedShadeArea(o.summary), [o.summary]);
  const [made, setMade] = useState<{ engine: ShadingEngine; is: ShadeAreaState } | null>(null);
  const needed = !kept && !!engine;
  useEffect(() => {
    if (!needed || !engine) return;
    let off = false;
    const say = (is: ShadeAreaState) => { if (!off) setMade({ engine, is }); };
    // the 3D is drawn first; then 16 ms at a time, so sliders and the camera stay smooth
    const timer = setTimeout(async () => {
      try {
        const { computeShadeArea } = await import("@/lib/scene/shade-area");
        const r = await computeShadeArea({ engine, lat, lng, northOffsetDeg, sliceMs: 16, cancelled: () => off, onFound: () => say({ state: "working" }) });
        say(r?.kind === "area" ? { state: "ready", area: r } : NONE);
      } catch (e) {
        console.error("[shade area]", e);
        say(NONE);
      }
    }, 250);
    return () => { off = true; clearTimeout(timer); };
  }, [needed, engine, lat, lng, northOffsetDeg]);

  return useMemo<ShadeAreaState>(() => {
    if (kept) return kept.kind === "area" ? { state: "ready", area: kept } : NONE;
    return made && made.engine === engine ? made.is : NONE;
  }, [kept, made, engine]);
}
