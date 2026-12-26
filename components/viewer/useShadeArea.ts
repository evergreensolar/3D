"use client";
// The shade-free area for the viewer: kept with the design since it was processed or, for older designs (also approved,
// locked ones), worked out here from the 3D that is open anyway: same code, same figures. Nothing is written back.
import { useEffect, useMemo, useState } from "react";
import type { ShadingEngine } from "@/lib/scene/shading";
import { storedShadeArea, type ShadeArea, type SurfaceHeight } from "@/lib/scene/shade-area-result";

/** "none": no roof could be found for sure (or still being looked for), so nothing is shown. */
export type ShadeAreaState = { state: "none" } | { state: "working" } | { state: "ready"; area: ShadeArea };
const NONE: ShadeAreaState = { state: "none" };
/** The heights it is measured at, for the heat map: null = no roof for sure, undefined = not known yet. */
export type ShadeAreaHeights = SurfaceHeight[] | null | undefined;

export function useShadeArea(o: { summary: { shadeArea?: unknown } | null; engine: ShadingEngine | null; lat: number; lng: number; northOffsetDeg: number }): ShadeAreaState & { heights: ShadeAreaHeights } {
  const { engine, lat, lng, northOffsetDeg } = o;
  const kept = useMemo(() => storedShadeArea(o.summary), [o.summary]);
  const [made, setMade] = useState<{ engine: ShadingEngine; is: ShadeAreaState; heights?: ShadeAreaHeights } | null>(null);
  const needed = !kept && !!engine;
  useEffect(() => {
    if (!needed || !engine) return;
    let off = false;
    let heights: ShadeAreaHeights;
    const say = (is: ShadeAreaState) => { if (!off) setMade({ engine, is, heights }); };
    // the 3D is drawn first; then 16 ms at a time, so sliders and the camera stay smooth
    const timer = setTimeout(async () => {
      try {
        const { computeShadeArea } = await import("@/lib/scene/shade-area");
        const r = await computeShadeArea({ engine, lat, lng, northOffsetDeg, sliceMs: 16, cancelled: () => off, onFound: () => say({ state: "working" }), onHeights: (h) => { heights = h; if (h) say({ state: "working" }); } });
        say(r?.kind === "area" ? { state: "ready", area: r } : NONE);
      } catch (e) {
        console.error("[shade area]", e);
        heights ??= null;
        say(NONE);
      }
    }, 250);
    return () => { off = true; clearTimeout(timer); };
  }, [needed, engine, lat, lng, northOffsetDeg]);

  return useMemo(() => {
    if (kept) return kept.kind === "area" ? { state: "ready" as const, area: kept, heights: kept.surfaces } : { ...NONE, heights: null };
    return made && made.engine === engine ? { ...made.is, heights: made.heights } : { ...NONE, heights: undefined };
  }, [kept, made, engine]);
}
