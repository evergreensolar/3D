"use client";
// Bulk import of PVsyst files: many .PAN (modules) and .OND (inverters) at once, or a .zip of them as
// manufacturers send it. Every file is read in the browser and listed for review — new, update (same make
// and model already in the list) or not readable — then the ticked ones are saved in one go.
import { useState } from "react";
import { useRouter } from "next/navigation";
import { unzipSync } from "fflate";
import { parsePvsyst } from "@/lib/engineering/pvsyst";
import { inverterSpecSchema, moduleSpecSchema } from "@/lib/engineering/schema";
import { Chip } from "@/components/ui/kit";
import type { EqItem } from "./EquipmentAdmin";

type Kind = "module" | "inverter";
export type KindItem = EqItem & { kind: Kind };

interface Row {
  file: string; kind: Kind | null; spec: Record<string, unknown>;
  status: "new" | "update" | "error"; error?: string; missing: string[]; guessed: string[]; include: boolean;
  /** Result of saving. */
  saved?: "added" | "updated" | "error"; saveError?: string;
}

const decode = (b: Uint8Array) => new TextDecoder("windows-1252").decode(b);
const isPvsyst = (n: string) => /\.(pan|ond)$/i.test(n);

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

export function rowsFrom(files: { name: string; text: string }[], all: KindItem[]): Row[] {
  const rows: Row[] = [];
  const seen = new Map<string, number>();
  for (const f of files) {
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
        missing: p.missing, guessed, include: v.success,
      });
    } catch (e) {
      rows.push({ file: f.name, kind: null, spec: {}, status: "error", error: e instanceof Error ? e.message : String(e), missing: [], guessed: [], include: false });
    }
  }
  return rows;
}

const summary = (r: Row) => {
  const s = r.spec;
  if (r.kind === "module") return `${s.wp ?? "?"} Wp · ${s.tech ?? ""} · Voc ${s.voc ?? "?"} V · Isc ${s.isc ?? "?"} A · ${s.lengthMm ?? "?"}×${s.widthMm ?? "?"} mm`;
  if (r.kind === "inverter") return `${s.acKw ?? "?"} kW · ${s.phase === 3 ? "3-ph" : "1-ph"} · ${s.mpptCount ?? "?"} MPPT · ${s.mpptMinV ?? "?"}–${s.mpptMaxV ?? "?"} V`;
  return "";
};

export function BulkImport({ all, onEdit }: { all: KindItem[]; onEdit?: (kind: Kind, spec: Record<string, unknown>, check: { missing: string[]; guessed: string[] }) => void }) {
  const router = useRouter();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [dcr, setDcr] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // pick the files → read them → save every readable one straight away; only problems need a look
  async function choose(list: FileList | null) {
    if (!list?.length) return;
    setMsg(null); setRows(null); setBusy("Reading files…");
    try {
      const files = await readFiles(Array.from(list));
      if (!files.length) { setBusy(null); setMsg({ ok: false, text: "No .PAN or .OND files found." }); return; }
      const read = rowsFrom(files, all).map((r) => (r.kind === "module" && r.status === "new" && dcr ? { ...r, spec: { ...r.spec, dcr: true } } : r));
      const go = read.filter((r) => r.include && r.status !== "error");
      if (!go.length) { setBusy(null); setRows(read); setMsg({ ok: false, text: "None of the files could be imported." }); return; }
      setBusy(`Saving ${go.length} item${go.length === 1 ? "" : "s"}…`);
      const res = await fetch("/api/team/equipment/bulk", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ items: go.map((r) => ({ kind: r.kind, spec: r.spec })) }) });
      const j = await res.json().catch(() => ({}));
      setBusy(null);
      if (!res.ok) { setRows(read); setMsg({ ok: false, text: j.error ?? "Could not import" }); return; }
      const results = j.results as { status: "added" | "updated" | "error"; error?: string }[];
      let k = 0;
      const done: Row[] = read.map((r) => { if (!r.include || r.status === "error") return r; const x = results[k++]; return { ...r, saved: x?.status, saveError: x?.error }; });
      // files that need a look first
      setRows([...done.filter((r) => r.saved !== "added" && r.saved !== "updated"), ...done.filter((r) => r.saved === "added" || r.saved === "updated")]);
      const bad = done.filter((r) => r.saved !== "added" && r.saved !== "updated").length;
      setMsg({ ok: !bad, text: `${j.added} added, ${j.updated} updated${bad ? ` · ${bad} file${bad === 1 ? "" : "s"} not imported — see below` : " — all files imported"}.` });
      router.refresh();
    } catch (e) { setBusy(null); setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) }); }
  }

  const tone = (r: Row) => (r.saved === "added" ? "money" : r.saved === "updated" ? "energy" : "alert") as "money" | "energy" | "alert";
  const label = (r: Row) => (r.saved === "added" ? "Added" : r.saved === "updated" ? "Updated" : r.include || r.status === "error" ? "Not imported" : "Skipped (same model twice)");

  return (
    <>
      <label className="flex items-center gap-1.5 text-xs text-slate-600" title="A .PAN file can't say whether a module is DCR">
        <input type="checkbox" className="h-4 w-4 accent-brand-600" checked={dcr} onChange={(e) => setDcr(e.target.checked)} />New modules are DCR
      </label>
      <label className={`btn-secondary cursor-pointer ${busy ? "pointer-events-none opacity-60" : ""}`} title="Choose many .PAN / .OND files at once, or the manufacturer's .zip — all are imported">
        {busy ?? "Import .PAN / .OND / .zip"}
        <input type="file" multiple className="hidden" accept=".pan,.PAN,.ond,.OND,.zip,.ZIP" onChange={(e) => { choose(e.target.files); e.target.value = ""; }} />
      </label>
      {(msg || rows) && (
        <div className="basis-full rounded-2xl bg-canvas p-4 ring-1 ring-black/5">
          {msg && <p className={`rounded-lg p-2 text-xs font-semibold ${msg.ok ? "bg-money-50 text-money-600" : "bg-alert-50 text-alert-600"}`}>{msg.text}</p>}
          {rows && (
            <ul className="mt-2 max-h-[360px] divide-y divide-slate-200/70 overflow-y-auto">
              {rows.map((r, i) => (
                <li key={i} className="flex flex-wrap items-start gap-2 py-1.5">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-ink">
                      {r.kind ? `${String(r.spec.make ?? "?")} ${String(r.spec.model ?? "")}` : r.file}
                      <Chip tone={tone(r)}>{label(r)}</Chip>
                      {r.kind && <span className="text-[11px] font-normal text-muted">{r.kind === "module" ? "Module" : "Inverter"}{r.kind === "module" && r.spec.dcr ? " · DCR" : ""}</span>}
                    </div>
                    <div className="truncate text-xs text-muted">{r.kind ? `${summary(r)} · ${r.file}` : ""}</div>
                    {(r.error || r.saveError) && <div className="text-xs text-alert-600">{r.error ?? r.saveError}</div>}
                    {r.saved && r.guessed.length > 0 && <div className="text-[11px] text-sun-600">Typical value used — check with Edit: {r.guessed.join(", ")}</div>}
                  </div>
                  {onEdit && r.kind && !r.saved && <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => onEdit(r.kind!, r.spec, { missing: r.missing, guessed: r.guessed })}>Fill in &amp; save</button>}
                </li>
              ))}
            </ul>
          )}
          <button type="button" className="btn-ghost mt-2 px-2 py-1 text-xs" onClick={() => { setRows(null); setMsg(null); }}>Close</button>
        </div>
      )}
    </>
  );
}
