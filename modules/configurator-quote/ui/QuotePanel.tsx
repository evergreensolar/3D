"use client";
// Staff panel under the configurator: share (link, QR, WhatsApp), revoke/regenerate, access code, activity,
// versions with "what changed", site info for the survey team, convert to project, cancel.
import { useState } from "react";
import { useRouter } from "next/navigation";
import { inr, inrSigned } from "../engine/format";
import { EVENT_LABEL, QUOTE_STATUS_LABEL, QUOTE_STATUS_STYLE } from "./status";
import type { Quote3DStatus } from "@prisma/client";

interface Props {
  quote: {
    id: string; code: string; status: Quote3DStatus; customerName: string; customerMobile: string; erpInquiryId: string | null;
    viewCount: number; lastViewedAt: string | null; sharedAt: string | null; shareActive: boolean; address: string;
    siteInfo: Record<string, string | number | null>; project: { id: string; code: string } | null; owner: string; accessCodeEnabled: boolean;
    submittedAt: string | null; canApproveDiscount: boolean; discountRequest: { amount: number; reason: string; byName: string; at: string } | null;
  };
  versions: { versionNo: number; at: string; total: number; kw: number; by: string; finalized: boolean; note: string | null; discount: number; discountReason: string | null; changes: { text: string; delta: number }[] }[];
  events: { id: string; type: string; actor: string; at: string; meta: Record<string, unknown> | null }[];
}

const when = (s: string) => new Date(s).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

export function QuotePanel({ quote: q, versions, events }: Props) {
  const router = useRouter();
  const [share, setShare] = useState<{ link: string; whatsappUrl: string; whatsappText: string; qr?: string } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [site, setSite] = useState({ floors: q.siteInfo.floors ?? "", roofAreaM2: q.siteInfo.roofAreaM2 ?? "", shadowFreeAreaM2: q.siteInfo.shadowFreeAreaM2 ?? "", inverterLocation: q.siteInfo.inverterLocation ?? "", notes: q.siteInfo.notes ?? "" });
  const [conv, setConv] = useState({ address: q.address, latitude: "", longitude: "" });
  const call = async (action: string, body: unknown = {}) => {
    setMsg(null);
    const res = await fetch(`/api/cq/quotes/${q.id}/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) { setMsg(j.error ?? "Failed"); return null; }
    return j;
  };
  const doShare = async (o: { regenerate?: boolean; send?: string[] } = {}) => {
    const j = await call("share", o);
    if (j) { setShare(j); if (o.send?.length) setMsg(`Sent by ${o.send.join(" + ")}`); router.refresh(); }
  };
  const num = (v: string | number | null) => (v === "" || v === null ? null : Number(v));
  const locked = ["FINALIZED", "CONVERTED_TO_PROJECT", "CANCELLED"].includes(q.status);

  return (
    <section className="mx-auto grid max-w-7xl gap-4 px-4 py-8 sm:px-6 lg:grid-cols-3">
      <div className="card space-y-3 p-5">
        <div className="flex items-center gap-2"><h2 className="text-base font-bold text-ink">{q.code}</h2><span className={`chip ${QUOTE_STATUS_STYLE[q.status]}`}>{QUOTE_STATUS_LABEL[q.status]}</span></div>
        <p className="text-sm text-muted">{q.customerName} · {q.customerMobile}{q.erpInquiryId ? ` · Inquiry ${q.erpInquiryId}` : ""} · owner {q.owner}</p>
        <p className="text-sm">👁 {q.viewCount ? `Opened ${q.viewCount}× · last ${q.lastViewedAt ? when(q.lastViewedAt) : ""}` : "Not opened yet"}</p>
        {q.status === "SUBMITTED" && <p className="rounded-xl bg-brand-50 px-3 py-2 text-sm text-ink ring-1 ring-brand-500/20">📨 The customer sent this to sales{q.submittedAt ? ` on ${when(q.submittedAt)}` : ""}. Review it above and press <b>Approve quotation</b> — only then is it final.</p>}
        {q.discountRequest && (
          <div className="space-y-2 rounded-xl bg-sun-50 p-3 text-sm ring-1 ring-sun-100">
            <div className="font-bold text-sun-600">Discount waiting for admin approval</div>
            <p>₹{q.discountRequest.amount.toLocaleString("en-IN")} asked by {q.discountRequest.byName} · {when(q.discountRequest.at)}<br /><span className="text-muted">Reason: {q.discountRequest.reason}</span></p>
            <p className="text-xs text-muted">It is not in the price (or the customer&apos;s quotation) until an admin approves it.</p>
            {q.canApproveDiscount && !locked && (
              <div className="flex gap-2">
                <button type="button" className="btn btn-primary px-3 py-1.5 text-xs" onClick={async () => { if (await call("discount-approve")) { setMsg("Discount approved and applied"); router.refresh(); } }}>Approve discount</button>
                <button type="button" className="btn bg-white px-3 py-1.5 text-xs text-alert-600 ring-1 ring-slate-200" onClick={async () => { const reason = prompt("Reason for rejecting (optional)") ?? ""; if (await call("discount-reject", { reason })) { setMsg("Discount rejected"); router.refresh(); } }}>Reject</button>
              </div>
            )}
          </div>
        )}
        {q.project && <a href={`/team/projects/${q.project.id}`} className="text-sm font-semibold text-brand-600 underline">Design project {q.project.code} →</a>}
        {q.status !== "CANCELLED" && (
          <div className="space-y-2 rounded-2xl bg-slate-50 p-3">
            <div className="text-sm font-bold">Share with the customer</div>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => doShare()} className="btn btn-primary px-3 py-2 text-xs">{q.shareActive ? "Show link" : "Create link"}</button>
              <button type="button" onClick={() => doShare({ send: ["WHATSAPP"] })} className="btn bg-money-500 px-3 py-2 text-xs text-white">Send WhatsApp</button>
              <button type="button" onClick={() => doShare({ send: ["EMAIL"] })} className="btn bg-white px-3 py-2 text-xs ring-1 ring-slate-200">Send email</button>
              {q.shareActive && <button type="button" onClick={() => { if (confirm("Make a new link? The old link stops working.")) void doShare({ regenerate: true }); }} className="btn bg-white px-3 py-2 text-xs ring-1 ring-slate-200">Regenerate</button>}
              {q.shareActive && <button type="button" onClick={async () => { if (confirm("Revoke the link?") && await call("revoke")) { setShare(null); router.refresh(); } }} className="btn bg-white px-3 py-2 text-xs text-alert-600 ring-1 ring-slate-200">Revoke</button>}
            </div>
            {share && (
              <div className="space-y-2 text-xs">
                <div className="flex gap-2"><input readOnly value={share.link} className="h-9 flex-1 rounded-lg bg-white px-2 ring-1 ring-slate-200" onFocus={(e) => e.target.select()} />
                  <button type="button" onClick={() => navigator.clipboard?.writeText(share.link)} className="btn bg-white px-3 py-1 ring-1 ring-slate-200">Copy</button></div>
                {share.qr && <img src={share.qr} alt="QR code of the customer link" className="h-36 w-36 rounded-lg bg-white p-1 ring-1 ring-slate-200" />}
                <a href={share.whatsappUrl} target="_blank" rel="noopener noreferrer" className="btn bg-money-500 px-3 py-1.5 text-white">Open WhatsApp with this text</a>
              </div>
            )}
            {q.accessCodeEnabled && (
              <div className="text-xs">
                <button type="button" onClick={async () => { const j = await call("access-code"); if (j) setCode(j.code); }} className="font-semibold text-energy-600 underline">Generate access code (alternative to OTP)</button>
                {code && <div className="mt-1">Code: <b className="font-mono text-base">{code}</b> — shown once; give it to the customer with the link.</div>}
              </div>
            )}
          </div>
        )}
        {msg && <p className="text-sm font-semibold text-alert-600" role="alert">{msg}</p>}
        <div className="flex flex-wrap gap-2 pt-1">
          <a href={`/api/cq/quotes/${q.id}/pdf`} className="btn bg-white px-3 py-2 text-xs ring-1 ring-slate-200">Download PDF</a>
          {!locked && <button type="button" onClick={async () => { const r = prompt("Reason for cancelling?"); if (r && await call("cancel", { reason: r })) router.refresh(); }} className="btn bg-white px-3 py-2 text-xs text-alert-600 ring-1 ring-slate-200">Cancel quote</button>}
        </div>
      </div>

      <div className="card space-y-3 p-5">
        <h3 className="text-sm font-bold text-ink">Site info for the survey team</h3>
        {([["floors", "Floors above ground (1 = G+1)"], ["roofAreaM2", "Approx. roof area, m²"], ["shadowFreeAreaM2", "Shadow-free area, m²"], ["inverterLocation", "Preferred inverter location"]] as const).map(([k, label]) => (
          <label key={k} className="grid gap-1 text-xs font-semibold">{label}<input value={String(site[k] ?? "")} onChange={(e) => setSite({ ...site, [k]: e.target.value })} className="h-9 rounded-lg bg-white px-2 text-sm font-normal ring-1 ring-slate-200" /></label>
        ))}
        <label className="grid gap-1 text-xs font-semibold">Notes<textarea value={String(site.notes ?? "")} onChange={(e) => setSite({ ...site, notes: e.target.value })} rows={3} className="rounded-lg bg-white px-2 py-1 text-sm font-normal ring-1 ring-slate-200" /></label>
        <button type="button" className="btn bg-slate-100 px-3 py-2 text-xs" onClick={async () => { if (await call("site-info", { floors: num(site.floors), roofAreaM2: num(site.roofAreaM2), shadowFreeAreaM2: num(site.shadowFreeAreaM2), inverterLocation: site.inverterLocation || null, notes: site.notes || null })) setMsg("Site info saved"); }}>Save site info</button>
        {q.status === "FINALIZED" && (
          <div className="space-y-2 rounded-2xl bg-money-50 p-3">
            <div className="text-sm font-bold text-money-600">Convert to project / order</div>
            <p className="text-xs text-muted">Creates the design project for the survey team and sends the order with its BOM to PVERP.</p>
            <input placeholder="Site address" value={conv.address} onChange={(e) => setConv({ ...conv, address: e.target.value })} className="h-9 w-full rounded-lg bg-white px-2 text-sm ring-1 ring-slate-200" />
            <div className="flex gap-2">
              <input placeholder="Latitude" value={conv.latitude} onChange={(e) => setConv({ ...conv, latitude: e.target.value })} className="h-9 w-1/2 rounded-lg bg-white px-2 text-sm ring-1 ring-slate-200" />
              <input placeholder="Longitude" value={conv.longitude} onChange={(e) => setConv({ ...conv, longitude: e.target.value })} className="h-9 w-1/2 rounded-lg bg-white px-2 text-sm ring-1 ring-slate-200" />
            </div>
            <button type="button" className="btn btn-primary px-3 py-2 text-xs" onClick={async () => { const j = await call("convert", conv); if (j) router.push(`/team/projects/${j.projectId}`); }}>Convert</button>
          </div>
        )}
      </div>

      <div className="card space-y-3 p-5">
        <h3 className="text-sm font-bold text-ink">Versions</h3>
        <ol className="max-h-72 space-y-2 overflow-y-auto text-xs">
          {versions.map((v) => (
            <li key={v.versionNo} className="rounded-xl bg-slate-50 p-2.5">
              <div className="flex items-center gap-2"><b>v{v.versionNo}</b>{v.finalized && <span className="chip bg-money-50 text-money-600 ring-money-500/20">final</span>}<span className="text-muted">{v.by} · {when(v.at)}</span>
                <a href={`/api/cq/quotes/${q.id}/pdf?v=${v.versionNo}`} className="ml-auto underline">PDF</a><b className="num">{inr(v.total)}</b></div>
              {v.discount > 0 && <div className="text-muted">Discount {inr(v.discount)} — {v.discountReason}</div>}
              {v.changes.map((c, i) => <div key={i} className="flex justify-between gap-2"><span>{c.text}</span>{c.delta !== 0 && <span className="num">{inrSigned(c.delta)}</span>}</div>)}
            </li>
          ))}
        </ol>
        <h3 className="pt-2 text-sm font-bold text-ink">Activity</h3>
        <ol className="max-h-64 space-y-1 overflow-y-auto text-xs">
          {events.map((e) => <li key={e.id} className="flex gap-2"><span className="w-24 shrink-0 text-muted">{when(e.at)}</span><span>{EVENT_LABEL[e.type] ?? e.type}{e.actor === "customer" ? " (customer)" : ""}</span></li>)}
        </ol>
      </div>
    </section>
  );
}
