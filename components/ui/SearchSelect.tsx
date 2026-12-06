"use client";
// Dropdown with a search box: type any part of the make, model or rating (e.g. "waaree 540", "3 kw 1-ph");
// arrows + Enter pick, Esc closes. Options are grouped (e.g. by make).
import { useEffect, useMemo, useRef, useState } from "react";

export interface SearchOption { value: string; label: string; group?: string; hint?: string }

export function SearchSelect({ id, value, options, onChange, disabled, placeholder = "Search…", emptyLabel }: {
  id?: string; value: string; options: SearchOption[]; onChange: (v: string) => void; disabled?: boolean; placeholder?: string;
  /** Shown when the value is not in the list (e.g. a saved item no longer in the catalogue). */
  emptyLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [hi, setHi] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const cur = options.find((o) => o.value === value);

  const shown = useMemo(() => {
    const words = q.toLowerCase().replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
    if (!words.length) return options;
    return options.filter((o) => {
      const t = `${o.group ?? ""} ${o.label} ${o.hint ?? ""}`.toLowerCase().replace(/\s+/g, " ");
      const tc = t.replace(/\s/g, "");
      return words.every((w) => t.includes(w) || tc.includes(w));
    });
  }, [q, options]);

  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", off);
    return () => document.removeEventListener("mousedown", off);
  }, [open]);
  useEffect(() => { list.current?.querySelector(`[data-i="${hi}"]`)?.scrollIntoView({ block: "nearest" }); }, [hi]);

  const start = () => {
    if (disabled) return;
    setQ(""); setOpen(true);
    setHi(Math.max(0, options.findIndex((o) => o.value === value)));
    setTimeout(() => input.current?.focus(), 0);
  };
  const pick = (o: SearchOption | undefined) => { if (!o) return; onChange(o.value); setOpen(false); };

  return (
    <div ref={box} className="relative">
      <button id={id} type="button" disabled={disabled} onClick={() => (open ? setOpen(false) : start())}
        className="input flex w-full items-center justify-between gap-2 text-left disabled:opacity-60" aria-haspopup="listbox" aria-expanded={open}>
        <span className="min-w-0 truncate">{cur ? <>{cur.group && <span className="text-muted">{cur.group} · </span>}{cur.label}</> : <span className="text-muted">{emptyLabel ?? "Choose…"}</span>}</span>
        <svg viewBox="0 0 20 20" className="h-4 w-4 shrink-0 text-muted" fill="currentColor"><path d="M5.5 7.5 10 12l4.5-4.5z" /></svg>
      </button>
      {open && (
        <div className="absolute left-0 right-0 z-40 mt-1 overflow-hidden rounded-xl bg-white shadow-xl ring-1 ring-black/10">
          <div className="border-b border-slate-100 p-2">
            <input ref={input} className="input w-full py-1.5 text-sm" placeholder={placeholder} value={q}
              onChange={(e) => { setQ(e.target.value); setHi(0); }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") { e.preventDefault(); setHi((h) => Math.min(shown.length - 1, h + 1)); }
                else if (e.key === "ArrowUp") { e.preventDefault(); setHi((h) => Math.max(0, h - 1)); }
                else if (e.key === "Enter") { e.preventDefault(); pick(shown[hi]); }
                else if (e.key === "Escape") { e.preventDefault(); setOpen(false); }
              }} />
          </div>
          <ul ref={list} role="listbox" className="max-h-72 overflow-y-auto py-1 text-sm">
            {shown.length === 0 && <li className="px-3 py-2 text-muted">Nothing matches &quot;{q}&quot;</li>}
            {shown.map((o, i) => (
              <li key={o.value} data-i={i}>
                {o.group && o.group !== shown[i - 1]?.group && <div className="px-3 pb-0.5 pt-2 text-[10.5px] font-semibold uppercase tracking-wide text-muted">{o.group}</div>}
                <button type="button" role="option" aria-selected={o.value === value} onMouseEnter={() => setHi(i)} onClick={() => pick(o)}
                  className={`block w-full px-3 py-1.5 text-left ${i === hi ? "bg-energy-50" : ""} ${o.value === value ? "font-semibold text-energy-600" : "text-ink"}`}>
                  {o.label}{o.hint && <span className="ml-1 text-[11px] text-muted">{o.hint}</span>}
                </button>
              </li>
            ))}
          </ul>
          <div className="border-t border-slate-100 px-3 py-1 text-[10.5px] text-muted">{shown.length} of {options.length} · ↑↓ Enter</div>
        </div>
      )}
    </div>
  );
}
