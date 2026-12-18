"use client";
// Bulk import of PVsyst files: many .PAN (modules) and .OND (inverters) at once, or a .zip of them as
// manufacturers send it. Batteries (PVsyst files have none) come as .json: one battery spec or a list of them. Every file is read in the browser. New ones are saved straight away; a file whose
// make and model are already in the list is shown with what would change, and replaces the saved one only
// after the person says yes ("Overwrite").
import { useState } from "react";
import { useRouter } from "next/navigation";
import { unzipSync } from "fflate";
import { parsePvsyst } from "@/lib/engineering/pvsyst";
import { batterySpecSchema, inverterSpecSchema, moduleSpecSchema } from "@/lib/engineering/schema";
import { Chip } from "@/components/ui/kit";
import type { EqItem } from "./EquipmentAdmin";

type Kind = "module" | "inverter" | "battery";
export type KindItem = EqItem & { kind: Kind };

interface Row {
  file: string; kind: Kind | null; spec: Record<string, unknown>;
  status: "new" | "update" | "error"; error?: string; missing: string[]; guessed: string[]; include: boolean;
  /** The file contradicts itself and a value was corrected (e.g. its phase). */
  warnings: string[];
  /** What the list has now, for an update. */
  old?: Record<string, unknown>;
  /** Result of saving. */
  saved?: "added" | "updated" | "exists" | "error"; saveError?: string;
}

/** Values worth showing when a file would replace a saved entry: [key, label, format]. */
const DIFF: Record<Kind, [string, string, ((v: unknown) => string)?][]> = {
  inverter: [["phase", "Phase", (v) => (v === 3 ? "three" : v === 1 ? "single" : "—")], ["acKw", "AC kW"], ["acV", "AC volts"], ["maxAcA", "Max AC A"], ["maxDcV", "Max DC V"], ["mpptMinV", "MPPT min V"], ["mpptMaxV", "MPPT max V"],
    ["startV", "Start V"], ["mpptCount", "MPPTs"], ["stringsPerMppt", "Strings / MPPT"], ["maxInputA", "A / MPPT"], ["maxIscA", "Isc / MPPT"], ["effPct", "Max eff. %"], ["euroEffPct", "Euro eff. %"], ["maxDcKw", "Max PV kWp"]],
  module: [["wp", "Wp"], ["tech", "Technology"], ["voc", "Voc"], ["isc", "Isc"], ["vmp", "Vmp"], ["imp", "Imp"], ["tkVoc", "Voc coeff."], ["tkPmax", "Pmax coeff."], ["tkIsc", "Isc coeff."],
    ["lengthMm", "Length mm"], ["widthMm", "Width mm"], ["weightKg", "Weight kg"], ["maxSystemV", "Max system V"], ["bifaciality", "Bifaciality"], ["dcr", "DCR", (v) => (v ? "yes" : "no")]],
  battery: [["chem", "Chemistry"], ["bus", "Bus"], ["nomV", "Nominal V"], ["ah", "Ah"], ["kwh", "kWh"], ["dodPct", "Depth %"], ["maxChargeA", "Charge A"], ["maxDischargeA", "Discharge A"],
    ["rtePct", "Round trip %"], ["cycles", "Cycles"], ["warrantyYears", "Warranty years"], ["parallelMax", "Max in parallel"], ["seriesMax", "Max in series"]],
};
const fmtV = (v: unknown) => (v === undefined || v === null || v === "" ? "—" : String(v));
/** "Phase: three → single", … and how many other values the file adds or changes. */
export function changes(r: Pick<Row, "kind" | "spec" | "old">): { lines: string[]; more: number } {
  if (!r.kind || !r.old) return { lines: [], more: 0 };
  const lines: string[] = [];
  const shown = new Set(DIFF[r.kind].map(([k]) => k));
  for (const [k, label, f] of DIFF[r.kind]) {
    const a = r.old[k], b = r.spec[k];
    if (JSON.stringify(a) !== JSON.stringify(b)) lines.push(`${label}: ${(f ?? fmtV)(a)} → ${(f ?? fmtV)(b)}`);
  }
  const more = Object.keys(r.spec).filter((k) => !shown.has(k) && JSON.stringify(r.old![k]) !== JSON.stringify(r.spec[k])).length;
  return { lines, more };
}

const decode = (b: Uint8Array) => new TextDecoder("windows-1252").decode(b);
const isPvsyst = (n: string) => /\.(pan|ond|json)$/i.test(n);

/** Reads the chosen files (and .pan / .ond files inside .zip files). */
async function readFiles(files: File[]): Promise<{ name: string; text: string }[]> {
  const out: { name: string; text: string }[] = [];
  for (const f of files) {
    const buf = new Uint8Array(await f.arrayBuffer());
    if (/\.zip$/i.test(f.name)) {
      const z = unzipSync(buf, { filter: (e) => isPvsyst(e.name) && !e.name.startsWith("__MACOSX") });
      for (const [name, data] of Object.entries(z)) out.push({ name: name.split("/").pop() ?? name, text: decode(data) });
    } else out.push({ name: f.name, text: decode(buf) });
  }
  return out;
}

/** Battery specs in a .json file: one spec, a list, or { items: [...] }; kWh from V × Ah when missing. */
function batteryRows(f: { name: string; text: string }, all: KindItem[]): Row[] {
  const j = JSON.parse(f.text) as unknown;
  const list = Array.isArray(j) ? j : j && typeof j === "object" && Array.isArray((j as { items?: unknown }).items) ? (j as { items: unknown[] }).items : [j];
  return list.slice(0, 500).map((it, i) => {
    const file = list.length > 1 ? `${f.name} #${i + 1}` : f.name;
    const raw = (it && typeof it === "object" ? ((it as { spec?: unknown }).spec ?? it) : {}) as Record<string, unknown>;
    const kind = (it as { kind?: unknown })?.kind;
    if (kind !== undefined && kind !== "battery") return { file, kind: null, spec: {}, status: "error" as const, error: "Only batteries can be imported from .json — use .PAN / .OND files for modules and inverters.", missing: [], guessed: [], include: false, warnings: [] };
    const spec: Record<string, unknown> = { source: "datasheet", ...raw };
    if (spec.kwh === undefined && typeof spec.nomV === "number" && typeof spec.ah === "number") spec.kwh = Math.round(spec.nomV * spec.ah / 10) / 100;
    const ex = all.find((x) => x.kind === "battery" && x.make.toLowerCase() === String(spec.make ?? "").toLowerCase() && x.model.toLowerCase() === String(spec.model ?? "").toLowerCase());
    const v = batterySpecSchema.safeParse(spec);
    const issue = v.success ? undefined : v.error.issues[0];
    return {
      file, kind: "battery" as const, spec, status: v.success ? (ex ? "update" as const : "new" as const) : "error" as const,
      error: issue ? `${issue.path.length ? `${issue.path.join(".")}: ` : ""}${issue.message}` : undefined,
      missing: [], guessed: [], include: v.success, warnings: [], old: ex ? (ex.spec as unknown as Record<string, unknown>) : undefined,
    };
  });
}

export function rowsFrom(files: { name: string; text: string }[], all: KindItem[]): Row[] {
  const rows: Row[] = [];
  const seen = new Map<string, number>();
  for (const f of files) {
    if (/\.json$/i.test(f.name)) {
      try {
        for (const r of batteryRows(f, all)) {
          const k = `battery|${String(r.spec.make).toLowerCase()}|${String(r.spec.model).toLowerCase()}`;
          if (r.kind && seen.has(k)) rows[seen.get(k)!].include = false;
          if (r.kind) seen.set(k, rows.length);
          rows.push(r);
        }
      } catch (e) {
        rows.push({ file: f.name, kind: null, spec: {}, status: "error", error: `Not a battery .json file: ${e instanceof Error ? e.message : String(e)}`, missing: [], guessed: [], include: false, warnings: [] });
      }
      continue;
    }
    try {
      const p = parsePvsyst(f.text, f.name);
      const clean = Object.fromEntries(Object.entries(p.spec).filter(([, v]) => v !== undefined && v !== "")) as Record<string, unknown>;
      const ex = all.find((i) => i.kind === p.kind && i.make.toLowerCase() === String(clean.make ?? "").toLowerCase() && i.model.toLowerCase() === String(clean.model ?? "").toLowerCase());
      const old = (ex?.spec ?? {}) as unknown as Record<string, unknown>;
      const guessed = p.guessed.filter((g) => !g.startsWith("DCR")); // DCR is chosen with the checkbox
      let spec: Record<string, unknown>;
      if (p.kind === "module") {
        // a PAN file can't say whether a module is DCR, and its technology name is coarse: keep what the list has
        spec = { cells: "", ...old, ...clean, ...(ex ? { dcr: old.dcr ?? false, tech: old.tech ?? clean.tech, cells: old.cells || clean.cells } : {}) };
        if (spec.weightKg === undefined) { spec.weightKg = 28; guessed.push("Weight (28 kg)"); }
      } else spec = { ...old, ...clean };
      const v = (p.kind === "module" ? moduleSpecSchema : inverterSpecSchema).safeParse(spec);
      const k = `${p.kind}|${String(spec.make).toLowerCase()}|${String(spec.model).toLowerCase()}`;
      if (seen.has(k)) rows[seen.get(k)!].include = false; // the same model twice: the later file wins
      seen.set(k, rows.length);
      rows.push({
        file: f.name, kind: p.kind, spec, status: v.success ? (ex ? "update" : "new") : "error",
        error: v.success ? undefined : p.missing.length ? `Not in the file: ${p.missing.join(", ")}` : v.error.issues[0]?.message,
        missing: p.missing, guessed, include: v.success, warnings: p.warnings, old: ex ? old : undefined,
      });
    } catch (e) {
      rows.push({ file: f.name, kind: null, spec: {}, status: "error", error: e instanceof Error ? e.message : String(e), missing: [], guessed: [], include: false, warnings: [] });
    }
  }
  return rows;
}

const summary = (r: Row) => {
  const s = r.spec;
  if (r.kind === "module") return `${s.wp ?? "?"} Wp · ${s.tech ?? ""} · Voc ${s.voc ?? "?"} V · Isc ${s.isc ?? "?"} A · ${s.lengthMm ?? "?"}×${s.widthMm ?? "?"} mm`;
  if (r.kind === "inverter") return `${s.acKw ?? "?"} kW · ${s.phase === 3 ? "3-ph" : "1-ph"} · ${s.mpptCount ?? "?"} MPPT · ${s.mpptMinV ?? "?"}–${s.mpptMaxV ?? "?"} V`;
  if (r.kind === "battery") return `${s.nomV ?? "?"} V · ${s.ah ?? "?"} Ah · ${s.kwh ?? "?"} kWh · ${s.chem ?? "?"}`;
  return "";
};

export function BulkImport({ all, onEdit, kind }: { all: KindItem[]; kind?: Kind; onEdit?: (kind: Kind, spec: Record<string, unknown>, check: { missing: string[]; guessed: string[]; warnings?: string[] }) => void }) {
  const bat = kind === "battery";
  const router = useRouter();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [dcr, setDcr] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  /** Files read that match saved entries: waiting for "Overwrite" or "Keep the old ones". */
  const [ask, setAsk] = useState<Row[] | null>(null);

  // pick the files → read them → save the new ones; files already in the list wait for a yes to overwrite
  async function choose(list: FileList | null) {
    if (!list?.length) return;
    setMsg(null); setRows(null); setAsk(null); setBusy("Reading files…");
    try {
      const files = await readFiles(Array.from(list));
      if (!files.length) { setBusy(null); setMsg({ ok: false, text: bat ? "No battery .json files found." : "No .PAN or .OND files found." }); return; }
      const read = rowsFrom(files, all).map((r) => (r.kind === "module" && r.status === "new" && dcr ? { ...r, spec: { ...r.spec, dcr: true } } : r));
      const go = read.filter((r) => r.include && r.status !== "error");
      if (!go.length) { setBusy(null); setRows(read); setMsg({ ok: false, text: "None of the files could be imported." }); return; }
      if (go.some((r) => r.status === "update")) { setBusy(null); setRows(read); setAsk(read); return; }
      await save(read, false);
    } catch (e) { setBusy(null); setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) }); }
  }

  /** Saves the readable rows; files of saved entries only when overwrite is true. */
  async function save(read: Row[], overwrite: boolean) {
    setAsk(null);
    const go = read.filter((r) => r.include && r.status !== "error" && (overwrite || r.status === "new"));
    const keep = (r: Row) => r.include && r.status === "update" && !overwrite;
    const kept = read.filter(keep);
    let done: Row[] = read.map((r) => (keep(r) ? { ...r, saved: "exists" as const } : r));
    let added = 0, updated = 0;
    if (go.length) {
      setBusy(`Saving ${go.length} item${go.length === 1 ? "" : "s"}…`);
      try {
        const res = await fetch("/api/team/equipment/bulk", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ overwrite, items: go.map((r) => ({ kind: r.kind, spec: r.spec })) }) });
        const j = await res.json().catch(() => ({}));
        setBusy(null);
        if (!res.ok) { setRows(read); setMsg({ ok: false, text: j.error ?? "Could not import" }); return; }
        const results = j.results as { status: "added" | "updated" | "exists" | "error"; error?: string }[];
        const by = new Map(go.map((r, i) => [r, results[i]]));
        done = done.map((r, i) => { const x = by.get(read[i]); return x ? { ...r, saved: x.status, saveError: x.error } : r; });
        added = j.added; updated = j.updated;
      } catch (e) { setBusy(null); setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) }); return; }
    }
    setBusy(null);
    const ok = (r: Row) => r.saved === "added" || r.saved === "updated" || r.saved === "exists";
    setRows([...done.filter((r) => !ok(r)), ...done.filter(ok)]);
    const bad = done.filter((r) => !ok(r)).length;
    setMsg({ ok: !bad, text: `${added} added, ${updated} overwritten${kept.length ? `, ${kept.length} kept as they were` : ""}${bad ? ` · ${bad} file${bad === 1 ? "" : "s"} not imported — see below` : ""}.` });
    router.refresh();
  }

  const tone = (r: Row) => (r.saved === "added" ? "money" : r.saved === "updated" || r.saved === "exists" ? "energy" : "alert") as "money" | "energy" | "alert";
  const label = (r: Row) => (r.saved === "added" ? "Added" : r.saved === "updated" ? "Overwritten" : r.saved === "exists" ? "Kept the old one" : r.include || r.status === "error" ? "Not imported" : "Skipped (same model twice)");
  const updates = ask?.filter((r) => r.include && r.status === "update") ?? [];
  const news = ask?.filter((r) => r.include && r.status === "new") ?? [];

  return (
    <>
      {!bat && (
        <label className="flex items-center gap-1.5 text-xs text-slate-600" title="A .PAN file can't say whether a module is DCR">
          <input type="checkbox" className="h-4 w-4 accent-brand-600" checked={dcr} onChange={(e) => setDcr(e.target.checked)} />New modules are DCR
        </label>
      )}
      {bat ? (
        <label className={`btn-secondary cursor-pointer ${busy ? "pointer-events-none opacity-60" : ""}`} title="A .json file with one battery's datasheet values, or a list of them (same fields as the form)">
          {busy ?? "Import battery .json"}
          <input type="file" multiple className="hidden" accept=".json,.JSON,.zip,.ZIP" onChange={(e) => { choose(e.target.files); e.target.value = ""; }} />
        </label>
      ) : (
        <label className={`btn-secondary cursor-pointer ${busy ? "pointer-events-none opacity-60" : ""}`} title="Choose many .PAN / .OND files at once, or the manufacturer's .zip — all are imported">
          {busy ?? "Import .PAN / .OND / .zip"}
          <input type="file" multiple className="hidden" accept=".pan,.PAN,.ond,.OND,.zip,.ZIP" onChange={(e) => { choose(e.target.files); e.target.value = ""; }} />
        </label>
      )}
      {ask && (
        <div role="alertdialog" aria-labelledby="ow-title" className="basis-full rounded-2xl bg-sun-50 p-4 ring-1 ring-sun-400/60">
          <p id="ow-title" className="text-sm font-semibold text-ink">
            {updates.length === 1 ? "This file is already in the list." : `${updates.length} of these files are already in the list.`} Overwrite the saved {updates.length === 1 ? "one" : "ones"} with the new file?
          </p>
          <p className="mt-0.5 text-xs text-muted">Designs saved earlier keep their own copy of the old values; new designs and the 3D quote use the new ones.{news.length ? ` ${news.length} new file${news.length === 1 ? " is" : "s are"} added either way.` : ""}</p>
          <ul className="mt-2 max-h-[300px] space-y-2 overflow-y-auto">
            {updates.map((r) => { const c = changes(r); return (
              <li key={r.file} className="rounded-lg bg-white p-2 text-xs ring-1 ring-slate-200">
                <div className="font-semibold text-ink">{String(r.spec.make ?? "")} {String(r.spec.model ?? "")} <span className="font-normal text-muted">· {r.file}</span></div>
                {c.lines.length ? <ul className="mt-1 list-disc pl-4 text-ink">{c.lines.map((l) => <li key={l}>{l}</li>)}</ul> : <div className="mt-1 text-muted">The main values are the same.</div>}
                {c.more > 0 && <div className="mt-0.5 text-muted">and {c.more} more value{c.more === 1 ? "" : "s"} from the file (efficiency curve, sizes, …)</div>}
                {r.warnings.map((w) => <div key={w} className="mt-1 text-sun-600">⚠ {w}</div>)}
              </li>
            ); })}
          </ul>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className="btn-primary" onClick={() => save(ask, true)}>Overwrite {updates.length === 1 ? "it" : `all ${updates.length}`}</button>
            <button type="button" className="btn-secondary" onClick={() => save(ask, false)}>{news.length ? "Keep the old ones, add only the new" : "Keep the old one"}</button>
            <button type="button" className="btn-ghost" onClick={() => { setAsk(null); setRows(null); }}>Cancel</button>
          </div>
        </div>
      )}
      {(msg || (rows && !ask)) && (
        <div className="basis-full rounded-2xl bg-canvas p-4 ring-1 ring-black/5">
          {msg && <p className={`rounded-lg p-2 text-xs font-semibold ${msg.ok ? "bg-money-50 text-money-600" : "bg-alert-50 text-alert-600"}`}>{msg.text}</p>}
          {rows && !ask && (
            <ul className="mt-2 max-h-[360px] divide-y divide-slate-200/70 overflow-y-auto">
              {rows.map((r, i) => (
                <li key={i} className="flex flex-wrap items-start gap-2 py-1.5">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-ink">
                      {r.kind ? `${String(r.spec.make ?? "?")} ${String(r.spec.model ?? "")}` : r.file}
                      <Chip tone={tone(r)}>{label(r)}</Chip>
                      {r.kind && <span className="text-[11px] font-normal text-muted">{r.kind === "module" ? "Module" : r.kind === "battery" ? "Battery" : "Inverter"}{r.kind === "module" && r.spec.dcr ? " · DCR" : ""}</span>}
                    </div>
                    <div className="truncate text-xs text-muted">{r.kind ? `${summary(r)} · ${r.file}` : ""}</div>
                    {(r.error || r.saveError) && <div className="text-xs text-alert-600">{r.error ?? r.saveError}</div>}
                    {r.warnings.map((w) => <div key={w} className="text-[11px] text-sun-600">⚠ {w}</div>)}
                    {r.saved && r.guessed.length > 0 && <div className="text-[11px] text-sun-600">Typical value used — check with Edit: {r.guessed.join(", ")}</div>}
                  </div>
                  {onEdit && r.kind && (!r.saved || r.saved === "exists") && <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => onEdit(r.kind!, r.spec, { missing: r.missing, guessed: r.guessed, warnings: r.warnings })}>{r.saved === "exists" ? "Review & overwrite" : "Fill in & save"}</button>}
                </li>
              ))}
            </ul>
          )}
          <button type="button" className="btn-ghost mt-2 px-2 py-1 text-xs" onClick={() => { setRows(null); setMsg(null); setAsk(null); }}>Close</button>
        </div>
      )}
    </>
  );
}
