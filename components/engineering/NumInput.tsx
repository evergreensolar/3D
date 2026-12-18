"use client";
// A number box for the electrical-design editor: keeps what is typed, takes a value only inside [min, max].
import { useState } from "react";

export function Num({ value, onChange, min, max, step = 1, suffix, id, disabled }: { value: number; onChange: (n: number) => void; min: number; max: number; step?: number; suffix?: string; id?: string; disabled?: boolean }) {
  const [s, setS] = useState(String(value));
  const [last, setLast] = useState(value);
  if (value !== last) { setLast(value); setS(String(value)); }
  return (
    <div className="relative">
      <input id={id} className="input pr-9 tabular-nums" inputMode="decimal" value={s} disabled={disabled}
        onChange={(e) => { setS(e.target.value); const n = Number(e.target.value); if (e.target.value !== "" && Number.isFinite(n) && n >= min && n <= max) { setLast(n); onChange(n); } }}
        onBlur={() => setS(String(value))} step={step} />
      {suffix && <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-muted">{suffix}</span>}
    </div>
  );
}
