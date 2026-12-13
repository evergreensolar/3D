"use client";
// Loads the 3D site model in the browser only (three.js needs a canvas).
import dynamic from "next/dynamic";
import type { SiteModelData } from "./SiteModel3D";

const SiteModel3D = dynamic(() => import("./SiteModel3D"), {
  ssr: false,
  loading: () => (
    <div className="grid h-full place-items-center text-xs font-semibold text-white/60">
      <span className="animate-pulse">Building the 3D model…</span>
    </div>
  ),
});

export function SiteModel({ data }: { data: SiteModelData }) {
  return <SiteModel3D data={data} />;
}
