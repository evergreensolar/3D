"use client";
// A salesperson's own customer link: copy it, send it on WhatsApp, show the QR, or make a new one.
import { useState } from "react";
import { useRouter } from "next/navigation";

export function MyLinkCard({ link, qr, name, compact = false }: { link: string; qr: string; name: string; compact?: boolean }) {
  const router = useRouter();
  const [copied, setCopied] = useState(false);
  const [showQr, setShowQr] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const message = `Namaskar! I'm ${name} from Evergreen Solar. See your rooftop solar plant in 3D and get the price at once: ${link}`;
  const copy = async () => { try { await navigator.clipboard.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { setErr("Copy did not work — select the link and copy it."); } };
  const renew = async () => {
    if (!confirm("Make a new link? Your old link stops working at once (customers who already started keep their quotations).")) return;
    setBusy(true); setErr(null);
    const r = await fetch("/api/team/sales/link", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ renew: true }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) setErr(j.error ?? "Failed"); else router.refresh();
  };
  return (
    <div>
      {!compact && <p className="text-sm text-muted">Send this link to a customer. When they make their quotation from it, the enquiry comes <b className="text-ink">straight to you</b> — not to the round robin.</p>}
      <div className={`${compact ? "" : "mt-3"} flex flex-wrap items-center gap-2`}>
        <input readOnly value={link} onFocus={(e) => e.currentTarget.select()} aria-label="Your customer link" className="h-10 min-w-0 flex-1 rounded-full max-sm:basis-full bg-slate-50 px-4 font-mono text-sm text-ink ring-1 ring-slate-200" />
        <button type="button" onClick={copy} className="btn btn-primary h-10 px-4">{copied ? "Copied ✓" : "Copy"}</button>
        <a href={`https://wa.me/?text=${encodeURIComponent(message)}`} target="_blank" rel="noopener noreferrer" className="btn h-10 bg-money-500 px-4 text-white">WhatsApp</a>
        <button type="button" onClick={() => setShowQr(!showQr)} className="btn h-10 bg-white px-4 text-ink ring-1 ring-slate-200">{showQr ? "Hide QR" : "QR code"}</button>
      </div>
      {showQr && (
        <div className="mt-3 flex items-center gap-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={qr} alt="QR code of your customer link" className="h-40 w-40 rounded-xl ring-1 ring-slate-200" />
          <p className="text-xs text-muted">Customers scan this with the phone camera (print it on a visiting card or a flyer).</p>
        </div>
      )}
      <div className="mt-2 flex items-center gap-3 text-xs">
        <button type="button" disabled={busy} onClick={renew} className="text-muted underline disabled:opacity-50">Make a new link</button>
        {err && <span className="text-alert-600" role="alert">{err}</span>}
      </div>
    </div>
  );
}
