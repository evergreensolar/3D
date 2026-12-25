"use client";
// One tile per project, coloured by stage (strength = system size). Click a tile for its detail card.
import Link from "next/link";
import { useState } from "react";
import { Icon } from "@/components/ui/Icon";

export interface HeatTile { id: string; code: string; name: string; kwp: number | null; stage: string; stageLabel: string; tone: string; designer: string; updated: string; address: string; comments: number }
const HEX: Record<string, string> = { neutral: "#94a3b8", energy: "#3b82f6", alert: "#f43f5e", meet: "#8b5cf6", navy: "var(--chart-navy, #0f1e45)", money: "#16a34a" };

export function ProjectHeatmap({ tiles, legend }: { tiles: HeatTile[]; legend: { label: string; tone: string; n: number }[] }) {
  const [sel, setSel] = useState<string | null>(tiles[0]?.id ?? null);
  const max = Math.max(1, ...tiles.map((t) => t.kwp ?? 0));
  const cur = tiles.find((t) => t.id === sel);
  return (
    <div className="grid grid-cols-1 gap-5 md:grid-cols-[minmax(0,1fr)_280px]">
      <div>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(40px,1fr))] gap-1.5">
          {tiles.map((t, i) => {
            const a = 0.35 + 0.65 * ((t.kwp ?? max * 0.3) / max);
            return (
              <button key={t.id} type="button" onClick={() => setSel(t.id)} title={`${t.name} · ${t.stageLabel}`} aria-label={`${t.name}, ${t.stageLabel}`} aria-pressed={sel === t.id}
                className={`pop-in aspect-square rounded-lg transition-transform duration-300 hover:scale-110 ${sel === t.id ? "ring-2 ring-ink ring-offset-2" : ""}`}
                style={{ ["--i" as string]: Math.min(i, 60), background: HEX[t.tone], opacity: a }} />
            );
          })}
        </div>
        <div className="mt-4 flex flex-wrap gap-x-4 gap-y-2">
          {legend.map((l) => <span key={l.label} className="inline-flex items-center gap-1.5 text-xs text-muted"><i className="h-2.5 w-2.5 rounded-[4px]" style={{ background: HEX[l.tone] }} />{l.label} <b className="num text-ink">{l.n}</b></span>)}
          <span className="text-xs text-muted">· darker = bigger system</span>
        </div>
      </div>
      {cur && (
        <div key={cur.id} className="tip-in rounded-3xl bg-canvas p-5 ring-1 ring-black/5">
          <div className="flex items-center gap-2"><i className="h-2 w-2 rounded-full" style={{ background: HEX[cur.tone] }} /><span className="text-xs font-semibold text-muted">{cur.stageLabel}</span></div>
          <div className="mt-2 text-lg leading-tight font-bold text-ink">{cur.name}</div>
          <div className="text-xs text-muted">{cur.code}</div>
          <div className="num mt-3 text-3xl font-bold text-ink">{cur.kwp ?? <span className="text-base text-muted">Size pending</span>}{cur.kwp ? <span className="ml-1 text-xs font-semibold text-muted">kWp</span> : null}</div>
          <p className="mt-2 line-clamp-2 text-xs text-muted">{cur.address}</p>
          <div className="mt-3 text-xs text-muted">{cur.designer} · {cur.updated}{cur.comments ? ` · ${cur.comments} open comment${cur.comments > 1 ? "s" : ""}` : ""}</div>
          <Link href={`/team/projects/${cur.id}`} className="btn-primary mt-4 w-full">Open project <Icon name="arrow" className="h-4 w-4" /></Link>
        </div>
      )}
    </div>
  );
}
