"use client";
// Electrical design of a version: pick module & inverter from the equipment list, string the panels onto
// MPPTs, see every check / loss live, the single line diagram, earthing plan and BOM, then save.
import { phaseIssue } from "@/lib/engineering/inverter-data";
import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { EnergyEstimate } from "@/lib/energy/model";
import { adjustedYield, autoStrings, evaluate, invertersNeeded, panelSizeMatch, poaTable, rankInverters, stringLimits, type ModelPanelSize } from "@/lib/engineering/calc";
import { buildSld, sldSvgString } from "@/lib/engineering/sld";
import { breakerOf, rulesContext } from "@/lib/engineering/ratings";
import { SYSTEM_TYPE_LABEL, takesBattery, type BatterySpec, type EngineeringDesign, type InverterSpec, type ModuleSpec, type OrientationGroup, type PvString, type SystemType } from "@/lib/engineering/types";
import { fitBattery as fitBatteryTo, switchSystem, SYSTEM_CHOICES, type Kept } from "@/lib/engineering/battery-pick";
import { BatteryCard } from "./BatteryCard";
import { SldView } from "./Sld";
import { ConnectionView } from "./Connection";
import { buildConnection } from "@/lib/engineering/connection";
import { SearchSelect } from "@/components/ui/SearchSelect";
import { StringLegend, StringPlanView, StringShadeTable } from "./StringPlan";
import { buildStringPlan } from "@/lib/engineering/stringplan";
import { panelShade, stringShading } from "@/lib/engineering/stringshade";
import { DEFAULT_HEIGHT_M, DEFAULT_REAR, REAR_SURFACES, detectedMounts, mixedMounts, type BifacialResult, type GroupMount, type RearSurface } from "@/lib/engineering/bifacial";
import { mountConflicts, withModelMounting } from "@/lib/engineering/mounting";
import { CardHead, Chip } from "@/components/ui/kit";
import { LossDiagram } from "@/components/viewer/GenerationPanel";
import { PxxTable } from "@/components/viewer/PxxTable";
import { pxxRows } from "@/lib/energy/losschain";
import { LOSS_TOTAL_LABEL, lossPctText, lossSummary, text1 } from "@/lib/energy/loss-summary";
import { LossSummaryTable } from "@/components/viewer/LossSummary";
import { Icon } from "@/components/ui/Icon";
import { Num } from "./NumInput";
import { SHADE_LIMITS } from "@/lib/energy/shade-view";
import { MONTHS } from "@/lib/time";

export interface Row<T> { id: string; make: string; model: string; spec: T }

const LV = {
  ok: { dot: "bg-money-500", chip: "money" as const, label: "Pass" },
  warn: { dot: "bg-sun-500", chip: "sun" as const, label: "Note" },
  fail: { dot: "bg-alert-500", chip: "alert" as const, label: "Fail" },
};
const f1 = text1;
const n0 = (x: number) => Math.round(x).toLocaleString("en-IN");
/** The PVsyst heat-loss factors Uc of the panel groups, e.g. "25" or "20/29". */
const ucText = (uc?: Record<string, number>) => (uc ? [...new Set(Object.values(uc))].sort((a, b) => a - b).join("/") : "");

export function EngineeringEditor(p: {
  versionId: string; projectId: string; versionNumber: number; locked: boolean; canEdit: boolean;
  lat: number; lng: number; northOffsetDeg: number; energy: EnergyEstimate | null; shadingPct: number | null; panelsAvailable: number;
  groups: OrientationGroup[]; modules: Row<ModuleSpec>[]; inverters: Row<InverterSpec>[];
  /** Library batteries (hybrid / off-grid designs). */
  batteries?: Row<BatterySpec>[];
  /** Monthly units from the project's savings inputs (battery simulation when the design and survey have none). */
  financeUnits?: number | null;
  initial: EngineeringDesign; saved: boolean; title: { code: string; customer: string; date: string };
  shapes?: { center: number[]; tris: number[]; normal: number[]; bypass?: string; shade?: string; skyShade?: number }[]; of?: string[];
  /** Moments per half hour in the panels' shade (panels.json shadeMoments). */
  shadeMoments?: number;
  /** Shaded area by month for the older shade codes, as saving the design uses it. */
  shadeArea?: number[];
  /** Design temperatures from the site location. */
  climate?: { minC: number; maxAmbC: number; from: string };
  /** Grid operator name for the connection diagram. */
  discom?: string;
  /** The site's supply from the survey (phase, sanctioned load). */
  supply?: import("@/lib/engineering/calc").Supply | null;
  /** Panel size drawn in the 3D model. */
  modelPanel?: ModelPanelSize | null;
  /** Height of the panels' middle above the roof, measured in the 3D model (m). */
  modelHeightM?: number | null;
  /** The model's mounting was measured by the present method: only then the saved one is compared with it. */
  mountMeasured?: boolean;
  /** The model does not tell clearly whether the panels lie on a roof or stand on a structure. */
  mountUnsure?: boolean;
}) {
  const router = useRouter();
  const [d, setD] = useState<EngineeringDesign>(p.initial);
  const [dirty, setDirty] = useState(!p.saved);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [wpFilter, setWpFilter] = useState<string>("");
  const ro = p.locked || !p.canEdit;
  const sizeFit = useMemo(() => panelSizeMatch(d.module, p.modelPanel), [d.module, p.modelPanel]);

  const ctx = useMemo(() => ({ lat: p.lat, lng: p.lng, northOffsetDeg: p.northOffsetDeg }), [p.lat, p.lng, p.northOffsetDeg]);
  const poa = useMemo(() => poaTable(d.groups, ctx), [d.groups, ctx]);
  const plan = useMemo(() => (p.shapes?.length && p.of ? buildStringPlan(p.shapes, p.of, d, p.northOffsetDeg) : null), [p.shapes, p.of, d, p.northOffsetDeg]);
  // the panels' shade is read once; the older codes take the same area as when the design is saved
  const area = p.shadeArea;
  const shade = useMemo(() => (p.shapes?.length ? panelShade(p.shapes, p.shadeMoments, area ? (m) => area[m] : undefined)?.shade ?? null : null), [p.shapes, p.shadeMoments, area]);
  // an approved design keeps the string loss it was approved with, as on every other page
  const kept = p.locked && p.saved, savedShade = p.initial.stringShade ?? null;
  const ss = useMemo(() => (kept ? savedShade : plan && p.shapes && shade ? stringShading(plan, p.shapes, ctx, shade, d.module) : null), [kept, savedShade, plan, p.shapes, ctx, shade, d.module]);
  const rules = useMemo(() => rulesContext({ lockedAt: p.locked && p.saved, engineering: p.initial }), [p.locked, p.saved, p.initial]);
  const r = useMemo(() => evaluate(d, { ...ctx, ...rules, energy: p.energy, panelsAvailable: p.panelsAvailable, shadingPct: p.shadingPct, stringShade: ss, supply: p.supply, monthlyUnits: p.financeUnits ?? null }, poa), [d, ctx, p.energy, p.panelsAvailable, p.shadingPct, poa, ss, p.supply, p.financeUnits, rules]);
  const sld = useMemo(() => buildSld(d, r, p.title), [d, r, p.title]);
  // the design's expected units (P50): the estimate's loss chain with this module, mounting, strings, cables and inverter
  const yld = useMemo(() => adjustedYield(p.energy, r, d.inverter), [p.energy, r, d.inverter]);
  const total = lossSummary(yld?.chain, yld?.perKwp);
  const conn = useMemo(() => buildConnection(d, r, { code: p.title.code, customer: p.title.customer, discom: p.discom, unitsYear: yld?.adjusted ? Math.round(yld.adjusted) : null }), [d, r, p.title, p.discom, yld]);
  const L = useMemo(() => stringLimits(d.module, d.inverter, d.site), [d.module, d.inverter, d.site]);
  const totalPanels = d.groups.reduce((a, g) => a + g.count, 0);
  const kwpAll = (totalPanels * d.module.wp) / 1000;
  const sys: SystemType = d.systemType ?? "ON_GRID";
  const batteries = useMemo(() => p.batteries ?? [], [p.batteries]);
  const ranked = useMemo(() => rankInverters(p.inverters, kwpAll || r.dcKwp, d.groups.length, sys).slice(0, 3), [p.inverters, kwpAll, r.dcKwp, d.groups.length, sys]);

  const update = (fn: (x: EngineeringDesign) => EngineeringDesign) => { setD((x) => fn(structuredClone(x))); setDirty(true); setMsg(null); };
  const restring = (x: EngineeringDesign) => ({ ...x, mppts: autoStrings(x.groups, x.module, x.inverter, x.inverterCount, x.site) });
  const pickModule = (id: string) => { const m = p.modules.find((x) => x.id === id); if (m) update((x) => restring({ ...x, moduleId: m.id, module: { ...m.spec } })); };
  const sw = useMemo(() => ({ inverters: p.inverters, batteries, supply: p.supply, financeUnits: p.financeUnits }), [p.inverters, batteries, p.supply, p.financeUnits]);
  const fitBattery = (x: EngineeringDesign) => fitBatteryTo(x, sw);
  const pickInverter = (id: string) => { const i = p.inverters.find((x) => x.id === id); if (i) update((x) => fitBattery(restring({ ...x, inverterId: i.id, inverter: { ...i.spec }, acCores: i.spec.phase === x.inverter.phase ? x.acCores : null, inverterCount: invertersNeeded(i.spec, (x.groups.reduce((a, g) => a + g.count, 0) * x.module.wp) / 1000) }))); };
  // the battery, backup and load set while hybrid, kept for a switch back from on-grid
  const stash = useRef<Kept>({});
  const setSystem = (st: SystemType) => update((x) => { const o = switchSystem(x, st, sw, stash.current); stash.current = o.kept; return o.design; });

  const wps = [...new Set(p.modules.map((m) => m.spec.wp))].sort((a, b) => a - b);
  const modList = p.modules.filter((m) => !wpFilter || String(m.spec.wp) === wpFilter || m.id === d.moduleId);
  const mods = [...new Set(modList.map((m) => m.make))];
  const invMakes = [...new Set(p.inverters.map((m) => m.make))];

  async function save() {
    setBusy(true); setMsg(null);
    const res = await fetch(`/api/team/versions/${p.versionId}/engineering`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(d) });
    const j = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) { setMsg({ ok: false, text: j.error ?? "Could not save" }); return; }
    setDirty(false);
    setMsg({ ok: true, text: j.report ? "Saved. The PDF report now has the strings, SLD, earthing plan and BOM." : "Saved." });
    router.refresh();
  }
  function downloadSvg() {
    const blob = new Blob([sldSvgString(sld)], { type: "image/svg+xml" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = `SLD-${p.title.code}-v${p.versionNumber}.svg`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  const score = LV[r.score];
  const conflicts = p.mountMeasured ? mountConflicts(d) : [];
  const groupLabel = (id: string) => d.groups.find((g) => g.id === id)?.label ?? id;

  return (
    <div className="mt-6 space-y-5">
    {/* inputs + live result; the result panel stays in view only beside the inputs */}
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_380px] [&>*]:min-w-0">
      {/* ------------------------------------------------ left: inputs */}
      <div className="min-w-0 space-y-5">
        <section className="card p-5">
          <CardHead icon="panel" tone="sun" title="Panel directions on this roof" subtitle="Found from the 3D model. Panels facing different ways should go on different MPPTs." chip={<Chip tone={d.groups.length > 1 ? "sun" : "money"}>{d.groups.length} direction{d.groups.length === 1 ? "" : "s"}</Chip>} />
          <div className="mt-4 flex flex-wrap gap-2">
            {d.groups.map((g) => (
              <div key={g.id} className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2">
                <span className="grid h-7 w-7 place-items-center rounded-lg bg-brand-50 text-xs font-bold text-brand-600">{g.id}</span>
                <div><div className="text-sm font-semibold text-ink">{g.label}</div><div className="text-[11px] text-muted">{g.count} panels · tilt {g.tilt}° · azimuth {g.azimuth}°</div></div>
              </div>
            ))}
          </div>
          {d.groups.length > 1 && (
            <p className="mt-3 rounded-xl bg-sun-50 p-3 text-xs text-sun-600">
              The panels face {d.groups.length} different ways (e.g. an east–west structure). Each direction gets its sun at a different time of day, so a string that mixes them follows the weaker side. Use a dual / multi-MPPT inverter and keep each direction on its own MPPT.
            </p>
          )}
        </section>

        <section className="card p-5">
          <CardHead icon="layers" tone="navy" title="Solar module" subtitle="Make, model and Wp from the equipment list" chip={d.module.dcr ? <Chip tone="money">DCR</Chip> : <Chip tone="alert">Non-DCR</Chip>} />
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-[140px_minmax(0,1fr)]">
            <div>
              <label className="label" htmlFor="wpf">Filter by Wp</label>
              <select id="wpf" className="input" value={wpFilter} onChange={(e) => setWpFilter(e.target.value)}>
                <option value="">All ratings</option>
                {wps.map((w) => <option key={w} value={w}>{w} Wp</option>)}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="mod">Module</label>
              <SearchSelect id="mod" value={d.moduleId ?? ""} disabled={ro} onChange={pickModule} placeholder="Search make, model, Wp…" emptyLabel={`${d.module.make} ${d.module.model} (saved)`}
                options={[...mods.flatMap((mk) => modList.filter((m) => m.make === mk).map((m) => {
                  const fit = panelSizeMatch(m.spec, p.modelPanel).ok;
                  return { fit, value: m.id, group: p.modelPanel ? (fit ? `${mk} · same size as the design` : `${mk} · different size`) : mk, label: `${m.spec.wp} Wp · ${m.model}`, hint: `${Math.max(m.spec.lengthMm, m.spec.widthMm)}×${Math.min(m.spec.lengthMm, m.spec.widthMm)} · ${m.spec.tech}${m.spec.dcr ? " · DCR" : " · non-DCR"}` };
                }))].sort((a, b) => Number(b.fit) - Number(a.fit)).map(({ fit: _f, ...o }) => o)} />
            </div>
          </div>
          <dl className="mt-3 grid grid-cols-3 gap-2 text-xs sm:grid-cols-6">
            {[["Voc", `${d.module.voc} V`], ["Vmp", `${d.module.vmp} V`], ["Isc", `${d.module.isc} A`], ["Imp", `${d.module.imp} A`], ["Voc coeff", `${d.module.tkVoc} %/°C`], ["Size", `${d.module.lengthMm}×${d.module.widthMm}${d.module.depthMm ? `×${d.module.depthMm}` : ""}`],
              ["Pmax coeff", `${d.module.tkPmax} %/°C`], ["Efficiency", `${((d.module.wp / (d.module.lengthMm * d.module.widthMm)) * 1e5).toFixed(1)} %`], ["Weight", `${d.module.weightKg} kg`],
              ...(d.module.tolUpPct !== undefined ? [["Tolerance", `${d.module.tolLowPct ?? 0}/+${d.module.tolUpPct} %`]] : []),
              ...(d.module.nDiodes ? [["Bypass diodes", String(d.module.nDiodes)]] : []),
              ...(d.module.bifacial ? [["Bifaciality", `${Math.round((d.module.bifaciality ?? 0.7) * 100)} %`]] : [])].map(([k, v]) => (
              <div key={k} className="rounded-lg bg-slate-50 px-2.5 py-2"><dt className="text-[10.5px] text-muted">{k}</dt><dd className="font-semibold tabular-nums text-ink">{v}</dd></div>
            ))}
          </dl>
          {d.module.source === "pan" && (d.module.iam || d.module.lowLight || d.module.diode) && (
            <p className="mt-2 text-[11px] text-muted">From the PVsyst file: {[d.module.iam && "own IAM profile", d.module.lowLight && "measured low-light efficiency", d.module.diode && "one-diode model for string voltages", d.module.dataSource && `tested by ${d.module.dataSource}`].filter(Boolean).join(" · ")}.</p>
          )}
          {p.modelPanel && (sizeFit.ok ? (
            sizeFit.glass
              ? <p className="mt-3 rounded-xl bg-money-50 p-2.5 text-xs text-money-600">✓ Matches the design: the 3D model&apos;s panels measure {p.modelPanel.longMm} × {p.modelPanel.shortMm} mm on the glass ({-sizeFit.dLong} / {-sizeFit.dShort} mm less, the frame) — the module is {Math.max(d.module.lengthMm, d.module.widthMm)} × {Math.min(d.module.lengthMm, d.module.widthMm)} mm with its frame.</p>
              : <p className="mt-3 rounded-xl bg-money-50 p-2.5 text-xs text-money-600">✓ Same size as the panels in the 3D design ({p.modelPanel.longMm} × {p.modelPanel.shortMm} mm).</p>
          ) : (
            <div className="mt-3 rounded-xl bg-alert-50 p-3 text-xs text-alert-600">
              <b>Panel size does not match the design.</b> The panels drawn in the 3D model are <b>{p.modelPanel.longMm} × {p.modelPanel.shortMm} mm</b>, but {d.module.make} {d.module.wp} Wp is <b>{Math.max(d.module.lengthMm, d.module.widthMm)} × {Math.min(d.module.lengthMm, d.module.widthMm)} mm</b> ({sizeFit.dLong > 0 ? "+" : ""}{sizeFit.dLong} / {sizeFit.dShort > 0 ? "+" : ""}{sizeFit.dShort} mm). Pick a module of the design&apos;s size, or resize the panels to this module in SketchUp and upload again / redesign in Design Studio. The design can&apos;t be saved until they match.
            </div>
          ))}
          <BifacialBox r={r.bifacial} yearUnits={yld?.adjusted ?? null} />
          {p.modelPanel?.varies && (
            <p className="mt-2 rounded-xl bg-sun-50 p-2.5 text-xs text-sun-600">The 3D model has panels of different sizes ({p.modelPanel.sizes.join(", ")} mm). A project uses one panel — draw all panels the same size.</p>
          )}
        </section>

        <section className="card p-5" data-system-type>
          <CardHead icon="home" tone="navy" title="System type" subtitle={p.supply?.systemType ? `The site survey asks for: ${SYSTEM_TYPE_LABEL[p.supply.systemType]}` : "On-grid unless the customer wants backup in power cuts"}
            chip={p.supply?.systemType && p.supply.systemType !== sys ? <Chip tone="sun">Survey: {SYSTEM_CHOICES.find((c) => c.value === p.supply!.systemType)?.label}</Chip> : undefined} />
          <div className="mt-3 grid grid-cols-3 gap-2" role="radiogroup" aria-label="System type">
            {SYSTEM_CHOICES.map((c) => (
              <button key={c.value} type="button" role="radio" aria-checked={sys === c.value} disabled={ro} onClick={() => setSystem(c.value)}
                className={`rounded-xl border p-2.5 text-left transition ${sys === c.value ? "border-brand-500 bg-brand-50 ring-2 ring-brand-500/15" : "border-slate-200 bg-white hover:border-slate-300"}`}>
                <div className="text-sm font-semibold text-ink">{c.label}</div>
                <div className="mt-0.5 text-[11px] leading-snug text-muted">{c.hint}</div>
              </button>
            ))}
          </div>
          {sys !== "ON_GRID" && !p.inverters.some((i) => takesBattery(i.spec)) && <p className="mt-2 rounded-xl bg-alert-50 p-2.5 text-xs text-alert-600">The Library has no hybrid inverter or solar PCU yet. An admin can add one in the Library.</p>}
          {sys !== "ON_GRID" && !batteries.length && <p className="mt-2 rounded-xl bg-alert-50 p-2.5 text-xs text-alert-600">The Library has no batteries yet. An admin can add them in Library → Batteries.</p>}
        </section>

        <section className="card p-5">
          <CardHead icon="bolt" tone="energy" title="Inverter" subtitle={`Recommended for ${f1(kwpAll)} kWp and ${d.groups.length} direction${d.groups.length === 1 ? "" : "s"}`} chip={<Chip tone="energy">{d.inverter.mpptCount} MPPT</Chip>} />
          <div className="mt-4 grid gap-2 sm:grid-cols-3">
            {ranked.map((x, i) => {
              const on = x.id === d.inverterId && x.count === d.inverterCount;
              return (
                <button key={x.id} type="button" disabled={ro} onClick={() => pickInverter(x.id)}
                  className={`rounded-xl border p-3 text-left transition ${on ? "border-energy-500 bg-energy-50 ring-2 ring-energy-500/20" : "border-slate-200 bg-white hover:border-slate-300"}`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-muted">{i === 0 ? "Best fit" : `Option ${i + 1}`}</span>
                    {on && <Icon name="check" className="h-4 w-4 text-energy-600" />}
                  </div>
                  <div className="mt-1 truncate text-sm font-semibold text-ink">{x.count > 1 ? `${x.count} × ` : ""}{x.make} {x.model}</div>
                  <div className="mt-0.5 text-xs text-muted">{x.spec.acKw} kW · {x.spec.phase === 1 ? "1-phase" : "3-phase"} · {x.spec.mpptCount} MPPT · {x.spec.maxInputA} A</div>
                </button>
              );
            })}
          </div>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_120px]">
            <div>
              <label className="label" htmlFor="inv">All inverters</label>
              <SearchSelect id="inv" value={d.inverterId ?? ""} disabled={ro} onChange={pickInverter} placeholder="Search make, model, kW, phase…" emptyLabel={`${d.inverter.make} ${d.inverter.model} (saved)`}
                options={invMakes.flatMap((mk) => p.inverters.filter((m) => m.make === mk).map((m) => ({ value: m.id, group: mk, label: `${m.spec.acKw} kW · ${m.model}`, hint: `${m.spec.phase === 1 ? "1-ph" : "3-ph"}${m.spec.topology === "hybrid" ? " · hybrid" : m.spec.topology === "off-grid-pcu" ? " · solar PCU" : ""}${phaseIssue(m.spec) ? " (phase? check data)" : ""}${p.supply?.phase && p.supply.phase !== m.spec.phase ? ` · site is ${p.supply.phase}-ph` : ""} · ${m.spec.mpptCount === 1 ? "single MPPT" : `${m.spec.mpptCount} MPPT`} · ${m.spec.maxInputA} A` })))} />
            </div>
            <div>
              <label className="label" htmlFor="ninv">How many</label>
              <Num id="ninv" value={d.inverterCount} min={1} max={20} disabled={ro} onChange={(n) => update((x) => restring({ ...x, inverterCount: Math.round(n) }))} />
            </div>
          </div>
          <dl className="mt-3 grid grid-cols-3 gap-2 text-xs sm:grid-cols-6">
            {[["MPPT range", `${d.inverter.mpptMinV}–${d.inverter.mpptMaxV} V`], ["Max DC", `${d.inverter.maxDcV} V`], ["Per MPPT", `${d.inverter.maxInputA} A / Isc ${d.inverter.maxIscA} A`], ["Strings/MPPT", String(d.inverter.stringsPerMppt)], ["Max AC", `${d.inverter.maxAcA} A`], ["Efficiency", `${d.inverter.effPct} %`]].map(([k, v]) => (
              <div key={k} className="rounded-lg bg-slate-50 px-2.5 py-2"><dt className="text-[10.5px] text-muted">{k}</dt><dd className="font-semibold tabular-nums text-ink">{v}</dd></div>
            ))}
          </dl>
        </section>

        {sys !== "ON_GRID" && <BatteryCard d={d} r={r} update={update} ro={ro} batteries={batteries} surveyRunM={p.supply?.backup?.batteryToInverterM ?? null} />}

        <section className="card p-5">
          <CardHead icon="grid" tone="navy" title="Strings on each MPPT" subtitle={`Voc at ${d.site.minC} °C ${f1(L.vocCold)} V/panel · Vmp at ${L.cellHotC.toFixed(0)} °C ${f1(L.vmpHot)} V/panel`} chip={!ro ? <button type="button" className="btn-secondary px-3 py-1.5 text-xs" onClick={() => update(restring)}>Auto-string</button> : undefined} />
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs">
            <span className="font-semibold text-ink">Panels per string</span>
            <span className="chip bg-alert-50 text-alert-600 ring-alert-500/15">min {r.stringRange.min}</span>
            <span className="chip bg-money-50 text-money-600 ring-money-500/15">best ≥ {r.stringRange.rec}</span>
            <span className="chip bg-alert-50 text-alert-600 ring-alert-500/15">max {r.stringRange.max}</span>
            <span className="text-muted">A string turns red outside the limits, amber when it works but loses energy (late start, low inverter efficiency).</span>
          </div>
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            {d.mppts.map((mp, mi) => {
              const res = r.mppts[mi];
              const invNo = Math.floor(mi / d.inverter.mpptCount) + 1, mpNo = (mi % d.inverter.mpptCount) + 1;
              const setStrings = (fn: (s: PvString[]) => PvString[]) => update((x) => { x.mppts[mi].strings = fn(x.mppts[mi].strings); return x; });
              const bad = r.checks.some((c) => c.level === "fail" && c.title.startsWith(`${d.inverterCount > 1 ? `Inverter ${invNo} · ` : ""}MPPT ${mpNo}:`));
              return (
                <div key={mi} className={`rounded-2xl border p-3.5 ${bad ? "border-alert-500/40 bg-alert-50/40" : "border-slate-200 bg-slate-50/50"}`}>
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-sm font-semibold text-ink">{d.inverterCount > 1 ? `Inverter ${invNo} · ` : ""}MPPT {mpNo}</div>
                    {res?.strings ? <span className="text-xs tabular-nums text-muted">{res.kwp.toFixed(2)} kWp · {res.groups.map(groupLabel).join(" + ")}</span> : <span className="text-xs text-muted">Not used</span>}
                  </div>
                  <div className="mt-2 space-y-2">
                    {mp.strings.map((s, si) => (
                      <div key={si} className="rounded-xl bg-white p-2 ring-1 ring-slate-200">
                        <div className="flex items-center justify-between text-[11px] text-muted">
                          {(() => {
                            const n = s.segments.reduce((a, x) => a + x.count, 0);
                            const st = n < r.stringRange.min || n > r.stringRange.max ? "bg-alert-500" : n < r.stringRange.rec ? "bg-sun-500" : "bg-money-500";
                            return <span className="flex items-center gap-1.5"><i className={`h-2 w-2 rounded-full ${st}`} />String {si + 1} · {n} panels in series</span>;
                          })()}
                          {!ro && <button type="button" className="text-alert-600 hover:underline" onClick={() => setStrings((ss) => ss.filter((_, k) => k !== si))}>Remove</button>}
                        </div>
                        {s.segments.map((seg, gi) => (
                          <div key={gi} className="mt-1.5 flex items-center gap-2">
                            <select className="input py-1.5 text-sm" value={seg.group} disabled={ro} onChange={(e) => setStrings((ss) => { ss[si].segments[gi].group = e.target.value; return ss; })}>
                              {d.groups.map((g) => <option key={g.id} value={g.id}>{g.id} · {g.label}</option>)}
                            </select>
                            <div className="w-24 shrink-0"><Num value={seg.count} min={0} max={60} disabled={ro} suffix="pcs" onChange={(n) => setStrings((ss) => { ss[si].segments[gi].count = Math.round(n); return ss; })} /></div>
                            {!ro && s.segments.length > 1 && <button type="button" aria-label="Remove part" className="text-lg leading-none text-muted hover:text-alert-600" onClick={() => setStrings((ss) => { ss[si].segments.splice(gi, 1); return ss; })}>×</button>}
                          </div>
                        ))}
                        {!ro && d.groups.length > 1 && <button type="button" className="mt-1.5 text-[11px] font-semibold text-brand-600 hover:underline" onClick={() => setStrings((ss) => { ss[si].segments.push({ group: d.groups.find((g) => !ss[si].segments.some((x) => x.group === g.id))?.id ?? d.groups[0].id, count: 1 }); return ss; })}>+ panels of another direction in this string</button>}
                      </div>
                    ))}
                    {!ro && mp.strings.length < d.inverter.stringsPerMppt + 2 && (
                      <button type="button" className="w-full rounded-xl border border-dashed border-slate-300 py-1.5 text-xs font-semibold text-muted hover:border-slate-400 hover:text-ink"
                        onClick={() => setStrings((ss) => [...ss, { segments: [{ group: d.groups[Math.min(mi, d.groups.length - 1)]?.id ?? "A", count: L.nHi }] }])}>+ Add string</button>
                    )}
                  </div>
                  {res?.strings ? (
                    <div className="mt-2.5 grid grid-cols-4 gap-1.5 text-center text-[10.5px]" title={`December start ${res.volt.winterStart.actual ?? "–"} h · voltage loss ${f1(res.volt.lossPct)} %`}>
                      {[["Voc cold", `${res.vocCold.toFixed(0)} V`, res.vocCold > d.inverter.maxDcV], ["Vmp hot", `${res.vmpHot.toFixed(0)} V`, res.vmpHot < d.inverter.mpptMinV], ["Isc", `${f1(res.iscTotal)} A`, res.iscTotal > d.inverter.maxIscA], ["Loss", `${f1(res.mismatchPct + res.volt.lossPct)} %`, res.mismatchPct + res.volt.lossPct > 2]].map(([k, v, warn]) => (
                        <div key={k as string} className={`rounded-lg px-1 py-1.5 ${warn ? "bg-alert-50 text-alert-600" : "bg-white text-ink ring-1 ring-slate-100"}`}><div className="text-muted">{k}</div><div className="font-semibold tabular-nums">{v}</div></div>
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>

        <section className="card p-5">
          <CardHead icon="ruler" tone="neutral" title="Cable runs, site & lightning protection" subtitle="Used for cable size, voltage drop and the earthing plan" />
          {/* DC cable */}
          <div className="mt-4 rounded-2xl bg-slate-50 p-3">
            <div className="flex items-center justify-between text-xs"><span className="font-semibold text-ink">DC cable · array → inverter</span><span className="text-muted">Cu solar cable, 1.5 kV · drop {r.cables[0].dropPct.toFixed(2)} %</span></div>
            <div className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-3">
              <div><label className="label">DC run (one way)</label><Num value={d.dcRunM} min={1} max={500} suffix="m" disabled={ro} onChange={(n) => update((x) => ({ ...x, dcRunM: n }))} /></div>
              <div>
                <label className="label" htmlFor="dcmm">Size</label>
                <select id="dcmm" className="input" value={d.dcMm2 ?? ""} disabled={ro} onChange={(e) => update((x) => ({ ...x, dcMm2: e.target.value ? Number(e.target.value) : null }))}>
                  <option value="">Auto · {r.cableOptions.dcAuto} mm²</option>
                  {r.cableOptions.dc.map((o) => <option key={o.mm2} value={o.mm2}>{o.mm2} mm² · {o.dropPct.toFixed(2)} %{o.ok ? "" : " · too thin"}</option>)}
                </select>
              </div>
            </div>
          </div>

          {/* AC cable */}
          <div className="mt-3 rounded-2xl bg-slate-50 p-3">
            <div className="flex items-center justify-between text-xs"><span className="font-semibold text-ink">{r.cables[1].label.replace(/ \((.*)\)$/, " · $1")}</span><span className="text-muted">{d.inverter.phase === 1 ? "Single phase" : "Three phase"} · drop {r.cables[1].dropPct.toFixed(2)} %</span></div>
            <div className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div><label className="label">AC run</label><Num value={d.acRunM} min={1} max={500} suffix="m" disabled={ro} onChange={(n) => update((x) => ({ ...x, acRunM: n }))} /></div>
              <div className="col-span-2 sm:col-span-1">
                <label className="label" htmlFor="accable">Cable type</label>
                <select id="accable" className="input" value={d.acCable ?? "cu"} disabled={ro} onChange={(e) => update((x) => ({ ...x, acCable: e.target.value as "cu" | "al" | "cu-flex", acMm2: null }))}>
                  <option value="al">Aluminium armoured</option>
                  <option value="cu">Copper armoured</option>
                  <option value="cu-flex">Copper flexible</option>
                </select>
              </div>
              <div>
                <label className="label" htmlFor="acmm">Size</label>
                <select id="acmm" className="input" value={d.acMm2 ?? ""} disabled={ro} onChange={(e) => update((x) => ({ ...x, acMm2: e.target.value ? Number(e.target.value) : null }))}>
                  <option value="">Auto · {r.cableOptions.acAuto} mm²</option>
                  {r.cableOptions.ac.map((o) => <option key={o.mm2} value={o.mm2}>{o.mm2} mm² · {o.dropPct.toFixed(2)} %{o.ok ? "" : " · too thin"}</option>)}
                </select>
              </div>
              <div>
                <label className="label" htmlFor="accores">Cores · {d.inverter.phase === 1 ? "1-phase inverter" : "3-phase inverter"}</label>
                <select id="accores" className="input" value={d.acCores && r.cableOptions.acCores.includes(d.acCores) ? d.acCores : ""} disabled={ro} onChange={(e) => update((x) => ({ ...x, acCores: e.target.value || null }))}>
                  <option value="">Auto · {r.cableOptions.acCoresAuto}</option>
                  {r.cableOptions.acCores.map((c) => <option key={c} value={c}>{c}{c === "3C" || c === "5C" ? " (with earth core)" : c === "3.5C" ? " (reduced neutral)" : ""}</option>)}
                </select>
              </div>
            </div>
            <p className="mt-2 text-[11px] text-muted">{r.cables[1].spec}. Auto = the thinnest size that carries the MCB current with ≤ 1.5 % drop over this run.</p>
          </div>

          {/* site temperatures */}
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            <div><label className="label">Coldest morning</label><Num value={d.site.minC} min={-30} max={30} suffix="°C" disabled={ro} onChange={(n) => update((x) => ({ ...x, site: { ...x.site, minC: n } }))} /></div>
            <div><label className="label">Hottest day</label><Num value={d.site.maxAmbC} min={20} max={55} suffix="°C" disabled={ro} onChange={(n) => update((x) => ({ ...x, site: { ...x.site, maxAmbC: n } }))} /></div>
            {p.climate && (
              <div className="col-span-2 flex flex-col justify-end text-[11px] text-muted">
                {d.site.minC === p.climate.minC && d.site.maxAmbC === p.climate.maxAmbC
                  ? <span>From the site location ({p.climate.from}).</span>
                  : <span>Location suggests {p.climate.minC} °C / {p.climate.maxAmbC} °C ({p.climate.from}).{!ro && <> <button type="button" className="font-semibold text-energy-600 underline" onClick={() => update((x) => restring({ ...x, site: { minC: p.climate!.minC, maxAmbC: p.climate!.maxAmbC } }))}>Use these</button></>}</span>}
              </div>
            )}
          </div>
          {!ro && p.mountUnsure && (
            <p className="mt-3 rounded-xl bg-sun-50 p-3 text-xs text-sun-600" data-mount-unsure>
              <b>Please check the mounting.</b> The surface close under the panels ends where the panels end, so the 3D model does not show clearly if it is a roof or a part of a raised structure.
            </p>
          )}
          {!ro && conflicts.length > 0 && (
            <div className="mt-3 rounded-xl bg-sun-50 p-3 text-xs text-sun-600" data-mount-conflict>
              <b>The mounting does not match the 3D model.</b>{" "}
              {conflicts.every((c) => c.model === conflicts[0].model) && conflicts.length === d.groups.filter((g) => g.count > 0).length
                ? `The model shows the panels ${conflicts[0].model === "flush" ? "lying on the roof / tin shed, but this design says a raised structure" : "on a raised structure, but this design says flush on the roof"}.`
                : conflicts.map(({ group: g, model }) => `${g.id} (${g.label.split(" · ")[0]}): ${model === "flush" ? "lying on the roof / tin shed, not raised" : `on a raised structure${g.heightM != null ? ` (${g.heightM} m)` : ""}, not flush`}.`).join(" ")}{" "}
              The heat loss, string voltages and rear gain follow this answer.{" "}
              <button type="button" className="font-semibold underline" onClick={() => update((x) => withModelMounting(x, p.modelHeightM ?? null))}>Use the 3D model</button>
            </div>
          )}
          {d.mounts ? (
            <div className="mt-3 rounded-xl ring-1 ring-slate-200" data-group-mounts>
              <div className="flex items-center justify-between gap-2 px-3 pt-2">
                <div className="text-sm font-semibold">How each panel group is mounted</div>
                {!ro && <button type="button" className="text-[11px] font-semibold text-brand-600 hover:underline" data-mounts-same onClick={() => update((x) => {
                  const first = x.mounts?.[x.groups[0]?.id ?? ""];
                  const next: EngineeringDesign = { ...x, mounting: first?.mounting ?? x.mounting, rear: first?.rear ?? x.rear };
                  delete next.mounts;
                  return next;
                })}>Same for all panels</button>}
              </div>
              <p className="px-3 text-[11px] text-muted">{mixedMounts(d.groups) ? "The 3D model found panels mounted in different ways (e.g. flush on a tin shed and on a raised structure). Check each group: temperature, string voltage and bifacial gain use its own answers." : "Answer for each panel group; temperature, string voltage and bifacial gain use each group's own answers."}</p>
              {d.groups.filter((g) => g.count > 0).map((g) => {
                const mo: GroupMount = d.mounts?.[g.id] ?? { mounting: d.mounting ?? "elevated", rear: d.rear ?? DEFAULT_REAR };
                const set = (fn: (m: GroupMount) => GroupMount) => update((x) => ({ ...x, mounts: { ...(x.mounts ?? {}), [g.id]: fn(x.mounts?.[g.id] ?? mo) } }));
                const part = r.bifacial.parts?.find((x) => x.group === g.id);
                return (
                  <div key={g.id} className="grid grid-cols-2 gap-3 border-t border-slate-100 px-3 py-2 sm:grid-cols-4" data-mount-row={g.id}>
                    <div className="col-span-2 text-xs font-semibold sm:col-span-4">
                      {g.id} · {g.label.split(" · ")[0]} · {g.count} panel{g.count === 1 ? "" : "s"}
                      {g.mount && <span className="font-normal text-muted"> — 3D model: {g.mount === "flush" ? "flush on the roof / shed" : `raised structure${g.heightM != null ? `, ${g.heightM} m` : ""}`}</span>}
                      {r.bifacial.bifacial && part && <span className="font-normal text-muted"> · rear gain {part.flush ? "none" : `+${part.gainPct} %`}</span>}
                    </div>
                    <div>
                      <label className="label" htmlFor={`mnt-${g.id}`}>Panels mounted</label>
                      <select id={`mnt-${g.id}`} className="input" value={mo.mounting} disabled={ro} onChange={(e) => {
                        const v = e.target.value as "elevated" | "flush";
                        set((m) => ({ mounting: v, rear: v === "flush" && m.rear.surface === "concrete" ? { ...m.rear, surface: "tin", albedo: 0.3 } : m.rear }));
                      }}>
                        <option value="elevated">Raised structure (air behind)</option>
                        <option value="flush">Flush on the roof / tin shed (hotter)</option>
                      </select>
                    </div>
                    <div>
                      <label className="label" htmlFor={`rs-${g.id}`}>Under the panels</label>
                      <select id={`rs-${g.id}`} className="input" value={mo.rear.surface} disabled={ro} onChange={(e) => {
                        const sf = REAR_SURFACES.find((x) => x.id === e.target.value);
                        set((m) => ({ ...m, rear: { ...m.rear, surface: e.target.value as RearSurface, albedo: sf ? sf.albedo : m.rear.albedo } }));
                      }}>
                        {REAR_SURFACES.map((x) => <option key={x.id} value={x.id}>{x.label} · {x.albedo}</option>)}
                        <option value="custom">Custom albedo</option>
                      </select>
                    </div>
                    {mo.rear.surface === "custom" && (
                      <div>
                        <label className="label" htmlFor={`al-${g.id}`}>Albedo</label>
                        <Num id={`al-${g.id}`} value={mo.rear.albedo} min={0.05} max={0.9} step={0.05} disabled={ro} onChange={(n) => set((m) => ({ ...m, rear: { ...m.rear, albedo: n } }))} />
                      </div>
                    )}
                    {mo.mounting !== "flush" && (
                      <div>
                        <label className="label" htmlFor={`h-${g.id}`}>Height above roof</label>
                        <Num id={`h-${g.id}`} value={mo.rear.heightM ?? DEFAULT_HEIGHT_M} min={0} max={10} step={0.1} suffix="m" disabled={ro} onChange={(n) => set((m) => ({ ...m, rear: { ...m.rear, heightM: n } }))} />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (d.groups.length > 1 || mixedMounts(d.groups)) && !ro ? (
            <p className={`mt-3 text-[11px] ${mixedMounts(d.groups) ? "rounded-lg bg-amber-50 p-2 text-amber-900" : "text-muted"}`} data-mounts-each>
              {mixedMounts(d.groups) ? "The 3D model found panels mounted in different ways (flush on a roof / tin shed and on a raised structure). " : "Panels mounted differently in each group (e.g. a tin shed and a raised structure)? "}
              <button type="button" className="font-semibold text-brand-600 underline" onClick={() => update((x) => ({ ...x, mounts: detectedMounts(x.groups, x) }))}>Answer for each panel group</button>
            </p>
          ) : null}
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
            {!d.mounts && (<>
            <div>
              <label className="label" htmlFor="mnt">Panels mounted</label>
              <select id="mnt" className="input" value={d.mounting ?? "elevated"} disabled={ro} onChange={(e) => update((x) => ({ ...x, mounting: e.target.value as "elevated" | "flush" }))}>
                <option value="elevated">Raised structure (air behind)</option>
                <option value="flush">Flush on the roof (hotter)</option>
              </select>
            </div>
            <div>
              <label className="label" htmlFor="rearsurf">Under the panels</label>
              <select id="rearsurf" className="input" value={d.rear?.surface ?? "concrete"} disabled={ro} onChange={(e) => {
                const sf = REAR_SURFACES.find((x) => x.id === e.target.value);
                update((x) => ({ ...x, rear: { ...(x.rear ?? DEFAULT_REAR), surface: e.target.value as RearSurface, albedo: sf ? sf.albedo : (x.rear?.albedo ?? 0.25) } }));
              }}>
                {REAR_SURFACES.map((x) => <option key={x.id} value={x.id}>{x.label} · {x.albedo}</option>)}
                <option value="custom">Custom albedo</option>
              </select>
            </div>
            {d.rear?.surface === "custom" && (
              <div>
                <label className="label" htmlFor="albedo">Roof albedo</label>
                <Num id="albedo" value={d.rear.albedo} min={0.05} max={0.9} step={0.05} disabled={ro} onChange={(n) => update((x) => ({ ...x, rear: { ...(x.rear ?? DEFAULT_REAR), albedo: n } }))} />
              </div>
            )}
            {d.mounting !== "flush" && (
              <div>
                <label className="label" htmlFor="rearh">Panel height above roof</label>
                <Num id="rearh" value={d.rear?.heightM ?? DEFAULT_HEIGHT_M} min={0} max={10} step={0.1} suffix="m" disabled={ro} onChange={(n) => update((x) => ({ ...x, rear: { ...(x.rear ?? DEFAULT_REAR), heightM: n } }))} />
                <p className="mt-0.5 text-[10.5px] text-muted">{p.modelHeightM != null ? `3D model: ${p.modelHeightM} m (middle of the panels)` : p.mountMeasured && d.groups.some((g) => g.mount) && d.groups.every((g) => g.mount !== "elevated") ? "3D model: lying on the roof" : "Not measured in the 3D model"}</p>
              </div>
            )}
            </>)}
            <div>
              <label className="label" htmlFor="la">Lightning arrester</label>
              <select id="la" className="input" value={d.earthing.laType} disabled={ro} onChange={(e) => update((x) => ({ ...x, earthing: { ...x.earthing, laType: e.target.value as "conventional" | "ese" } }))}>
                <option value="conventional">Conventional spike</option>
                <option value="ese">ESE on mast</option>
              </select>
            </div>
            <div>
              <label className="label" htmlFor="earthmat">Earthing conductor</label>
              <select id="earthmat" className="input" value={d.earthing.material ?? "copper"} disabled={ro} onChange={(e) => update((x) => ({ ...x, earthing: { ...x.earthing, material: e.target.value as "copper" | "gi" } }))}>
                <option value="copper">4 mm² Cu green (LA 10 mm² Cu)</option>
                <option value="gi">19 × 3 mm GI strip (DC, AC & LA)</option>
              </select>
            </div>
          </div>
        </section>

        <section className="card p-5">
          <CardHead icon="sun" tone="sun" title="Panel temperature & heat loss" subtitle={`${d.module.make} ${d.module.wp} Wp · ${d.module.tkPmax} %/°C${ucText(r.thermal.uc) ? ` · cooling Uc ${ucText(r.thermal.uc)} W/m²K` : ""} · NOCT ${r.thermal.noct} °C`} chip={<Chip tone={r.thermal.annualLossPct > 8 ? "alert" : "sun"}>−{f1(r.thermal.annualLossPct)} % a year</Chip>} />
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            {[
              ["Rated (25 °C cell, lab)", `${d.module.wp} W`, "Datasheet power at STC"],
              [`Hot ${d.site.maxAmbC} °C day, full sun`, `${r.thermal.hotDay.wpAtHot.toFixed(0)} W`, `Cells ≈ ${r.thermal.hotDay.cellC.toFixed(0)} °C → −${f1(r.thermal.hotDay.lossPct)} %`],
              ["Year average heat loss", `${f1(r.thermal.annualLossPct)} %`, `Estimate assumed ${f1(r.thermal.modelLossPct)} % → ${r.thermal.annualLossPct > r.thermal.modelLossPct ? "a little less" : "a little more"} energy`],
            ].map(([k, v, sub]) => (
              <div key={k} className="rounded-xl bg-slate-50 p-3"><div className="text-[11px] text-muted">{k}</div><div className="num text-xl font-bold text-ink">{v}</div><div className="text-[11px] text-muted">{sub}</div></div>
            ))}
          </div>
          <div className="mt-4 grid grid-cols-12 items-end gap-1" aria-label="Heat loss by month">
            {r.thermal.months.map((mo, i) => {
              const max = Math.max(...r.thermal.months.map((x) => x.lossPct), 1);
              return (
                <div key={i} className="flex flex-col items-center gap-1" title={`Air ${mo.ambC} °C · cells at noon ${mo.cellNoonC} °C · loss ${f1(mo.lossPct)} %`}>
                  <span className="text-[9.5px] tabular-nums text-muted">{f1(mo.lossPct)}</span>
                  <div className="w-full rounded-t bg-gradient-to-t from-sun-400 to-alert-500" style={{ height: `${Math.max(4, (mo.lossPct / max) * 70).toFixed(1)}px` }} />
                  <span className="text-[10px] text-muted">{"JFMAMJJASOND"[i]}</span>
                  <span className="text-[9.5px] tabular-nums text-slate-500">{mo.cellNoonC}°</span>
                </div>
              );
            })}
          </div>
          <p className="mt-2 text-[11px] text-muted">Bars: % of energy lost to heat each month. Numbers below: cell temperature at noon. Panels run 20–30 °C hotter than the air; every °C above 25 °C costs {Math.abs(d.module.tkPmax)} % of power.
            {" "}PVsyst thermal model: cell = air + 0.9 × sunlight × (1 − efficiency) ÷ Uc, with Uc by mounting (flush 20, low rack 25, raised 29 W/m²K){r.thermal.noctLossPct !== undefined ? `; the NOCT model would give ${f1(r.thermal.noctLossPct)} % (comparison only)` : ""}.</p>
        </section>

        {yld && yld.chain.length > 0 && (
          <section className="card p-5">
            <CardHead icon="layers" tone="energy" title="Loss diagram" subtitle="From sunlight on the ground to units at the meter, per kWp a year, in PVsyst order — every loss counted once" chip={<Chip tone="energy">PR {yld.pr !== null ? yld.pr.toFixed(2) : "–"}</Chip>} />
            <div className="mt-3 text-sm"><LossDiagram chain={yld.chain} kwp={yld.kwp} p50={yld.perKwp} /></div>
            <div className="mt-4 rounded-xl bg-slate-50 p-3"><LossSummaryTable chain={yld.chain} p50={yld.perKwp} kwp={yld.kwp} /></div>
            <div className="mt-3 grid gap-2 sm:grid-cols-3">
              {[["Expected year (P50)", `${n0(yld.p50)} units`, `${n0(yld.perKwp)} per kWp`], ["Poor year (P90)", `${n0(yld.p90)} units`, "1 year in 10 makes less"], ["Before the design", `${n0(yld.base)} units`, "the estimate × this kWp"]].map(([k, v, sub]) => (
                <div key={k} className="rounded-xl bg-slate-50 p-3"><div className="text-[11px] text-muted">{k}</div><div className="num text-lg font-bold text-ink">{v}</div><div className="text-[11px] text-muted">{sub}</div></div>
              ))}
            </div>
            {(rules.rules === undefined || rules.rules >= 3) && yld.kwp > 0 && <div className="mt-3"><PxxTable rows={pxxRows({ annual: { clean: yld.perKwp, p90: yld.p90 / yld.kwp }, performanceRatio: yld.pr }, p.energy?.assumptions?.uncertainty)} kwp={yld.kwp} /></div>}
            {p.energy?.migratedFrom ? <p className="mt-2 text-[11px] text-sun-600">Figures converted from the older model; re-process the design for final figures.</p> : null}
          </section>
        )}
      </div>

      {/* ------------------------------------------------ right: live result */}
      <aside className="space-y-5 lg:sticky lg:top-20 lg:self-start lg:max-h-[calc(100dvh-6rem)] lg:overflow-y-auto lg:pb-2">
        <section className="card overflow-hidden">
          <div className={`px-5 py-4 ${r.score === "fail" ? "bg-alert-50" : r.score === "warn" ? "bg-sun-50" : "bg-money-50"}`}>
            <div className="flex items-center gap-2">
              <span className={`h-2.5 w-2.5 rounded-full ${score.dot}`} />
              <span className="text-sm font-semibold text-ink">{r.score === "ok" ? "All checks pass" : r.score === "warn" ? "Works, with notes" : "Needs changes before saving"}</span>
            </div>
            <div className="mt-3 grid grid-cols-3 gap-2">
              {[["DC", `${r.dcKwp.toFixed(2)}`, "kWp"], ["AC", `${r.acKw}`, "kW"], ["DC/AC", r.dcAcRatio.toFixed(2), ""]].map(([k, v, u]) => (
                <div key={k}><div className="text-[11px] text-muted">{k}</div><div className="num text-xl font-bold text-ink">{v}<span className="ml-0.5 text-xs font-semibold text-muted">{u}</span></div></div>
              ))}
            </div>
            <div className="mt-1 text-[11px] text-muted">{r.panelsUsed} of {p.panelsAvailable || totalPanels} panels in strings</div>
          </div>
          <div className="space-y-1.5 px-5 py-4">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-muted">Losses</div>
            {r.losses.map((l) => (
              <div key={l.label} className="flex items-baseline justify-between gap-3 text-sm">
                <span className="min-w-0 text-slate-600" title={l.note}>{l.label}</span>
                <span className={`shrink-0 tabular-nums font-semibold ${l.pct > 3 ? "text-alert-600" : l.pct <= -0.05 ? "text-money-600" : "text-ink"}`}>{lossPctText(l.pct)}</span>
              </div>
            ))}
            {total && (
              <div className="flex items-baseline justify-between gap-3 border-t border-slate-100 pt-1.5 text-sm font-semibold text-ink">
                <span className="min-w-0">{LOSS_TOTAL_LABEL}</span><span className="shrink-0 tabular-nums">{lossPctText(total.totalPct)}</span>
              </div>
            )}
            {r.bifacial.gainPct > 0 && !total && (
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span className="min-w-0 truncate text-money-600" title={r.bifacial.note}>Bifacial rear gain</span>
                <span className="tabular-nums font-semibold text-money-600">+{f1(r.bifacial.gainPct)} %</span>
              </div>
            )}
            {yld && (
              <div className="mt-3 rounded-xl bg-energy-50 p-3">
                <div className="text-[11px] text-energy-600">Expected generation (P50, an average year)</div>
                <div className="num text-2xl font-bold text-ink">{n0(yld.adjusted)}<span className="ml-1 text-xs font-semibold text-muted">units / year</span></div>
                <div className="text-[11px] text-muted">≈ {n0(yld.adjusted / 12)} a month · poor year, 1 in 10 (P90): {n0(yld.p90)}{yld.pr !== null ? ` · PR ${yld.pr.toFixed(2)}` : ""}</div>
                <div className="text-[11px] text-muted">{n0(yld.base)} before the design&apos;s own losses (module data, strings, inverter)</div>
              </div>
            )}
            {r.battery && (
              <div className="mt-3 rounded-xl bg-money-50 p-3" data-battery-summary>
                <div className="text-[11px] text-money-600">Battery {r.battery.nomKwh.toFixed(2)} kWh · {r.battery.usableKwh.toFixed(2)} kWh usable</div>
                <div className="num text-2xl font-bold text-ink">{r.battery.backupHoursGuaranteed.toFixed(1)}<span className="ml-1 text-xs font-semibold text-muted">h backup at {r.battery.backup.criticalKw} kW</span></div>
                <div className="text-[11px] text-muted">{r.battery.backupHoursFull.toFixed(1)} h from full{r.battery.sim ? ` · load met by solar ${Math.round(r.battery.sim.annual.solarFractionPct)} %` : ""}</div>
              </div>
            )}
          </div>
          {!ro && (
            <div className="border-t border-slate-100 px-5 py-4">
              <button type="button" className="btn-primary w-full py-3" disabled={busy || !dirty || !sizeFit.ok} onClick={save}>{busy ? "Saving…" : !sizeFit.ok ? "Panel size doesn't match the design" : dirty ? "Save electrical design" : "Saved"}</button>
              {r.score === "fail" && <p className="mt-2 text-center text-[11px] text-alert-600">You can save, but fix the failed checks before installation.</p>}
              {msg && <p className={`mt-2 rounded-lg p-2 text-xs ${msg.ok ? "bg-money-50 text-money-600" : "bg-alert-50 text-alert-600"}`}>{msg.text}</p>}
            </div>
          )}
          {p.locked && <p className="border-t border-slate-100 px-5 py-3 text-xs text-sun-600">This version is approved and locked.</p>}
        </section>

        <section className="card p-5">
          <div className="flex items-center justify-between"><h2 className="text-[15px] font-semibold text-ink">Design checks</h2>
            <span className="text-xs text-muted">{r.checks.filter((c) => c.level === "fail").length} fail · {r.checks.filter((c) => c.level === "warn").length} note</span></div>
          <ul className="mt-3 max-h-[520px] space-y-2.5 overflow-y-auto pr-1">
            {r.checks.map((c, i) => (
              <li key={i} className="flex gap-2.5">
                <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${LV[c.level].dot}`} />
                <div className="min-w-0"><div className="text-[13px] font-semibold text-ink">{c.title}</div><div className="text-xs text-muted">{c.detail}</div></div>
              </li>
            ))}
          </ul>
        </section>
      </aside>
    </div>

      {/* ------------------------------------------------ full width: SLD, earthing, BOM */}
      {plan && (
        <section className="card min-w-0 p-5">
          <CardHead icon="grid" tone="navy" title="String layout" subtitle="Top view, north up. Each panel shows string · position in the wiring order — the installer follows these numbers. Also in the PDF." chip={plan.unassigned ? <Chip tone="sun">{plan.unassigned} panels not connected</Chip> : <Chip tone="money">All panels connected</Chip>} />
          <div className="mt-4 rounded-2xl bg-white p-2 ring-1 ring-slate-100">
            <StringPlanView plan={plan} shade={ss?.panelPct} className="mx-auto block max-h-[560px] w-full" />
          </div>
          <div className="mt-3"><StringLegend plan={plan} /></div>
        </section>
      )}
      {ss && (
        <section className="card min-w-0 p-5">
          <CardHead icon="sun" tone="sun" title="Shading by string" subtitle="Panels in a string are in series: one shaded panel holds back the whole string, or its bypass diodes switch it out. So the loss is counted string by string, not panel by panel." chip={<Chip tone={ss.stringLossPct > SHADE_LIMITS.high ? "alert" : ss.stringLossPct >= SHADE_LIMITS.good ? "sun" : "money"}>{ss.stringLossPct.toFixed(1)} % lost</Chip>} />
          {ss.months && ss.stringLossPct >= SHADE_LIMITS.good ? (
            <p className="mt-3 rounded-xl bg-sun-50 p-3 text-xs text-sun-600">
              Shade costs these strings {ss.stringLossPct.toFixed(1)} % a year, up to <b>{Math.max(...ss.months).toFixed(1)} % in {MONTHS[ss.months.indexOf(Math.max(...ss.months))]}</b>.{ss.panelLevel && ss.stringLossPct - ss.panelLevel.yearPct >= 0.5 ? ` With a micro-inverter or optimiser on every panel it would be about ${ss.panelLevel.yearPct.toFixed(1)} %.` : ""}
            </p>
          ) : null}
          <div className="mt-4"><StringShadeTable ss={ss} plan={plan} /></div>
          <p className="mt-3 text-[11px] text-muted">Year average on clear and cloudy days with long-term weather, from the 3D model&apos;s shade on each panel&apos;s three bypass-diode sections, half hour by half hour. &quot;Extra&quot; is what series wiring adds to the panel-by-panel loss; the expected generation includes it. The inverter is taken to work at the best point; under partial shade a real one can stay at a lower one for a while. Figures are in light on the panels; the project page shows them in units at the meter, which can differ by a few tenths. To cut it, put the shaded panels on their own string / MPPT, move them out of the shade, or use optimisers.{ss.fullCell ? " This module has full cells: a shadow costs it more than a half-cut module." : ""}</p>
        </section>
      )}
      <section className="card min-w-0 p-5">
        <CardHead icon="bolt" tone="money" title="Connection diagram" subtitle="How everything is wired, with this design's equipment and ratings. Also in the PDF report and the customer link." />
        <div className="mt-4 overflow-x-auto rounded-2xl bg-white ring-1 ring-slate-100">
          <ConnectionView dia={conn} className="block w-full min-w-[860px]" />
        </div>
      </section>
      <section className="card min-w-0 p-5">
        <CardHead icon="bolt" tone="sun" title="Single line diagram" subtitle="Updates as you change the inverter and strings. Also in the PDF report." chip={<button type="button" className="btn-secondary px-3 py-1.5 text-xs" onClick={downloadSvg}>Download SVG</button>} />
        <div className="mt-4 overflow-x-auto rounded-2xl bg-white ring-1 ring-slate-100">
          <SldView sld={sld} className="block w-full min-w-[860px]" />
        </div>
      </section>

      <section className="card min-w-0 p-5">
        <CardHead icon="shield" tone="money" title="Earthing plan" subtitle="Three separate pits — where each part is earthed" />
        <div className="mt-4 grid gap-3 md:grid-cols-3">
          {r.earthing.map((e, i) => (
            <div key={e.pit} className={`rounded-2xl border p-4 ${i === 2 ? "border-violet-300 bg-violet-50/40" : "border-money-500/30 bg-money-50/40"}`}>
              <div className={`text-sm font-bold ${i === 2 ? "text-violet-700" : "text-money-600"}`}>{e.pit}</div>
              <div className="text-xs text-muted">{e.purpose}</div>
              <ul className="mt-2 space-y-1 text-[13px] text-ink">{e.connects.map((c) => <li key={c} className="flex gap-2"><span className="text-muted">•</span>{c}</li>)}</ul>
              <div className="mt-2 text-[11px] text-muted">{e.conductor}</div>
            </div>
          ))}
        </div>
        <div className="mt-5 grid gap-5 md:grid-cols-2">
          <div>
            <h3 className="text-sm font-semibold text-ink">Protection</h3>
            <dl className="mt-2 divide-y divide-slate-100 text-[13px]">
              {([["DC isolator", r.protection.dcIsolator], ...(r.protection.fuses ? [["String fuses", r.protection.fuses]] : []), ["DC SPD", r.protection.dcSpd], [`AC ${breakerOf(r.protection.acMcb).kind}`, r.protection.acMcb], ...(r.protection.acMain ? [["AC main", r.protection.acMain]] : []), ["AC SPD", r.protection.acSpd], ["RCCB", r.protection.rccb],
                ...(r.protection.batteryBreaker ? [["Battery breaker", r.protection.batteryBreaker]] : []), ...(r.protection.backupMcb ? [["Backup MCB", r.protection.backupMcb]] : []),
                ...(r.protection.backupRccb ? [["Backup RCCB", r.protection.backupRccb]] : []), ...(r.protection.changeover ? [["Changeover", r.protection.changeover]] : [])] as [string, string][]).map(([k, v]) => (
                <div key={k} className="flex gap-3 py-1.5"><dt className="w-24 shrink-0 text-muted">{k}</dt><dd className="text-ink">{v}</dd></div>
              ))}
            </dl>
          </div>
          <div>
            <h3 className="text-sm font-semibold text-ink">Cables</h3>
            <dl className="mt-2 divide-y divide-slate-100 text-[13px]">
              {r.cables.map((c) => (
                <div key={c.label} className="py-1.5"><dt className="flex justify-between text-muted"><span>{c.label}</span>{c.lengthM ? <span className="tabular-nums">{c.lengthM} m · drop {c.dropPct.toFixed(2)} %</span> : null}</dt><dd className="text-ink">{c.spec}</dd></div>
              ))}
            </dl>
          </div>
        </div>
      </section>

      <section className="card min-w-0 p-5">
        <CardHead icon="folder" tone="navy" title="Indicative bill of materials" subtitle="Main items only — the final BOM is made after the project is confirmed" />
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[620px] text-left text-[13px]">
            <thead><tr className="border-b border-slate-200 text-[11px] uppercase tracking-wide text-muted"><th className="py-2 pr-3">#</th><th className="py-2 pr-3">Item</th><th className="py-2 pr-3">Specification</th><th className="py-2 text-right">Qty</th></tr></thead>
            <tbody>
              {r.bom.map((b, i) => (
                <tr key={b.item} className="border-b border-slate-100"><td className="py-2 pr-3 text-muted">{i + 1}</td><td className="py-2 pr-3 font-medium text-ink">{b.item}</td><td className="py-2 pr-3 text-slate-600">{b.spec}</td><td className="py-2 text-right tabular-nums text-ink">{b.qty} {b.unit}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

/** Does the bifacial rear side add anything here, and how much. */
function BifacialBox({ r, yearUnits }: { r: BifacialResult; yearUnits: number | null }) {
  const extra = (pct: number) => (yearUnits ? ` ≈ ${n0((yearUnits / (1 + r.gainPct / 100)) * (pct / 100))} units a year` : "");
  const tone = r.bifacial && !r.flush ? "bg-money-50 text-money-600" : r.bifacial ? "bg-sun-50 text-sun-600" : "bg-slate-50 text-slate-600";
  return (
    <div className={`mt-3 rounded-xl p-3 text-xs ${tone}`}>
      <div className="flex items-center justify-between gap-2">
        <b>{r.bifacial ? (r.flush ? "Bifacial — but no rear gain here" : `Bifacial rear gain: +${r.gainPct.toFixed(1)} %${extra(r.gainPct)}`) : "Monofacial module — no rear gain"}</b>
        {r.bifacial && <span className="shrink-0 text-[10.5px] opacity-80">bifaciality {Math.round(r.phi * 100)} %</span>}
      </div>
      <p className="mt-1">{r.note}</p>
      {r.bifacial && !r.flush && (
        <p className="mt-1 opacity-90">
          Roof albedo {r.albedo} · {r.heightM.toFixed(1)} m high{r.measured ? " (from the 3D model)" : " (default — not measured)"}.
          {r.albedo < 0.5 && <> With a white reflective roof coating: <b>+{r.ifWhite.toFixed(1)} %</b>.</>}
          {r.heightM < 1.5 && <> At 2 m height: <b>+{r.if2m.toFixed(1)} %</b>.</>}
        </p>
      )}
      {r.bifacial && r.flush && <p className="mt-1">On a raised structure (about 2 m) the rear would add about <b>+{r.if2m.toFixed(1)} %</b>.</p>}
      {!r.bifacial && !r.flush && r.ifBifacial >= 1 && <p className="mt-1">A bifacial module (bifaciality 80 %) on this structure would add about <b>+{r.ifBifacial.toFixed(1)} %</b>{extra(r.ifBifacial)}.</p>}
    </div>
  );
}
