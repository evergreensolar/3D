"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Chip } from "@/components/ui/kit";
import { PushResultDialog, type DeliveryResultView, type PushFileView } from "@/components/erp/PushResultDialog";

interface Client {
  id: string; name: string; prefix: string; webhookUrl: string; statusEvents: boolean; active: boolean; lastUsed: string; surveys: number; usersUrl: string; surveyUrl: string; usersSynced: string; usersNote: string;
  baseUrl: string; baseInUse: string; signToPverp: boolean; progressEvents: boolean; tokenLast4: string | null; testUntil: string | null; surveyAddr: string | null;
  allowedDomain: string; fileHosts: string; allowedIps: string; ipLock: boolean; resolved: string[]; seen: { ip: string; calls: number; last: string }[];
}
interface Seller { id: string; name: string; email: string; erpUserId: string | null; next: boolean; open: number }
interface Delivery {
  id: string; eventId: string; event: string; status: string; attempts: number; lastStatus: number | null; lastResponse: string | null; next: string | null; at: string; surveyId: string; surveyCode: string;
  /** Design push: what PVERP did not store / the portal left out; the files of the last attempt. */
  warning: string | null; files: PushFileView[] | null; left: { fileName: string; reason: string }[] | null;
}

/** Every address of the PVERP link, grouped (docs/pverp/DESIGN-REQUEST-API.md, docs/erp-api.md). */
const GROUPS: { title: string; note?: string; theirs?: boolean; rows: { what: string; method: string; path: string }[] }[] = [
  {
    title: "Design requests (PVERP calls these)",
    note: "The survey stays in PVERP; the portal answers a design id (DR-…) to track it by.",
    rows: [
      { what: "Ask for a design", method: "POST", path: "/design-requests" },
      { what: "Track a design (status, who has it)", method: "GET", path: "/design-requests/{designId}" },
      { what: "Track with its history", method: "GET", path: "/design-requests/{designId}?include=history" },
      { what: "Designs changed since a time", method: "GET", path: "/design-requests?updatedSince={ISO time}" },
      { what: "Final design files (fresh links)", method: "GET", path: "/design-requests/{designId}/deliverables" },
      { what: "Cancel a design", method: "POST", path: "/design-requests/{designId}/cancel" },
      { what: "Reopen a design for more work (same design id)", method: "POST", path: "/design-requests/{designId}/reopen" },
      { what: "New design for the same survey, in place of an earlier one (body: \"replaces\": \"DR-…\")", method: "POST", path: "/design-requests" },
    ],
  },
  {
    title: "Quotations, leads and team (PVERP calls these)",
    rows: [
      { what: "Create a quotation / lead", method: "POST", path: "/quotes" },
      { what: "Quotations of an inquiry", method: "GET", path: "/quotes?erpInquiryId={erpInquiryId}" },
      { what: "Lead status and salesperson", method: "POST", path: "/inquiries/{erpInquiryId}" },
      { what: "Sales & design team", method: "POST", path: "/users" },
      { what: "Sign a user in (one-time link)", method: "POST", path: "/sso" },
    ],
  },
  {
    title: "PVERP provides these (the portal calls them, signed)",
    note: "PVERP's developer builds these and gives you the addresses; enter them on the connection above (Site-survey, Webhook and Sales-team URL).",
    theirs: true,
    rows: [
      { what: "Site-survey URL: one survey's full JSON, read when a designer opens a request", method: "GET", path: "{Site-survey URL}/{erpSurveyId}" },
      { what: "Webhook URL: final files (design.final_ready), status changes, website enquiries", method: "POST", path: "{Webhook URL}" },
      { what: "Sales-team URL: read every night at 02:00", method: "GET", path: "{Sales-team URL}" },
      { what: "Each step: received, in design, sent to customer (with the link), approved, changes asked, cancelled (JSON; Bearer PVERP API token)", method: "POST", path: "{PVERP base URL}/api/external/evergreen-design/webhook" },
      { what: "Approved design: sent when the customer approves (multipart: data JSON + designFiles; Bearer PVERP API token)", method: "POST", path: "{PVERP base URL}/api/external/evergreen-design/requests/{designId}/design" },
    ],
  },
  {
    title: "Full site survey, older way (the portal keeps a copy)",
    note: "Still works. PVERP should use design requests instead.",
    rows: [
      { what: "Push a whole survey", method: "POST", path: "/surveys" },
      { what: "Add survey files", method: "POST", path: "/surveys/{erpSurveyId}/files" },
      { what: "Survey status", method: "GET", path: "/surveys/{erpSurveyId}/status" },
      { what: "Surveys changed since a time", method: "GET", path: "/surveys?updatedSince={ISO time}" },
      { what: "Final design files", method: "GET", path: "/surveys/{erpSurveyId}/deliverables" },
      { what: "Cancel a survey", method: "POST", path: "/surveys/{erpSurveyId}/cancel" },
    ],
  },
];
const full = (baseUrl: string, g: (typeof GROUPS)[number], path: string) => (g.theirs ? path : baseUrl + path);
/** All addresses as text, for "Copy all". */
const allText = (baseUrl: string) => GROUPS.map((g) => [`# ${g.title}`, ...g.rows.map((x) => `${x.what}: ${x.method} ${full(baseUrl, g, x.path)}`)].join("\n")).join("\n\n");

function Endpoints({ baseUrl }: { baseUrl: string }) {
  return (
    <div className="mt-4">
      <div className="text-[11px] font-semibold text-muted uppercase">Give PVERP these addresses</div>
      <Secret label="API base" value={baseUrl} />
      {GROUPS.map((g) => (
        <div key={g.title} className="mt-4">
          <h3 className="text-sm font-bold text-ink">{g.title}</h3>
          {g.note && <p className="text-[11px] text-muted">{g.note}</p>}
          <table className="mt-1 w-full text-xs">
            <tbody>
              {g.rows.map((x) => (
                <tr key={x.what} className="border-t border-slate-100">
                  <td className="w-[38%] py-1.5 pr-2 text-muted">{x.what}</td>
                  <td className="w-12 py-1.5 pr-2 font-mono font-semibold">{x.method}</td>
                  <td className="py-1.5"><code className="break-all">{full(baseUrl, g, x.path)}</code></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <p className="flex-1 text-[11px] text-muted">Every call PVERP makes sends <code>Authorization: Bearer &lt;API key&gt;</code> plus <code>X-Timestamp</code> and <code>X-Signature</code> (HMAC with the signing secret); the portal signs its calls to PVERP the same way. Details: docs/pverp/DESIGN-REQUEST-API.md.</p>
        <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => navigator.clipboard?.writeText(`API base: ${baseUrl}\n\n${allText(baseUrl)}`)}>Copy all addresses</button>
      </div>
    </div>
  );
}

function Secret({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-[11px] font-semibold text-muted uppercase">{label}</div>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-lg bg-white px-2 py-1.5 text-xs ring-1 ring-black/10">{value}</code>
        <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => navigator.clipboard?.writeText(value)}>Copy</button>
      </div>
    </div>
  );
}

/** Lock to PVERP: its domain for every call out, its addresses for every call in. */
function Lock({ c, busy, call, setNote }: { c: Client; busy: boolean; call: (u: string, m: string, b: unknown) => Promise<unknown>; setNote: (s: string) => void }) {
  const [ips, setIps] = useState(c.allowedIps);
  const locked = !!c.allowedDomain;
  const accepted = (ip: string) => c.resolved.includes(ip) || ips.split(/[\s,;]+/).includes(ip);
  return (
    <form className={`card space-y-3 p-5 ${locked && c.ipLock ? "ring-2 ring-money-500/40" : "ring-2 ring-sun-500"}`} aria-label={`Lock ${c.name} to PVERP`} onSubmit={async (e) => {
      e.preventDefault();
      const f = new FormData(e.currentTarget);
      const ok = await call(`/api/team/erp-clients/${c.id}`, "PATCH", { allowedDomain: f.get("allowedDomain"), fileHosts: f.get("fileHosts"), allowedIps: ips, ipLock: f.get("ipLock") === "on" });
      if (ok) setNote(`${c.name}: lock saved.`);
    }}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-bold text-ink">Lock to PVERP · {c.name}</h2>
        <Chip tone={locked ? "money" : "alert"}>{locked ? `calls out: only ${c.allowedDomain}` : "calls out: not locked"}</Chip>
        <Chip tone={c.ipLock ? "money" : "alert"}>{c.ipLock ? "calls in: only PVERP's addresses" : "calls in: key + signature only"}</Chip>
      </div>
      <p className="text-sm text-muted">Every call in must carry this connection&apos;s API key and signature. The lock adds: the portal calls and opens files only on PVERP&apos;s domain, and answers calls only from PVERP&apos;s servers. Everything is written to the <a className="font-semibold text-brand-600" href="/team/logs">API log</a>.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label><span className="label">PVERP&apos;s domain (its subdomains count too)</span><input name="allowedDomain" defaultValue={c.allowedDomain} placeholder="pverp.com" className="input" /></label>
        <label><span className="label">Other hosts PVERP keeps photos / files on (optional)</span><input name="fileHosts" defaultValue={c.fileHosts.replace(/\n/g, ", ")} placeholder="pverp.s3.ap-south-1.amazonaws.com, <account>.r2.cloudflarestorage.com" className="input" /></label>
      </div>
      <label className="block"><span className="label">PVERP&apos;s server addresses (IP or range, one per line)</span>
        <textarea value={ips} onChange={(e) => setIps(e.target.value)} rows={2} placeholder={"203.0.113.10\n198.51.100.0/24"} className="input font-mono text-xs" /></label>
      <p className="text-xs text-muted">Also accepted: the addresses PVERP&apos;s domain and URLs point to{c.resolved.length ? <>: <code>{c.resolved.join(", ")}</code></> : " (enter the domain to see them)"}.</p>
      {c.seen.length > 0 && (
        <div className="text-xs">
          <div className="font-semibold text-muted uppercase">Calls in came from (last 30 days)</div>
          <ul className="mt-1 flex flex-wrap gap-2">
            {c.seen.map((s) => (
              <li key={s.ip} className="flex items-center gap-1.5 rounded-full bg-white px-2.5 py-1 ring-1 ring-slate-200">
                <code>{s.ip}</code><span className="text-muted">{s.calls} calls · {s.last}</span>
                {accepted(s.ip) ? <span className="text-money-600">✓ allowed</span> : <button type="button" className="font-semibold text-brand-600" onClick={() => setIps((v) => (v.trim() ? `${v.trim()}\n${s.ip}` : s.ip))}>Allow</button>}
              </li>
            ))}
          </ul>
        </div>
      )}
      <label className="flex items-center gap-2 text-sm max-sm:block max-sm:[&>input]:mr-2 max-sm:[&>input]:align-middle">
        <input type="checkbox" name="ipLock" defaultChecked={c.ipLock} className="h-4 w-4 accent-brand-600" />
        <b>Accept calls only from PVERP&apos;s addresses</b> — any other address gets 403 and is logged as refused
      </label>
      <button className="btn-primary" disabled={busy}>Save lock</button>
    </form>
  );
}

/** Test mode while PVERP is being built: the API key is enough (Postman works), and any https host may be called. */
function TestMode({ c, busy, call }: { c: Client; busy: boolean; call: (u: string, m: string, b: unknown) => Promise<unknown> }) {
  const set = (days: number) => call(`/api/team/erp-clients/${c.id}`, "PATCH", { testOpenDays: days });
  return (
    <div className={`flex flex-wrap items-center gap-2 rounded-xl p-3 text-sm ring-1 ${c.testUntil ? "bg-sun-50 ring-sun-500/40" : "bg-canvas ring-slate-200"}`}>
      <Chip tone={c.testUntil ? "sun" : "neutral"}>{c.testUntil ? `Test mode on until ${c.testUntil}` : "Test mode off"}</Chip>
      <span className="min-w-0 flex-1 text-xs text-muted max-sm:order-1 max-sm:basis-full">{c.testUntil
        ? "Calls need only the API key (no signature, from any address — Postman works), and the portal may call PVERP on any host (e.g. ngrok). Switches itself off at that time."
        : "For PVERP's development: calls need only the API key (no signature, any address) and any host may be called, for the days you choose."}</span>
      {c.testUntil
        ? <button type="button" className="btn-ghost px-3 py-1 text-xs text-alert-600" disabled={busy} onClick={() => set(0)}>Switch off now</button>
        : [1, 7, 30].map((d) => <button key={d} type="button" className="btn-ghost px-3 py-1 text-xs" disabled={busy} onClick={() => set(d)}>Open {d} day{d > 1 ? "s" : ""}</button>)}
    </div>
  );
}

interface Site { current: string; fromSetting: boolean; envUrl: string; here: string | null }
interface WhatsAppState { provider: string; on: boolean; hostForced: string | null; client: { id: string; name: string } | null; previous: string; path: string }

/** "Send WhatsApp messages through PVERP" (admin only) and a test message through a connection. */
function WhatsAppViaPverp({ s, clients, busy, call, setNote }: { s: WhatsAppState; clients: Client[]; busy: boolean; call: (u: string, m: string, b: unknown) => Promise<unknown>; setNote: (t: string) => void }) {
  const withToken = clients.filter((c) => c.tokenLast4);
  const [cid, setCid] = useState(s.client?.id ?? withToken[0]?.id ?? "");
  const [to, setTo] = useState("");
  const [said, setSaid] = useState<{ ok: boolean; status: number | null; said: string } | null>(null);
  const forcedOther = !!s.hostForced && s.hostForced !== "pverp";
  const live = s.on && !!s.client;
  return (
    <section className={`card space-y-3 p-5 ${live ? "ring-2 ring-money-500/40" : ""}`} aria-label="WhatsApp through PVERP" data-wa-pverp={live ? "on" : s.on ? "not-ready" : "off"}>
      <h2 className="font-bold text-ink">WhatsApp through PVERP</h2>
      <p className="text-sm text-muted">
        Every WhatsApp message (one-time codes, design links, reminders) goes to PVERP, which sends it: <code>POST {"{PVERP base URL}"}{s.path}</code> with PVERP&apos;s API token.
        Codes go as template <code>otp</code> with the name, the code and the minutes it is valid; the API log shows the code as dots.
      </p>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={s.on} disabled={busy || !!s.hostForced} className="h-4 w-4 accent-brand-600"
          onChange={async (e) => {
            const on = e.target.checked;
            if (on && !confirm("Send every WhatsApp message through PVERP? Codes then become random and the shared code (Team → Users) stops working (site engineer sign-in, customers and survey confirmation). If PVERP cannot send, codes fail; they never fall back to it.")) return;
            const j = (await call("/api/team/erp-settings", "POST", { whatsappViaPverp: on, ...(on && cid ? { whatsappClientId: cid } : {}) })) as { ok?: boolean } | null;
            if (j?.ok) setNote(on ? "WhatsApp messages now go through PVERP." : `WhatsApp through PVERP is off (back to ${s.previous}).`);
          }} />
        <b>Send WhatsApp messages through PVERP</b>
      </label>
      <p className="text-xs text-muted">
        Now: <b>{s.provider}</b>{s.on ? (s.client ? ` · through ${s.client.name}` : " · NOT READY: no active (non-sandbox) connection with a base URL and PVERP's token, so nothing can be sent") : ""}.
        {!s.hostForced && " Saved in the portal's settings file (kept across redeploys); a WHATSAPP_PROVIDER set on the server wins."}
      </p>
      {s.hostForced && (
        <p className="rounded-lg bg-sun-50 px-3 py-2 text-sm text-ink ring-1 ring-sun-100">
          The server sets <code>WHATSAPP_PROVIDER={s.hostForced}</code> in its environment, and that wins over this switch.
          {forcedOther ? " WhatsApp does not go through PVERP. Remove that variable on the host to use this switch." : " WhatsApp goes through PVERP because of it; remove it on the host to switch from here."}
        </p>
      )}
      <form className="flex flex-wrap items-end gap-2" onSubmit={async (e) => {
        e.preventDefault();
        setSaid(null);
        const j = (await call(`/api/team/erp-clients/${cid}`, "POST", { action: "testWhatsApp", to })) as { ok: boolean; status: number | null; said: string } | null;
        if (j) setSaid(j);
      }}>
        {withToken.length > 1 && (
          <label><span className="label">Connection (for the test and the switch)</span>
            <select className="input" value={cid} onChange={(e) => setCid(e.target.value)}>{withToken.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
          </label>
        )}
        <label className="min-w-[200px] flex-1"><span className="label">Send test WhatsApp to</span>
          <input className="input" inputMode="tel" placeholder="98XXXXXXXX" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
        <button className="btn-ghost px-3 py-2 text-sm" disabled={busy || !cid || !to.trim()}>Send test WhatsApp</button>
      </form>
      {!withToken.length && <p className="text-xs text-alert-600">Save PVERP&apos;s API token on a connection below first.</p>}
      <p className="text-[11px] text-muted">Sends a test text (not a code), even while the switch is off, and shows what PVERP answered.</p>
      {said && (
        <pre className={`max-h-48 overflow-auto whitespace-pre-wrap rounded-lg p-2 text-xs ring-1 ${said.ok ? "bg-money-50 ring-money-500/30" : "bg-alert-50 ring-alert-500/30"}`} data-wa-test={said.ok ? "ok" : "failed"}>
          {said.ok ? "✓ Sent" : "✗ Not sent"}{said.status !== null ? ` · PVERP answered HTTP ${said.status}` : ""}{"\n"}{said.said}
        </pre>
      )}
    </section>
  );
}

export function ErpAdmin({ baseUrl, clients, deliveries, ssoOnly, sellers, site, whatsapp }: { baseUrl: string; clients: Client[]; deliveries: Delivery[]; ssoOnly: boolean; sellers: Seller[]; site: Site; whatsapp: WhatsAppState }) {
  const router = useRouter();
  const [shown, setShown] = useState<{ title: string; apiKey?: string; signingSecret?: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [answer, setAnswer] = useState<DeliveryResultView | null>(null);
  const [siteText, setSiteText] = useState(site.current);
  const mismatch = !!site.here && site.here !== site.current && !/^(http:\/\/)?(localhost|127\.0\.0\.1)/.test(site.here);
  const saveSite = async (url: string | null) => {
    if (url && !confirm(`Use ${url} for every link: customer quotation links, WhatsApp / e-mail, PDFs, PVERP API URLs, sign-in links and files? Tell PVERP the new API address too.`)) return;
    if (await call("/api/team/erp-settings", "POST", { siteUrl: url })) setNote(url ? `Site address set to ${url}.` : "Site address now comes from APP_URL.");
  };

  async function call(url: string, method: string, body: unknown) {
    setBusy(true); setErr(null);
    const r = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setErr(j.error ?? "Could not save"); return null; }
    router.refresh();
    return j;
  }

  return (
    <div className="space-y-4">
      {shown && (
        // A dialog, so the one-time key is seen wherever the button was clicked on the page.
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4" role="dialog" aria-modal="true" aria-label={shown.title}>
          <div className="max-h-[90dvh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white p-5 shadow-2xl">
            <h2 className="text-lg font-bold text-ink">{shown.title}</h2>
            <p className="mt-1 rounded-lg bg-sun-50 px-3 py-2 text-sm font-semibold text-sun-600 ring-1 ring-sun-100">Copy now and give it to PVERP. It is not shown again (you can always issue a new one).</p>
            <div className="mt-3 grid gap-3">
              {shown.apiKey && <Secret label="API key (Authorization: Bearer …)" value={shown.apiKey} />}
              {shown.signingSecret && <Secret label="Signing secret (X-Signature HMAC)" value={shown.signingSecret} />}
            </div>
            <Endpoints baseUrl={baseUrl} />
            <div className="mt-4 flex flex-wrap gap-2">
              <button type="button" className="btn-ghost px-3 py-2 text-sm" onClick={() => navigator.clipboard?.writeText([shown.apiKey ? `API key: ${shown.apiKey}` : null, shown.signingSecret ? `Signing secret: ${shown.signingSecret}` : null, `API base: ${baseUrl}`, "", allText(baseUrl)].filter((x) => x !== null).join("\n"))}>Copy all</button>
              <button type="button" className="btn-primary ml-auto px-4 py-2 text-sm" onClick={() => setShown(null)}>I have saved them</button>
            </div>
          </div>
        </div>
      )}
      {answer && <PushResultDialog r={answer} note="Sent again with the same eventId (it was never delivered)." onClose={() => setAnswer(null)} />}
      {err && <p className="rounded-lg bg-alert-50 p-2 text-sm text-alert-600">{err}</p>}
      {note && <p className="rounded-lg bg-money-50 p-2 text-sm text-money-600">{note}</p>}

      <section className={`card space-y-3 p-5 ${mismatch ? "ring-2 ring-sun-500" : ""}`} aria-label="Site address">
        <h2 className="font-bold text-ink">Site address</h2>
        <p className="text-sm text-muted">
          Every link and API address is built from this: customer quotation links, WhatsApp / e-mail, PDFs, the PVERP API, sign-in links and file downloads.
          Now: <code>{site.current}</code> ({site.fromSetting ? "set here" : "from APP_URL on the server"}).
        </p>
        {mismatch && (
          <div className="rounded-xl bg-sun-50 p-3 text-sm text-ink ring-1 ring-sun-100">
            You opened this page on <b>{site.here}</b>, but links still use <b>{site.current}</b>.
            <button type="button" disabled={busy} onClick={() => saveSite(site.here!)} className="btn-primary ml-2 px-3 py-1.5 text-xs">Use {site.here}</button>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <input aria-label="Site address" className="input min-w-[260px] flex-1" value={siteText} onChange={(e) => setSiteText(e.target.value)} placeholder="https://design.example.com" />
          <button type="button" disabled={busy || !siteText.trim() || siteText.trim() === site.current} onClick={() => saveSite(siteText.trim())} className="btn-primary px-4 text-sm disabled:opacity-50">Save address</button>
          {site.fromSetting && <button type="button" disabled={busy} onClick={() => saveSite(null)} className="btn-ghost px-3 text-xs">Use APP_URL{site.envUrl ? ` (${site.envUrl})` : ""}</button>}
        </div>
      </section>

      <section className="card space-y-3 p-5">
        <h2 className="font-bold text-ink">Sign-in from PVERP</h2>
        <p className="text-sm text-muted">PVERP's server asks for a one-minute, one-time link (<code>POST {baseUrl}/sso</code>) and opens it — the salesperson lands on the quotation already signed in. No password.</p>
        <label className="flex items-center gap-2 text-sm max-sm:block max-sm:[&>input]:mr-2 max-sm:[&>input]:align-middle">
          <input type="checkbox" checked={ssoOnly} disabled={busy} className="h-4 w-4 accent-brand-600"
            onChange={async (e) => { const on = e.target.checked; if (on && !confirm("Only admins will sign in with a password. Everybody else must open the portal from PVERP. Switch on only when PVERP's sign-in button works.")) return; await call("/api/team/erp-settings", "POST", { passwordAdminsOnly: on }); }} />
          <b>Password sign-in for admins only</b> — sales and design team come in from PVERP
        </label>
      </section>

      <WhatsAppViaPverp s={whatsapp} clients={clients} busy={busy} call={call} setNote={setNote} />

      <section className="card space-y-2 p-5">
        <h2 className="font-bold text-ink">Round robin — who gets the next enquiry</h2>
        <p className="text-sm text-muted">Website enquiries (and ERP quotes with no salesperson) go to the active salespeople in turn. The sales team comes from PVERP: pushed by the ERP or read every night at 2 am from the sales-team URL below. Someone the ERP marks inactive is switched off here and their open leads (not LOST / WON) go to the others.</p>
        {sellers.length === 0 ? <p className="text-sm text-alert-600">No active salesperson in the rotation — enquiries go to the admin.</p> : (
          <ol className="flex flex-wrap gap-2 text-xs">
            {sellers.map((u) => (
              <li key={u.id} className={`rounded-full px-3 py-1 ring-1 ${u.next ? "bg-ink text-white ring-ink" : "bg-white ring-slate-200"}`} title={u.email}>
                {u.next ? "▶ next: " : ""}{u.name}{u.erpUserId ? "" : " (not from ERP)"} · {u.open} open
              </li>
            ))}
          </ol>
        )}
      </section>

      {clients.map((c) => <Lock key={`lock-${c.id}`} c={c} busy={busy} call={call} setNote={setNote} />)}

      {clients.map((c) => (
        <form key={c.id} className="card space-y-3 p-5" onSubmit={async (e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const token = String(f.get("erpToken") ?? "").trim();
          const ok = await call(`/api/team/erp-clients/${c.id}`, "PATCH", { name: f.get("name"), baseUrl: f.get("baseUrl"), signToPverp: f.get("signToPverp") === "on", progressEvents: f.get("progressEvents") === "on", ...(token ? { erpToken: token } : {}), webhookUrl: f.get("webhookUrl"), statusEvents: f.get("statusEvents") === "on", usersUrl: f.get("usersUrl"), surveyUrl: f.get("surveyUrl") });
          if (ok) { (e.target as HTMLFormElement).querySelector<HTMLInputElement>("input[name=erpToken]")!.value = ""; setNote(`${c.name}: saved.`); }
        }}>
          <div className="flex flex-wrap items-center gap-2">
            <input name="name" defaultValue={c.name} className="input w-auto font-semibold" />
            <Chip tone={c.active ? "money" : "neutral"}>{c.active ? "Active" : "Disabled"}</Chip>
            <span className="text-xs text-muted">Key {c.prefix}… · {c.surveys} surveys · last call {c.lastUsed}</span>
          </div>
          <TestMode c={c} busy={busy} call={call} />
          <div className="grid gap-3 sm:grid-cols-2">
            <label><span className="label">PVERP base URL (only this changes when PVERP moves to its live server)</span><input name="baseUrl" defaultValue={c.baseUrl} placeholder={c.baseInUse} className="input" /><span className="mt-0.5 block text-[11px] text-muted">{c.baseUrl ? "Set here." : "Empty: the built-in address above is used."}</span></label>
            <label><span className="label">PVERP API token (sent as Authorization: Bearer …, kept encrypted)</span>
              <div className="flex gap-2">
                <input name="erpToken" type="password" autoComplete="off" placeholder={c.tokenLast4 ? `saved · ends ${c.tokenLast4} (type to replace)` : "pverp_evg_…"} className="input" />
                {c.tokenLast4 && <button type="button" className="btn-ghost px-2 text-xs" disabled={busy} onClick={() => { if (confirm("Remove PVERP's token from the portal?")) call(`/api/team/erp-clients/${c.id}`, "PATCH", { clearErpToken: true }); }}>Remove</button>}
              </div>
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-xs"><input type="checkbox" name="progressEvents" defaultChecked={c.progressEvents} className="h-4 w-4 accent-brand-600" />Tell PVERP each step (received, in design, sent to customer with the link, approved, changes asked, cancelled) at {"{base URL}"}/api/external/evergreen-design/webhook, and send the approved design to …/requests/{"{designId}"}/design</label>
            <label className="flex items-center gap-2 text-xs"><input type="checkbox" name="signToPverp" defaultChecked={c.signToPverp} className="h-4 w-4 accent-brand-600" />Also send our X-Signature with the token (only if PVERP has this connection&apos;s signing secret)</label>
            <button type="button" className="btn-ghost ml-auto px-3 py-1 text-xs" disabled={busy} onClick={async () => { const j = (await call(`/api/team/erp-clients/${c.id}`, "POST", { action: "testPverp" })) as { ok: boolean; status: number | null; said: string } | null; if (j) setNote(`${j.ok ? "✓ PVERP answered" : "✗ PVERP did not answer as expected"}${j.status ? ` (HTTP ${j.status})` : ""}: ${j.said}`); }}>Test connection to PVERP</button>
          </div>
          <p className="text-xs text-muted">Addresses below may be full (https://…) or a path starting with <code>/</code> under the base URL. A design request&apos;s site survey is read from {c.surveyAddr ? <code className="break-all">{c.surveyAddr}</code> : <b className="text-alert-600">— set the base URL</b>}.</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
            <label><span className="label">Webhook URL (API 3 — final files)</span><input name="webhookUrl" defaultValue={c.webhookUrl} placeholder="https://erp.example.com/hooks/evergreen" className="input" /></label>
            <label className="flex items-end gap-2 pb-2 text-sm"><input type="checkbox" name="statusEvents" defaultChecked={c.statusEvents} className="h-4 w-4 accent-brand-600" />Also send status changes</label>
          </div>
          <label className="block"><span className="label">Site-survey URL (empty = base URL + /api/external/evergreen-design/requests/{"{designId}"}; read live, never stored)</span><input name="surveyUrl" defaultValue={c.surveyUrl} placeholder="/api/external/evergreen-design/requests/{designId}" className="input" /></label>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
            <label><span className="label">Sales-team URL (read every night, signed GET)</span><input name="usersUrl" defaultValue={c.usersUrl} placeholder="https://erp.example.com/api/evergreen/sales-team" className="input" /></label>
            <div className="flex items-end pb-1">
              <button type="button" className="btn-ghost" disabled={busy || !c.usersUrl} onClick={async () => { const j = await call(`/api/team/erp-clients/${c.id}`, "POST", { action: "syncUsers" }); if (j) setNote(`Sales team synced: ${j.created} new, ${j.updated} updated, ${j.deactivated} inactive, ${j.reassigned} leads moved`); }}>Sync sales team now</button>
            </div>
          </div>
          <p className="text-xs text-muted">Last sales-team sync: {c.usersSynced}{c.usersNote ? ` · ${c.usersNote}` : ""}</p>
          <div className="flex flex-wrap gap-2">
            <button className="btn-primary" disabled={busy}>Save</button>
            <button type="button" className="btn-ghost" disabled={busy} onClick={async () => { if (confirm("Issue a new API key? The old key stops working at once.")) { const j = await call(`/api/team/erp-clients/${c.id}`, "POST", { rotate: "key" }); if (j) setShown({ title: `New API key for ${c.name}`, apiKey: j.apiKey }); } }}>New API key</button>
            <button type="button" className="btn-ghost" disabled={busy} onClick={async () => { if (confirm("Issue a new signing secret? The old one keeps working on calls from PVERP for 24 hours; the portal signs its own calls with the new one at once.")) { const j = await call(`/api/team/erp-clients/${c.id}`, "POST", { rotate: "secret" }); if (j) setShown({ title: `New signing secret for ${c.name}`, signingSecret: j.signingSecret }); } }}>New signing secret</button>
            <button type="button" className="btn-ghost text-alert-600" disabled={busy} onClick={() => call(`/api/team/erp-clients/${c.id}`, "PATCH", { active: !c.active })}>{c.active ? "Disable" : "Enable"}</button>
          </div>
        </form>
      ))}

      <form className="card flex flex-wrap items-end gap-2 p-5" onSubmit={async (e) => {
        e.preventDefault();
        const form = e.currentTarget; // React clears currentTarget after an await
        const f = new FormData(form);
        const j = await call("/api/team/erp-clients", "POST", { name: f.get("name"), webhookUrl: f.get("webhookUrl"), test: f.get("test") === "on" });
        if (j) { setShown({ title: `New ERP connection: ${String(f.get("name"))}`, apiKey: j.apiKey, signingSecret: j.signingSecret }); form.reset(); }
      }}>
        <label className="min-w-48 flex-1"><span className="label">{clients.length ? "Add another ERP" : "Connect the ERP"}</span><input name="name" required minLength={2} placeholder="ERP name" className="input" /></label>
        <label className="min-w-64 flex-[2]"><span className="label">Webhook URL (can be added later)</span><input name="webhookUrl" placeholder="https://…" className="input" /></label>
        <label className="flex items-center gap-2 pb-2 text-xs"><input type="checkbox" name="test" className="h-4 w-4 accent-brand-600" />Sandbox key (evg_test_…) for PVERP&apos;s testing</label>
        <button className="btn-primary" disabled={busy}>Create key</button>
      </form>
      <section className="card p-5" aria-label="Addresses for PVERP">
        <h2 className="font-bold text-ink">Addresses for PVERP</h2>
        <p className="text-sm text-muted">Give these to the PVERP team with the API key and signing secret (shown once when you press Create key / New API key / New signing secret).</p>
        <Endpoints baseUrl={baseUrl} />
      </section>

      <section className="card overflow-x-auto p-5">
        <h2 className="font-bold text-ink">Webhook calls to the ERP</h2>
        <table className="mt-2 w-full min-w-[640px] text-xs">
          <thead><tr className="text-left text-muted"><th className="py-1">When</th><th>Survey</th><th>Event</th><th>Status</th><th>Tries</th><th>Last answer</th><th /></tr></thead>
          <tbody className="divide-y divide-slate-100">
            {deliveries.length === 0 && <tr><td colSpan={7} className="py-4 text-center text-muted max-lg:text-left">Nothing sent yet.</td></tr>}
            {deliveries.map((d) => (
              <tr key={d.id}>
                <td className="py-1.5">{d.at}</td>
                <td><a className="text-brand-600" href={`/team/surveys/${d.surveyId}`}>{d.surveyCode}</a></td>
                <td>{d.event}</td>
                <td><Chip tone={d.status === "DELIVERED" ? "money" : d.status === "FAILED" ? "alert" : "energy"}>{d.status.toLowerCase()}</Chip>{d.next && <div className="text-muted">next {d.next}</div>}</td>
                <td>{d.attempts}</td>
                <td className="max-w-[320px]">
                  <div className="truncate" title={d.lastResponse ?? ""}>{d.lastStatus ? `HTTP ${d.lastStatus} ` : ""}{d.lastResponse}</div>
                  {d.warning && <div className="mt-0.5 rounded bg-alert-50 px-1.5 py-0.5 font-semibold whitespace-normal text-alert-600">{d.warning}</div>}
                  {d.files && (
                    <details className="mt-0.5">
                      <summary className="cursor-pointer text-muted" title={`eventId ${d.eventId}`}>{d.files.length} file{d.files.length === 1 ? "" : "s"} sent{d.left?.length ? `, ${d.left.length} left out` : ""}</summary>
                      <ul className="mt-0.5 space-y-0.5">
                        {d.files.map((f) => <li key={f.fileName}><code>{f.fileName}</code> <span className="text-muted">{f.mimeType} · {f.sizeBytes.toLocaleString("en-IN")} B</span></li>)}
                        {d.left?.map((f) => <li key={f.fileName} className="text-alert-600">Left out: <code>{f.fileName}</code> ({f.reason})</li>)}
                        <li className="text-muted">eventId <code>{d.eventId}</code></li>
                      </ul>
                    </details>
                  )}
                </td>
                <td>{d.status !== "DELIVERED" && <button className="btn-ghost px-2 py-0.5 text-xs" disabled={busy} onClick={async () => { const j = await call(`/api/team/erp-deliveries/${d.id}`, "POST", {}); if (j) setAnswer(j as DeliveryResultView); }}>Send now</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
