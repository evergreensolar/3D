"use client";
// "Electrical" tab of the 3D viewer: equipment, single line diagram (tap for full screen) and earthing.
import { useEffect, useState } from "react";
import type { ElectricalView } from "@/lib/engineering/store";
import type { EnergyEstimate } from "@/lib/energy/model";
import { LossDiagram } from "@/components/viewer/GenerationPanel";
import { LossSummaryTable } from "@/components/viewer/LossSummary";
import { SldView } from "./Sld";
import { ConnectionView } from "./Connection";

/** `energy` / `kwp`: the final estimate the Generation tab and the report use, for the same loss figures here. */
export function ElectricalPanel({ e, energy, kwp }: { e: ElectricalView; energy?: EnergyEstimate | null; kwp?: number | null }) {
  const [full, setFull] = useState<false | "sld" | "conn">(false);
  useEffect(() => {
    if (!full) return;
    const k = (ev: KeyboardEvent) => ev.key === "Escape" && setFull(false);
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [full]);
  return (
    <div className="space-y-4">
      <dl className="divide-y divide-slate-100 rounded-2xl bg-canvas px-4 text-sm ring-1 ring-black/5">
        {e.rows.map((d) => (
          <div key={d.label} className="flex justify-between gap-4 py-2">
            <dt className="shrink-0 text-slate-500">{d.label}</dt>
            <dd className="text-right font-semibold text-ink">{d.value}</dd>
          </div>
        ))}
      </dl>

      {energy?.lossChain?.length ? (
        <div className="rounded-2xl bg-canvas p-4 ring-1 ring-black/5">
          <LossSummaryTable chain={energy.lossChain} p50={energy.annual.clean} kwp={kwp ?? null} />
          <details className="mt-2 text-xs">
            <summary className="cursor-pointer text-slate-600">Every step, from sunlight to units at the meter</summary>
            <LossDiagram chain={energy.lossChain} kwp={kwp ?? null} p50={energy.annual.clean} />
          </details>
        </div>
      ) : null}

      {e.connection && (
        <div>
          <div className="flex items-baseline justify-between">
            <h3 className="text-sm font-semibold text-ink">Connection diagram</h3>
            <button type="button" className="text-xs font-semibold text-brand-600 hover:underline" onClick={() => setFull("conn")}>Full screen</button>
          </div>
          <button type="button" onClick={() => setFull("conn")} className="mt-2 block w-full overflow-hidden rounded-2xl bg-white ring-1 ring-black/5 transition hover:ring-brand-200" aria-label="Open the connection diagram full screen">
            <ConnectionView dia={e.connection} className="block w-full" />
          </button>
          <p className="mt-1.5 text-[11px] text-slate-500">Panels → DCDB → inverter → ACDB → generation meter → MCB → busbar → main switch → net meter → grid.</p>
        </div>
      )}

      <div>
        <div className="flex items-baseline justify-between">
          <h3 className="text-sm font-semibold text-ink">Single line diagram</h3>
          <button type="button" className="text-xs font-semibold text-brand-600 hover:underline" onClick={() => setFull("sld")}>Full screen</button>
        </div>
        <button type="button" onClick={() => setFull("sld")} className="mt-2 block w-full overflow-hidden rounded-2xl bg-white ring-1 ring-black/5 transition hover:ring-brand-200" aria-label="Open the single line diagram full screen">
          <SldView sld={e.sld} className="block w-full" />
        </button>
        <p className="mt-1.5 text-[11px] text-slate-500">How the panels connect to the inverter, the safety switches and the grid.</p>
      </div>

      <div>
        <h3 className="text-sm font-semibold text-ink">Earthing — where each part is earthed</h3>
        <ul className="mt-2 space-y-2">
          {e.earthing.map((x, i) => (
            <li key={x.pit} className="rounded-2xl bg-canvas p-3 ring-1 ring-black/5">
              <div className="flex items-center gap-2">
                <span className={`grid h-6 w-6 place-items-center rounded-full text-[10px] font-bold text-white ${i === 2 ? "bg-violet-600" : "bg-money-500"}`}>E{i + 1}</span>
                <span className="text-sm font-semibold text-ink">{x.pit.replace(/^E\d · /, "")}</span>
              </div>
              <ul className="mt-1.5 space-y-0.5 pl-8 text-xs text-slate-600">{x.connects.map((c) => <li key={c}>• {c}</li>)}</ul>
            </li>
          ))}
        </ul>
      </div>

      {full && (
        <div className="fixed inset-0 z-[80] flex flex-col bg-slate-900/70 p-3 backdrop-blur-sm sm:p-6" role="dialog" aria-modal="true" onClick={() => setFull(false)}>
          <div className="mx-auto flex w-full max-w-7xl items-center justify-between pb-2 text-white">
            <span className="text-sm font-semibold">{full === "conn" ? "Connection diagram" : "Single line diagram"}</span>
            <button type="button" className="rounded-full bg-white/15 px-3 py-1.5 text-xs font-semibold hover:bg-white/25" onClick={() => setFull(false)}>Close</button>
          </div>
          <div className="mx-auto min-h-0 w-full max-w-7xl flex-1 overflow-auto rounded-2xl bg-white p-2" onClick={(ev) => ev.stopPropagation()}>
            {full === "conn" && e.connection ? <ConnectionView dia={e.connection} className="block h-auto w-full min-w-[980px]" /> : <SldView sld={e.sld} className="block h-auto w-full min-w-[980px]" />}
          </div>
        </div>
      )}
    </div>
  );
}
