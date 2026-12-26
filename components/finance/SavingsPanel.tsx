// Bill savings of the system: bill before/after, savings a month/year/over the life, share of use covered,
// month-by-month bars and the CO2 avoided. Shared by the team page, the 3D viewer tab and the customer link.
import type { FinanceResult } from "@/lib/finance/model";
import { inr, inrShort, LOST_TO, lostUnits } from "@/lib/finance/model";
import { MONTHS } from "@/lib/time";

export function SavingsPanel({ r, tariff, compact = false }: { r: FinanceResult; tariff: number; compact?: boolean }) {
  const maxM = Math.max(1, ...r.months.map((m) => Math.max(m.generation, m.use ?? 0)));
  const tiles: [string, string, string][] = [
    ["Saving a month", inr(r.monthlySaving), "first year, average"],
    ["Saving a year", inr(r.firstYearSaving), `at ₹${tariff}/unit today`],
    [`Saving in ${r.years.length} years`, inrShort(r.totalSaving), "with tariff rise"],
    r.offsetPct !== null ? ["Use covered by solar", `${Math.min(999, r.offsetPct)}%`, `${(r.coveredUnits ?? r.firstYearUnits).toLocaleString("en-IN")} units a year`] : ["Units a year", r.firstYearUnits.toLocaleString("en-IN"), "from solar"],
  ];
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2">
        {tiles.map(([k, v, c], i) => (
          <div key={k} className={`rounded-2xl p-3 ring-1 ring-black/5 ${i === 0 ? "bg-money-50" : "bg-canvas"}`}>
            <div className="text-[11px] text-muted">{k}</div>
            <div className="mt-0.5 text-lg font-bold tabular-nums text-ink">{v}</div>
            <div className="text-[10.5px] text-muted">{c}</div>
          </div>
        ))}
      </div>
      {lostUnits(r) > 0 && <p className="text-[11px] text-muted">Of {r.firstYearUnits.toLocaleString("en-IN")} units made a year, about {lostUnits(r).toLocaleString("en-IN")} are lost {LOST_TO}; the savings leave them out.</p>}

      {r.billNow !== null && r.billAfter !== null && (
        <div className="rounded-2xl bg-canvas p-3 ring-1 ring-black/5">
          <div className="text-xs font-semibold text-ink">Monthly electricity bill (energy charge)</div>
          <div className="mt-2 space-y-1.5 text-xs">
            {([["Today", r.billNow, "bg-slate-400"], ["With solar", Math.max(0, r.billAfter), "bg-money-500"]] as [string, number, string][]).map(([k, v, c]) => (
              <div key={k} className="flex items-center gap-2">
                <span className="w-20 shrink-0 text-muted">{k}</span>
                <span className="h-3 flex-1"><span className={`block h-full rounded-full ${c}`} style={{ width: `${Math.max(2, Math.min(100, (v / Math.max(1, r.billNow!)) * 100)).toFixed(2)}%` }} /></span>
                <span className="w-16 shrink-0 text-right font-semibold tabular-nums text-ink">{inr(v)}</span>
              </div>
            ))}
          </div>
          {r.surplusUnits > 0 && <p className="mt-2 text-[11px] text-muted">About {r.surplusUnits.toLocaleString("en-IN")} extra units a year go to the grid (net metering credit).</p>}
          {r.billAfter < 0 && <p className="mt-1 text-[11px] text-muted">The extra units earn about {inr(-r.billAfter)} a month.</p>}
        </div>
      )}

      {!compact && (
        <div className="rounded-2xl bg-canvas p-3 ring-1 ring-black/5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-ink">Units by month</span>
            <span className="flex gap-3 text-[11px] text-muted">
              <span className="flex items-center gap-1"><i className="h-2 w-2 rounded-sm bg-sun-500" />Solar</span>
              {r.months[0]?.use ? <span className="flex items-center gap-1"><i className="h-2 w-2 rounded-sm bg-slate-400" />Use</span> : null}
            </span>
          </div>
          <div className="mt-2 flex h-28 items-end gap-1">
            {r.months.map((m) => (
              <div key={m.month} className="flex flex-1 flex-col items-center gap-1" title={`${MONTHS[m.month - 1]}: ${m.generation} units solar${m.use ? `, ${m.use} used` : ""} · save ${inr(m.saving)}`}>
                <div className="flex h-24 w-full items-end justify-center gap-px">
                  <span className="w-1/2 rounded-t bg-sun-500" style={{ height: `${((m.generation / maxM) * 100).toFixed(2)}%` }} />
                  {m.use ? <span className="w-1/2 rounded-t bg-slate-300" style={{ height: `${((m.use / maxM) * 100).toFixed(2)}%` }} /> : null}
                </div>
                <span className="text-[9px] text-muted">{MONTHS[m.month - 1].slice(0, 1)}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="grid grid-cols-3 gap-2 text-center">
        {([["CO₂ saved", `${r.co2TonnesYear} t`, "a year"], ["Like planting", r.treesEquivalent.toLocaleString("en-IN"), "trees"], ["Coal not burnt", `${r.coalTonnesLife} t`, `in ${r.years.length} years`]] as [string, string, string][]).map(([k, v, c]) => (
          <div key={k} className="rounded-xl bg-energy-50 py-2">
            <div className="text-[10.5px] text-muted">{k}</div>
            <div className="text-sm font-bold tabular-nums text-ink">{v}</div>
            <div className="text-[10px] text-muted">{c}</div>
          </div>
        ))}
      </div>

      {!compact && (
        <p className="text-[11px] text-muted">
          Without solar you would pay about <b className="text-ink">{inrShort(r.billWithoutTotal)}</b> for this electricity over {r.years.length} years.
          Figures use today&apos;s tariff rising each year and the expected generation with regular cleaning; actual savings depend on your bill, fixed charges and weather.
        </p>
      )}
    </div>
  );
}
