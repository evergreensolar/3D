"use client";
// Admin: the buttons and forms of the Security tab (block / unblock, never-block list).
import { useState } from "react";
import { useRouter } from "next/navigation";

async function post(body: unknown): Promise<string | null> {
  const r = await fetch("/api/team/security", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (r.ok) return null;
  const j = await r.json().catch(() => ({}));
  return j.error ?? "Could not save";
}

function useAct() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const act = async (body: unknown, ask?: string) => {
    if (ask && !confirm(ask)) return false;
    setBusy(true); setErr(null);
    const e = await post(body);
    setBusy(false);
    if (e) { setErr(e); return false; }
    router.refresh();
    return true;
  };
  return { busy, err, act };
}

export function RowButton({ action, ip, label, ask }: { action: "unblock" | "unallow"; ip: string; label: string; ask?: string }) {
  const { busy, err, act } = useAct();
  return (
    <span className="inline-flex items-center gap-2">
      <button type="button" disabled={busy} className="btn-ghost px-3 py-1 text-xs" onClick={() => act({ action, ip }, ask)}>{busy ? "…" : label}</button>
      {err && <span className="text-xs text-alert-600">{err}</span>}
    </span>
  );
}

export function BlockForm({ presetIp }: { presetIp?: string }) {
  const { busy, err, act } = useAct();
  const [ip, setIp] = useState(presetIp ?? "");
  const [reason, setReason] = useState("");
  const [hours, setHours] = useState("24");
  return (
    <form className="flex flex-wrap items-end gap-2 text-sm" onSubmit={async (e) => {
      e.preventDefault();
      const h = hours === "forever" ? null : Number(hours);
      if (await act({ action: "block", ip, reason, hours: h }, `Block ${ip.trim()}${h ? ` for ${h < 24 ? `${h} hour` : `${h / 24} days`}` : " until you unblock it"}? Every page and API of the portal will refuse it (signed-in team members still get through).`)) { setIp(""); setReason(""); }
    }}>
      <label className="grid gap-1 text-xs text-muted">Address or range<input required value={ip} onChange={(e) => setIp(e.target.value)} placeholder="203.0.113.7 or 203.0.113.0/24" className="input w-56" /></label>
      <label className="grid gap-1 text-xs text-muted">Why<input required minLength={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Copying the quotation pages" className="input w-64" /></label>
      <label className="grid gap-1 text-xs text-muted">For<select value={hours} onChange={(e) => setHours(e.target.value)} className="input w-auto">
        <option value="1">1 hour</option><option value="24">24 hours</option><option value="168">7 days</option><option value="720">30 days</option><option value="forever">Until I unblock it</option>
      </select></label>
      <button disabled={busy} className="btn-primary px-4">{busy ? "Blocking…" : "Block"}</button>
      {err && <p className="w-full text-xs text-alert-600">{err}</p>}
    </form>
  );
}

export function AllowForm() {
  const { busy, err, act } = useAct();
  const [ip, setIp] = useState("");
  const [note, setNote] = useState("");
  return (
    <form className="flex flex-wrap items-end gap-2 text-sm" onSubmit={async (e) => {
      e.preventDefault();
      if (await act({ action: "allow", ip, note: note || null })) { setIp(""); setNote(""); }
    }}>
      <label className="grid gap-1 text-xs text-muted">Address or range<input required value={ip} onChange={(e) => setIp(e.target.value)} placeholder="Office or PVERP server" className="input w-56" /></label>
      <label className="grid gap-1 text-xs text-muted">Note<input maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Head office broadband" className="input w-64" /></label>
      <button disabled={busy} className="btn-ghost px-4">{busy ? "Saving…" : "Never block"}</button>
      {err && <p className="w-full text-xs text-alert-600">{err}</p>}
    </form>
  );
}
