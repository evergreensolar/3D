"use client";
// "Battery & backup" card of the electrical-design editor (hybrid / off-grid designs only): the battery from the
// Library, modules in series × parallel (auto-sized for the backup need), how it is used, the backup need and power
// cuts, the site's consumption, the battery cable; live backup hours, results, battery checks and a typical-day
// state-of-charge chart. Everything is worked out by lib/engineering/battery.ts through evaluate() — nothing here.
import { useMemo, useState } from "react";
import { backupNeedKwh, sizeBank, suggestBattery } from "@/lib/engineering/battery";
import { batteryFits } from "@/lib/engineering/battery-pick";
import { BATTERY_CHEM_LABEL, takesBattery, type BatteryResult, type BatterySpec, type BatteryStrategy, type CutTime, type DesignBackup, type DesignBattery, type EngineeringDesign, type EngineeringResult } from "@/lib/engineering/types";
import { SearchSelect } from "@/components/ui/SearchSelect";
import { Segmented } from "@/components/ui/Segmented";
import { CardHead, Chip } from "@/components/ui/kit";
import { Num } from "./NumInput";

interface Row { id: string; make: string; model: string; spec: BatterySpec }
type Update = (fn: (x: EngineeringDesign) => EngineeringDesign) => void;

const f1 = (x: number) => (Math.round(x * 10) / 10).toFixed(1);
const f2 = (x: number) => x.toFixed(2);
const n0 = (x: number) => Math.round(x).toLocaleString("en-IN");
const DOT = { ok: "bg-money-500", warn: "bg-sun-500", fail: "bg-alert-500" } as const;
const STRATEGIES: { value: BatteryStrategy; label: string; hint: string }[] = [
  { value: "BACKUP", label: "Keep a reserve for power cuts", hint: "Daily use stops at the reserve; the rest waits for a cut. Best where the power goes often." },
  { value: "SELF_USE", label: "Use it every day (self-use)", hint: "Stores the day's surplus for the evening, down to the daily floor." },
  { value: "TOU", label: "Evening only (time of use)", hint: "Discharges only in the chosen hours, e.g. the costly evening tariff." },
];
const CUTS: [CutTime, string][] = [["MORNING", "Morning 6–10"], ["DAY", "Daytime 10–4"], ["EVENING", "Evening 5–10"], ["NIGHT", "Night 10–6"]];
const SOURCE: Record<BatteryResult["load"]["source"], string> = { design: "entered here", survey: "from the site survey", finance: "from the savings inputs", "pv-equal": "not known: assumed equal to the PV output" };

export function BatteryCard({ d, r, update, ro, batteries, surveyRunM }: {
  d: EngineeringDesign; r: EngineeringResult; update: Update; ro: boolean; batteries: Row[];
  /** Battery-to-inverter distance from the survey (m). */
  surveyRunM?: number | null;
}) {
  const bat = d.battery, b = r.battery, inv = d.inverter;
  const backup = d.backup;
  const offGrid = d.systemType === "OFF_GRID";
  const setBat = (fn: (x: DesignBattery) => DesignBattery) => update((x) => (x.battery ? { ...x, battery: fn(x.battery) } : x));
  const setBackup = (v: Partial<DesignBackup>) => update((x) => ({ ...x, backup: { ...(x.backup ?? { criticalKw: 1, hours: 4 }), ...v } }));
  const pick = (id: string) => {
    const row = batteries.find((x) => x.id === id);
    if (!row) return;
    update((x) => {
      const need = x.backup ?? { criticalKw: 1, hours: 4 };
      const fresh = suggestBattery({ ...row.spec, id: row.id }, x.inverter, need, { strategy: x.battery?.strategy, runM: x.battery?.runM ?? surveyRunM ?? 2 });
      // a new battery: sized afresh; the way it is used, the run and the room stay
      return { ...x, battery: { ...fresh, ...(x.battery ? { tempC: x.battery.tempC, gridChargeToReserve: x.battery.gridChargeToReserve, touWindow: x.battery.touWindow } : {}) } };
    });
  };
  const autoSize = () => update((x) => {
    if (!x.battery) return x;
    const z = sizeBank(x.battery.spec, x.inverter, x.backup ?? { criticalKw: 1, hours: 4 }, { socMaxPct: x.battery.socMaxPct, socMinPct: x.battery.socMinPct });
    return { ...x, battery: { ...x.battery, series: z.series, parallel: z.parallel } };
  });
  const makes = [...new Set(batteries.map((x) => x.make))];
  const options = makes.flatMap((mk) => batteries.filter((x) => x.make === mk).map((x) => ({
    value: x.id, group: mk, label: `${x.spec.kwh} kWh · ${x.model}`,
    hint: `${BATTERY_CHEM_LABEL[x.spec.chem]} · ${x.spec.nomV} V ${x.spec.ah} Ah · ${x.spec.bus}${batteryFits(x.spec, inv) ? "" : " · does not suit this inverter"}${x.spec.source === "generic" ? " · typical values" : ""}`,
  })));
  const listKwh = backup?.criticalLoads?.length ? backupNeedKwh({ criticalKw: 0, hours: 0, criticalLoads: backup.criticalLoads }) : 0;
  const issues = b ? b.checks.filter((c) => c.level !== "ok") : [];
  const chip = b
    ? <Chip tone={b.backupHoursGuaranteed + 0.05 >= (backup?.hours ?? 0) ? "money" : "sun"}>{f1(b.backupHoursGuaranteed)} h backup</Chip>
    : <Chip tone="alert">No battery</Chip>;

  return (
    <section className="card p-5" data-battery-card>
      <CardHead icon="bolt" tone="money" title="Battery & backup" chip={chip}
        subtitle={offGrid ? "Off-grid: solar and battery carry the whole load" : "Hybrid: the battery keeps the critical loads running in a power cut"} />
      {!takesBattery(inv) && (
        <p className="mt-3 rounded-xl bg-alert-50 p-3 text-xs text-alert-600"><b>{inv.make} {inv.model} has no battery input.</b> Pick a hybrid inverter or a solar PCU in the Inverter card.</p>
      )}

      {/* battery and bank */}
      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_90px_90px]">
        <div>
          <label className="label" htmlFor="bat">Battery</label>
          <SearchSelect id="bat" value={bat?.id ?? ""} disabled={ro} onChange={pick} placeholder="Search make, model, kWh…"
            emptyLabel={bat ? `${bat.spec.make} ${bat.spec.model} (saved)` : batteries.length ? "Pick a battery" : "No batteries in the Library"} options={options} />
        </div>
        <div><label className="label" htmlFor="bser">In series</label><Num id="bser" value={bat?.series ?? 1} min={1} max={32} disabled={ro || !bat} onChange={(n) => setBat((x) => ({ ...x, series: Math.round(n) }))} /></div>
        <div><label className="label" htmlFor="bpar">In parallel</label><Num id="bpar" value={bat?.parallel ?? 1} min={1} max={16} disabled={ro || !bat} onChange={(n) => setBat((x) => ({ ...x, parallel: Math.round(n) }))} /></div>
      </div>
      {bat && b && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-muted">
          <span>{bat.series * bat.parallel} module{bat.series * bat.parallel === 1 ? "" : "s"} · {f2(b.nomKwh)} kWh · {f1(b.packV)} V ({f1(b.packVMin)}–{f1(b.packVMax)} V)</span>
          {(b.sizing.recommendedSeries !== bat.series || b.sizing.recommendedParallel !== bat.parallel) && (
            <span>· for the backup need: {b.sizing.recommendedSeries} × {b.sizing.recommendedParallel}</span>
          )}
          {!ro && <button type="button" className="font-semibold text-brand-600 underline" onClick={autoSize}>Auto-size</button>}
          {bat.spec.source === "generic" && <span className="rounded bg-sun-50 px-1.5 py-0.5 text-sun-600">Typical values: enter the maker&apos;s datasheet in the Library before quoting</span>}
        </div>
      )}

      {bat && (<>
        {/* how it is used */}
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="col-span-2">
            <label className="label" htmlFor="bstr">How the battery is used</label>
            <select id="bstr" className="input" value={bat.strategy} disabled={ro} onChange={(e) => setBat((x) => ({ ...x, strategy: e.target.value as BatteryStrategy }))}>
              {STRATEGIES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
            <p className="mt-0.5 text-[10.5px] text-muted">{STRATEGIES.find((s) => s.value === bat.strategy)?.hint}</p>
          </div>
          <div>
            <label className="label" htmlFor="bres">{bat.strategy === "BACKUP" ? "Reserve" : "Daily floor"}</label>
            <select id="bres" className="input" value={bat.reservePct == null ? "" : "set"} disabled={ro} onChange={(e) => setBat((x) => ({ ...x, reservePct: e.target.value ? Math.round(b?.reservePct ?? 50) : null }))}>
              <option value="">Auto · {b ? `${Math.round(b.reservePct)} %` : "–"}</option>
              <option value="set">Set by hand</option>
            </select>
          </div>
          {bat.reservePct != null ? (
            <div><label className="label" htmlFor="bresn">Kept (%)</label><Num id="bresn" value={bat.reservePct} min={0} max={100} suffix="%" disabled={ro} onChange={(n) => setBat((x) => ({ ...x, reservePct: n }))} /></div>
          ) : (
            <div><label className="label" htmlFor="btemp">Battery room</label><Num id="btemp" value={bat.tempC ?? 30} min={-10} max={60} suffix="°C" disabled={ro} onChange={(n) => setBat((x) => ({ ...x, tempC: n }))} /></div>
          )}
          {bat.strategy === "TOU" && (<>
            <div><label className="label" htmlFor="tou1">Discharge from</label><Num id="tou1" value={bat.touWindow?.[0] ?? 18} min={0} max={24} suffix="h" disabled={ro} onChange={(n) => setBat((x) => ({ ...x, touWindow: [n, x.touWindow?.[1] ?? 23] }))} /></div>
            <div><label className="label" htmlFor="tou2">until</label><Num id="tou2" value={bat.touWindow?.[1] ?? 23} min={0} max={24} suffix="h" disabled={ro} onChange={(n) => setBat((x) => ({ ...x, touWindow: [x.touWindow?.[0] ?? 18, n] }))} /></div>
          </>)}
          {bat.reservePct != null && (
            <div><label className="label" htmlFor="btemp2">Battery room</label><Num id="btemp2" value={bat.tempC ?? 30} min={-10} max={60} suffix="°C" disabled={ro} onChange={(n) => setBat((x) => ({ ...x, tempC: n }))} /></div>
          )}
          {!offGrid && inv.battery?.gridCharge && (
            <label className="col-span-2 flex items-center gap-2 self-end pb-2 text-xs text-ink">
              <input type="checkbox" checked={bat.gridChargeToReserve ?? bat.strategy === "BACKUP"} disabled={ro} onChange={(e) => setBat((x) => ({ ...x, gridChargeToReserve: e.target.checked }))} />
              Top the battery up from the grid to the {bat.strategy === "BACKUP" ? "reserve" : "floor"}
            </label>
          )}
        </div>
      </>)}

      {/* backup need and power cuts */}
      <div className="mt-4 rounded-2xl bg-slate-50 p-3">
        <div className="flex items-center justify-between text-xs"><span className="font-semibold text-ink">{offGrid ? "Essential load" : "What must run in a power cut"}</span>{b && <span className="text-muted">{f2(b.backup.needKwh)} kWh a cut{offGrid ? "" : ` · ${b.backup.cuts}`}</span>}</div>
        <div className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div><label className="label" htmlFor="ckw">Critical load</label><Num id="ckw" value={backup?.criticalKw ?? 1} min={0.05} max={500} step={0.1} suffix="kW" disabled={ro} onChange={(n) => setBackup({ criticalKw: n })} /></div>
          <div><label className="label" htmlFor="chr">For</label><Num id="chr" value={backup?.hours ?? 4} min={0.25} max={72} step={0.5} suffix="h" disabled={ro} onChange={(n) => setBackup({ hours: n })} /></div>
          {!offGrid && (<>
            <div><label className="label" htmlFor="cut1">Cuts a day</label><Num id="cut1" value={backup?.cutsPerDay ?? 1} min={0} max={24} disabled={ro} onChange={(n) => setBackup({ cutsPerDay: Math.round(n) })} /></div>
            <div><label className="label" htmlFor="cut2">Hours off a day</label><Num id="cut2" value={backup?.cutHoursPerDay ?? 1.5} min={0} max={24} step={0.5} suffix="h" disabled={ro} onChange={(n) => setBackup({ cutHoursPerDay: n })} /></div>
          </>)}
        </div>
        {!offGrid && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5" role="group" aria-label="When the power usually goes">
            <span className="text-[11px] text-muted">Usually:</span>
            {CUTS.map(([k, label]) => {
              const cur = backup?.cutTimes ?? ["EVENING"];
              const on = cur.includes(k);
              return <button key={k} type="button" disabled={ro} aria-pressed={on} onClick={() => setBackup({ cutTimes: on ? cur.filter((x) => x !== k) : [...cur, k] })}
                className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${on ? "bg-brand-600 text-white" : "bg-white text-ink ring-1 ring-slate-200"}`}>{label}</button>;
            })}
          </div>
        )}
        {backup?.criticalLoads?.length ? (
          <p className="mt-2 text-[11px] text-muted">
            Loads from the survey: {backup.criticalLoads.map((l) => `${l.qty > 1 ? `${l.qty} × ` : ""}${l.what} ${l.watts} W${l.hours ? ` ${l.hours} h` : ""}`).join(", ")} = {f2(listKwh)} kWh a cut (used instead of kW × hours).
            {!ro && <> <button type="button" className="font-semibold text-brand-600 underline" onClick={() => update((x) => { if (!x.backup) return x; const { criticalLoads: _c, ...rest } = x.backup; return { ...x, backup: rest }; })}>Use kW × hours instead</button></>}
          </p>
        ) : null}
        {!offGrid && b?.eps && (
          <div className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div><label className="label" htmlFor="epsm">Backup DB run</label><Num id="epsm" value={backup?.epsRunM ?? 5} min={1} max={300} suffix="m" disabled={ro} onChange={(n) => setBackup({ epsRunM: n })} /></div>
            <p className="col-span-1 self-end pb-2 text-[11px] text-muted sm:col-span-3">Backup output {b.eps.kw} kW · {b.eps.dev ?? "MCB"} {b.eps.mcbA} A · {b.eps.cable.spec.split(",")[0]}</p>
          </div>
        )}
      </div>

      {/* site consumption, export limit, battery cable */}
      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div>
          <label className="label" htmlFor="mu">Monthly units</label>
          <Num id="mu" value={d.load?.monthlyUnits ?? b?.load.monthlyUnits ?? 300} min={1} max={1_000_000} suffix="kWh" disabled={ro}
            onChange={(n) => update((x) => ({ ...x, load: { shape: x.load?.shape ?? "RESIDENTIAL", seasonal: x.load?.seasonal ?? true, monthlyUnits: n } }))} />
          {b && <p className={`mt-0.5 text-[10.5px] ${b.load.source === "pv-equal" ? "text-sun-600" : "text-muted"}`}>{SOURCE[b.load.source]}</p>}
        </div>
        <div>
          <label className="label" htmlFor="shape">Use pattern</label>
          <select id="shape" className="input" value={d.load?.shape ?? "RESIDENTIAL"} disabled={ro} onChange={(e) => update((x) => ({ ...x, load: { monthlyUnits: x.load?.monthlyUnits ?? null, seasonal: x.load?.seasonal ?? true, shape: e.target.value as "RESIDENTIAL" | "COMMERCIAL" } }))}>
            <option value="RESIDENTIAL">Home (evening peak)</option>
            <option value="COMMERCIAL">Shop / office (9–6)</option>
          </select>
          <label className="mt-1 flex items-center gap-1.5 text-[11px] text-muted">
            <input type="checkbox" checked={d.load?.seasonal ?? true} disabled={ro} onChange={(e) => update((x) => ({ ...x, load: { monthlyUnits: x.load?.monthlyUnits ?? null, shape: x.load?.shape ?? "RESIDENTIAL", seasonal: e.target.checked } }))} />
            More in summer
          </label>
        </div>
        {bat && (<>
          <div><label className="label" htmlFor="brun">Battery cable run</label><Num id="brun" value={bat.runM} min={0.5} max={100} step={0.5} suffix="m" disabled={ro} onChange={(n) => setBat((x) => ({ ...x, runM: n }))} /></div>
          <div>
            <label className="label" htmlFor="bmm">Battery cable</label>
            <select id="bmm" className="input" value={bat.mm2 ?? ""} disabled={ro} onChange={(e) => setBat((x) => ({ ...x, mm2: e.target.value ? Number(e.target.value) : null }))}>
              <option value="">Auto · {b?.cableOptions.auto ?? "–"} mm²</option>
              {(b?.cableOptions.options ?? []).map((o) => <option key={o.mm2} value={o.mm2}>{o.mm2} mm² · {o.amp} A · {o.dropPct.toFixed(2)} %{o.ok ? "" : " · too thin"}</option>)}
            </select>
          </div>
        </>)}
        {!offGrid && (
          <div>
            <label className="label" htmlFor="xlim">Export limit</label>
            <select id="xlim" className="input" value={d.exportLimitKw == null ? "" : "set"} disabled={ro} onChange={(e) => update((x) => { if (e.target.value) return { ...x, exportLimitKw: 0 }; const { exportLimitKw: _e, ...rest } = x; return rest; })}>
              <option value="">No limit</option>
              <option value="set">Limit export to…</option>
            </select>
          </div>
        )}
        {!offGrid && d.exportLimitKw != null && (
          <div><label className="label" htmlFor="xlimn">At most</label><Num id="xlimn" value={d.exportLimitKw} min={0} max={1000} step={0.5} suffix="kW" disabled={ro} onChange={(n) => update((x) => ({ ...x, exportLimitKw: n }))} /></div>
        )}
      </div>

      {/* results */}
      {b && bat && (<>
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4" data-battery-results>
          {([
            ["Battery", `${f2(b.nomKwh)} kWh`, `${f2(b.usableKwh)} kWh usable (${Math.round(b.socMinPct)}–${Math.round(b.socMaxPct)} %)`],
            [offGrid ? "Runs the essential load" : "Backup, guaranteed", `${f1(b.backupHoursGuaranteed)} h`, `${f1(b.backupHoursFull)} h from full · ${f1(b.backupHoursEol)} h at end of warranty`],
            [offGrid ? "Lowest charge" : bat.strategy === "BACKUP" ? "Reserve" : "Daily floor", `${Math.round(b.reservePct)} %`, offGrid ? "off-grid: no reserve, used down to here daily" : bat.strategy === "BACKUP" ? "kept for power cuts" : "lowest in daily use"],
            ["Charge / discharge", `${f1(b.chargeKw)} / ${f1(b.dischargeKw)} kW`, `${f2(b.cRateCharge)}C / ${f2(b.cRateDischarge)}C`],
            ...(b.sim ? [
              ["Solar used on site", `${Math.round(b.sim.annual.selfConsumptionPct)} %`, `${Math.round(b.sim.noBattery.selfConsumptionPct)} % without the battery`],
              ["Load met by solar", `${Math.round(b.sim.annual.solarFractionPct)} %`, `${Math.round(b.sim.noBattery.solarFractionPct)} % without the battery`],
              [offGrid ? "Load not met" : "Bought from the grid", offGrid ? `${n0(b.sim.annual.unservedKwh)} units` : `${n0(b.sim.annual.importKwh)} units`, offGrid ? "a year" : `${n0(b.sim.noBattery.importKwh)} without the battery, a year`],
            ] : []),
            ["Battery life", `${f1(b.life.years)} years`, b.life.limitedBy === "calendar" ? `limited by age at ${bat.tempC ?? 30} °C` : `${Math.round(b.life.efcPerYear)} full cycles a year`],
          ] as [string, string, string][]).map(([k, v, sub]) => (
            <div key={k} className="rounded-xl bg-slate-50 p-3"><div className="text-[11px] text-muted">{k}</div><div className="num text-lg font-bold text-ink">{v}</div><div className="text-[11px] text-muted">{sub}</div></div>
          ))}
        </div>
        <p className="mt-2 text-[11px] text-muted">Sizing: {b.sizing.formula}. AC → battery → AC {Math.round(b.eff.acToAcPct)} %.</p>
        {b.sim ? <SocChart r={b} /> : <p className="mt-3 rounded-xl bg-slate-50 p-3 text-xs text-muted">Run the energy estimate to see the battery&apos;s day, self-use and solar share.</p>}
        <div className="mt-4">
          <div className="flex items-center justify-between"><h3 className="text-sm font-semibold text-ink">Battery checks</h3><span className="text-xs text-muted">{issues.filter((c) => c.level === "fail").length} fail · {issues.filter((c) => c.level === "warn").length} note · {b.checks.length - issues.length} pass</span></div>
          <ul className="mt-2 space-y-2">
            {[...issues, ...b.checks.filter((c) => c.level === "ok")].map((c, i) => (
              <li key={i} className="flex gap-2.5">
                <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${DOT[c.level]}`} />
                <div className="min-w-0"><div className="text-[13px] font-semibold text-ink">{c.title.replace(/^Battery: /, "")}</div><div className="text-xs text-muted">{c.detail}</div></div>
              </li>
            ))}
          </ul>
        </div>
      </>)}
    </section>
  );
}

// ------------------------------------------------------------------ typical-day state of charge

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const hhmm = (slot: number) => `${String(Math.floor(slot / 2)).padStart(2, "0")}:${slot % 2 ? "30" : "00"}`;

/** One month's typical day: state of charge every half hour, power cuts shaded, the max / reserve / min lines. */
export function SocChart({ r }: { r: BatteryResult }) {
  const sim = r.sim!;
  const [m, setM] = useState(11); // December: the hardest month for solar refill
  const [hover, setHover] = useState<number | null>(null);
  const soc = sim.months[m]?.socDay ?? [];
  const W = 560, H = 190, L = 34, R = 92, T = 10, B = 24;
  const pw = W - L - R, ph = H - T - B;
  const x = (slot: number) => L + (slot / 48) * pw;
  const y = (pct: number) => T + (1 - pct / 100) * ph;
  const path = useMemo(() => soc.map((v, i) => `${i ? "L" : "M"}${x(i + 0.5).toFixed(1)},${y(v).toFixed(1)}`).join(""), [soc]); // eslint-disable-line react-hooks/exhaustive-deps
  const cuts = useMemo(() => {
    const out: [number, number][] = [];
    const set = new Set(sim.outageSlots);
    for (let s = 0; s < 48; s++) if (set.has(s) && !set.has(s - 1)) { let e = s; while (set.has(e + 1)) e++; out.push([s, e + 1]); }
    return out;
  }, [sim.outageSlots]);
  const refs: { pct: number; label: string; color: string }[] = [
    { pct: sim.socMaxPct, label: `Full ${Math.round(sim.socMaxPct)} %`, color: "var(--color-money-600)" },
    { pct: sim.floorPct, label: `${r.strategy === "BACKUP" ? "Reserve" : "Floor"} ${Math.round(sim.floorPct)} %`, color: "var(--color-sun-600)" },
    { pct: sim.socMinPct, label: `Lowest ${Math.round(sim.socMinPct)} %`, color: "var(--color-alert-600)" },
  ];
  // keep the three labels apart when the lines are close
  const labelY = refs.map((f) => y(f.pct));
  for (let i = 1; i < labelY.length; i++) if (labelY[i] - labelY[i - 1] < 12) labelY[i] = labelY[i - 1] + 12;
  const mo = sim.months[m];
  return (
    <div className="mt-4 rounded-2xl bg-white p-3 ring-1 ring-slate-100" data-soc-chart>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-semibold text-ink">Battery through a typical {MONTHS[m]} day</div>
        <Segmented ariaLabel="Month" tone="brand" wrap size="custom" value={m} onChange={setM}
          trackClassName="gap-0.5" itemClassName="rounded px-1.5 py-0.5 text-[10.5px]"
          options={MONTHS.map((name, i) => ({ value: i, label: name[0], ariaLabel: name, title: name }))} />
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="mt-2 block w-full" role="img"
        aria-label={`State of charge on a typical ${MONTHS[m]} day: from ${Math.round(Math.min(...soc))} % to ${Math.round(Math.max(...soc))} %`}
        onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          const px = ((e.clientX - box.left) / box.width) * W;
          const s = Math.floor(((px - L) / pw) * 48);
          setHover(s >= 0 && s < 48 ? s : null);
        }}>
        {cuts.map(([a, b2]) => (
          <g key={a}>
            <rect x={x(a)} y={T} width={x(b2) - x(a)} height={ph} fill="var(--color-brand-100)" opacity={0.7} />
            <text x={(x(a) + x(b2)) / 2} y={T + 10} textAnchor="middle" fontSize={9} fill="var(--color-muted)">power cut</text>
          </g>
        ))}
        {[0, 50, 100].map((v) => (
          <g key={v}>
            <line x1={L} x2={L + pw} y1={y(v)} y2={y(v)} stroke="var(--chart-grid, #e2e8f0)" strokeWidth={1} />
            <text x={L - 4} y={y(v) + 3} textAnchor="end" fontSize={9} fill="var(--color-muted)">{v} %</text>
          </g>
        ))}
        {[0, 6, 12, 18, 24].map((h) => (
          <text key={h} x={x(h * 2)} y={H - 8} textAnchor="middle" fontSize={9} fill="var(--color-muted)">{String(h).padStart(2, "0")}:00</text>
        ))}
        {refs.map((f, i) => (
          <g key={f.label}>
            <line x1={L} x2={L + pw} y1={y(f.pct)} y2={y(f.pct)} stroke={f.color} strokeWidth={1} strokeDasharray="4 3" />
            <text x={L + pw + 6} y={labelY[i] + 3} fontSize={9.5} fill="var(--color-ink)">{f.label}</text>
          </g>
        ))}
        <path d={path} fill="none" stroke="var(--color-energy-600)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {hover !== null && soc[hover] !== undefined && (
          <g pointerEvents="none">
            <line x1={x(hover + 0.5)} x2={x(hover + 0.5)} y1={T} y2={T + ph} stroke="var(--color-muted)" strokeWidth={1} />
            <circle cx={x(hover + 0.5)} cy={y(soc[hover])} r={4} fill="var(--color-energy-600)" stroke="#fff" strokeWidth={2} />
            <g transform={`translate(${Math.min(x(hover + 0.5) + 8, L + pw - 96)},${Math.max(T + 2, y(soc[hover]) - 30)})`}>
              <rect width={92} height={24} rx={5} fill="var(--chart-tag, #fff)" stroke="var(--chart-grid, #e2e8f0)" />
              <text x={8} y={15.5} fontSize={10} fill="var(--color-ink)">{hhmm(hover)}–{hhmm(hover + 1)} · <tspan fontWeight={700}>{Math.round(soc[hover])} %</tspan></text>
            </g>
          </g>
        )}
      </svg>
      {mo && (
        <p className="mt-1 text-[11px] text-muted">
          {MONTHS[m]}: solar {n0(mo.pvKwh)} units, of which {n0(mo.batInAcKwh)} into the battery; battery out {n0(mo.batOutKwh)} units · {f1(mo.efc)} full cycles
          {mo.outageNeedKwh > 0 ? ` · critical load in cuts ${Math.round(mo.outageServedPct)} % carried` : ""}. Typical day, repeated until the charge settles; PV kept running in a cut is not counted.
        </p>
      )}
      <details className="mt-1 text-[11px]">
        <summary className="cursor-pointer text-muted">Show as a table</summary>
        <table className="mt-1 w-full text-center tabular-nums">
          <tbody>
            {[0, 12].map((h0) => (
              <tr key={h0}>
                {Array.from({ length: 12 }, (_, k) => h0 + k).map((h) => (
                  <td key={h} className="border border-slate-100 px-0.5 py-0.5"><div className="text-muted">{String(h).padStart(2, "0")}:00</div><div className="font-semibold text-ink">{Math.round(soc[h * 2] ?? 0)} %</div></td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}
