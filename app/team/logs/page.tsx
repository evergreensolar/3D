// Admin: the API log (every call between the portal and PVERP, both ways) and, beside it, the sign-in log.
import Link from "next/link";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { requireTeamUser } from "@/lib/auth/session";
import { PageHeader, Chip, rv } from "@/components/ui/kit";
import { formatIST } from "@/lib/time";
import { headers } from "next/headers";
import { callerIp, netOf } from "@/lib/erp/guard";
import { cleanIpEntry, isPrivate, liftedForOffice, OFFICE_FACTOR, OFFICE_PEOPLE, offices, ready, THRESHOLD, WEIGHTS } from "@/lib/security/shield";
import { AllowForm, BlockForm, NeverBlockButton, RowButton } from "./SecurityAdmin";
import { Segmented } from "@/components/ui/Segmented";

export const dynamic = "force-dynamic";
export const metadata = { title: "Logs" };

const PAGE = 50;
const KIND: Record<string, string> = {
  STAFF_PASSWORD: "Team · password", PVERP_SSO: "Team · from PVERP", FIELD_OTP: "Site engineer · OTP", CUSTOMER_OTP: "Customer · project OTP",
  QUOTE_OTP: "Customer · quotation OTP", QUOTE_MOBILE: "Customer · quotation mobile", QUOTE_CODE: "Customer · access code", SIGN_OUT: "Signed out",
  PASSWORD_CHANGE: "Team · password changed", PASSWORD_RESET: "Team · forgot password",
};

type SP = { tab?: string; dir?: string; client?: string; res?: string; q?: string; kind?: string; before?: string; ip?: string };

const EVENT: Record<string, { label: string; tone: "alert" | "sun" | "money" | "navy" | "meet" }> = {
  RATE_LIMIT: { label: "Too many requests", tone: "sun" }, AI_BOT: { label: "AI / scraper bot", tone: "sun" }, SCRIPT: { label: "Script / headless browser", tone: "sun" },
  PROBE: { label: "Probing for weak spots", tone: "alert" }, LOGIN_FAIL: { label: "Failed sign-in", tone: "sun" },
  AUTO_BLOCK: { label: "Blocked automatically", tone: "alert" }, MANUAL_BLOCK: { label: "Blocked by an admin", tone: "alert" }, UNBLOCK: { label: "Unblocked", tone: "money" },
  ALLOW: { label: "Added to never-block", tone: "navy" }, UNALLOW: { label: "Removed from never-block", tone: "meet" },
};

/** The database this copy of the portal uses (name, host and user only — never the password). */
function database() {
  try {
    const u = new URL(process.env.DATABASE_URL ?? "");
    return { name: decodeURIComponent(u.pathname.replace(/^\//, "")) || "—", host: `${u.hostname}${u.port ? `:${u.port}` : ""}`, user: decodeURIComponent(u.username) };
  } catch {
    return null;
  }
}

const at = (d: Date) => formatIST(d, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", second: "2-digit" });

export default async function LogsPage({ searchParams }: { searchParams: Promise<SP> }) {
  await requireTeamUser(["ADMIN"]);
  const sp = await searchParams;
  const tab = sp.tab === "signin" || sp.tab === "security" || sp.tab === "viewer" ? sp.tab : "api";
  const before = sp.before && !Number.isNaN(Date.parse(sp.before)) ? new Date(sp.before) : null;
  const link = (o: Partial<SP>) => {
    const m = { ...sp, ...o };
    const qs = Object.entries(m).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join("&");
    return `/team/logs${qs ? `?${qs}` : ""}`;
  };
  const dbi = database();
  const tabs = [{ key: "api", label: "API log" }, { key: "signin", label: "Sign-in log" }, { key: "security", label: "Security · blocked addresses" }, { key: "viewer", label: "3D loading" }];

  return (
    <main className="mx-auto max-w-7xl px-4 pt-6 pb-16 sm:px-6 sm:pt-8">
      <PageHeader eyebrow={["Admin", "Logs"]} title="What came in, what went out, who signed in"
        sentence={<>Every call between the portal and PVERP, both ways, with its answer — and every sign-in and sign-out. Keys, tickets and link tokens are hidden; site-survey details from PVERP are not kept. API log: 90 days, sign-in log: a year, security log: 90 days. <Link className="font-semibold text-brand-600" href="/team/surveys/erp">ERP connection &amp; PVERP lock →</Link></>} />
      {dbi && <p {...rv(3)} className="reveal mt-3 text-xs text-muted">Database: <b className="text-ink">{dbi.name}</b> on {dbi.host}{dbi.user ? ` · user ${dbi.user}` : ""}</p>}
      <div {...rv(4)} className="reveal mt-6 flex flex-wrap gap-2">
        <Segmented ariaLabel="Log" tone="brand" wrap value={tab} trackClassName="gap-0.5 rounded-3xl bg-white p-1 ring-1 ring-slate-200"
          options={tabs.map((t) => ({ value: t.key, label: t.label, href: `/team/logs?tab=${t.key}` }))} />
      </div>
      {tab === "api" ? await ApiLogView(sp, before, link) : tab === "signin" ? await SignInView(sp, before, link) : tab === "viewer" ? await ViewerView(sp, before, link) : await SecurityView(sp, before, link)}
    </main>
  );
}

async function ApiLogView(sp: SP, before: Date | null, link: (o: Partial<SP>) => string) {
  const where: Prisma.ApiLogWhereInput = {
    ...(sp.dir === "IN" || sp.dir === "OUT" ? { direction: sp.dir } : {}),
    ...(sp.client ? { erpClientId: sp.client } : {}),
    ...(sp.res === "ok" ? { ok: true } : sp.res === "failed" ? { ok: false, blocked: false } : sp.res === "blocked" ? { blocked: true } : {}),
    ...(sp.q ? { OR: [{ url: { contains: sp.q } }, { ip: { contains: sp.q } }, { what: { contains: sp.q } }, { reqBody: { contains: sp.q } }] } : {}),
    ...(before ? { at: { lt: before } } : {}),
  };
  const [rows, clients, day] = await Promise.all([
    db.apiLog.findMany({ where, orderBy: { at: "desc" }, take: PAGE + 1 }),
    db.erpClient.findMany({ select: { id: true, name: true }, orderBy: { createdAt: "asc" } }),
    db.apiLog.groupBy({ by: ["direction", "ok", "blocked"], where: { at: { gt: new Date(Date.now() - 86_400_000) } }, _count: { _all: true } }),
  ]);
  const more = rows.length > PAGE;
  const list = rows.slice(0, PAGE);
  const count = (f: (r: (typeof day)[number]) => boolean) => day.filter(f).reduce((a, r) => a + r._count._all, 0);
  return (
    <>
      <p className="mt-3 text-xs text-muted">Last 24 hours: <b>{count((r) => r.direction === "IN")}</b> in · <b>{count((r) => r.direction === "OUT")}</b> out · <b className="text-alert-600">{count((r) => !r.ok && !r.blocked)}</b> failed · <b className="text-alert-600">{count((r) => r.blocked)}</b> refused</p>
      <form className="mt-3 flex flex-wrap items-end gap-2 text-sm">
        <input type="hidden" name="tab" value="api" />
        <select name="dir" defaultValue={sp.dir ?? ""} className="input w-auto" aria-label="Direction"><option value="">In and out</option><option value="IN">In (PVERP → portal)</option><option value="OUT">Out (portal → PVERP)</option></select>
        <select name="res" defaultValue={sp.res ?? ""} className="input w-auto" aria-label="Result"><option value="">Every result</option><option value="ok">OK</option><option value="failed">Failed</option><option value="blocked">Refused (lock, key, signature)</option></select>
        {clients.length > 1 && <select name="client" defaultValue={sp.client ?? ""} className="input w-auto" aria-label="Connection"><option value="">Every connection</option>{clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}
        <input name="q" defaultValue={sp.q} placeholder="Search address, IP, design id…" className="input w-64" />
        <button className="btn-primary px-4">Show</button>
        {(sp.dir || sp.res || sp.client || sp.q) && <Link href="/team/logs?tab=api" className="btn-ghost px-3 text-xs">Clear</Link>}
      </form>
      <div className="card mt-3 divide-y divide-slate-100">
        {list.length === 0 && <p className="p-6 text-center text-sm text-muted">No calls yet{sp.q || sp.dir || sp.res ? " that match" : ""}.</p>}
        {list.map((r) => (
          <details key={r.id} className="group px-4 py-2.5 text-sm">
            <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1">
              <span className="w-36 shrink-0 text-xs text-muted tabular-nums">{at(r.at)}</span>
              <Chip tone={r.direction === "IN" ? "navy" : "meet"}>{r.direction === "IN" ? "← in" : "→ out"}</Chip>
              <Chip tone={r.blocked ? "alert" : r.ok ? "money" : "sun"}>{r.blocked ? "refused" : r.status ?? "no answer"}</Chip>
              <span className="font-semibold text-ink">{r.what ?? "—"}</span>
              <code className="min-w-0 flex-1 truncate text-xs text-muted">{r.method} {r.url}</code>
              <span className="text-xs text-muted tabular-nums">{r.ms} ms{r.direction === "IN" && r.ip ? ` · ${r.ip}` : ""}</span>
            </summary>
            <div className="mt-2 grid gap-3 pb-2 text-xs">
              <p className="text-muted">{r.clientName ?? "Unknown caller"} · {r.method} <code className="break-all">{r.url}</code>{r.ipChain ? <> · <span title="Headers the proxy sent">{r.ipChain}</span></> : null}</p>
              {r.error && <p className="rounded-lg bg-alert-50 p-2 text-alert-600">{r.error}</p>}
              <div className="grid gap-3 lg:grid-cols-2">
                <Body title={r.direction === "IN" ? "What PVERP sent" : "What the portal sent"} text={r.reqBody} bytes={r.reqBytes} />
                <Body title={r.direction === "IN" ? "What the portal answered" : "What PVERP answered"} text={r.resBody} bytes={r.resBytes} />
              </div>
            </div>
          </details>
        ))}
      </div>
      {more && <div className="mt-3 text-center"><Link className="btn-ghost" href={link({ before: list[list.length - 1].at.toISOString() })}>Older →</Link></div>}
    </>
  );
}

function Body({ title, text, bytes }: { title: string; text: string | null; bytes: number | null }) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] font-semibold text-muted uppercase">{title}{bytes ? ` · ${bytes.toLocaleString("en-IN")} bytes` : ""}</div>
      {text ? <pre className="mt-1 max-h-80 overflow-auto rounded-lg bg-canvas p-2 text-[11px] leading-snug whitespace-pre-wrap break-all">{text}</pre> : <p className="mt-1 text-muted">(empty)</p>}
    </div>
  );
}

async function SignInView(sp: SP, before: Date | null, link: (o: Partial<SP>) => string) {
  const where: Prisma.LoginLogWhereInput = {
    ...(sp.kind && KIND[sp.kind] ? { kind: sp.kind } : {}),
    ...(sp.res === "ok" ? { ok: true } : sp.res === "failed" ? { ok: false } : {}),
    ...(sp.q ? { OR: [{ who: { contains: sp.q } }, { ip: { contains: sp.q } }, { detail: { contains: sp.q } }] } : {}),
    ...(before ? { at: { lt: before } } : {}),
  };
  const [rows, failedDay] = await Promise.all([
    db.loginLog.findMany({ where, orderBy: { at: "desc" }, take: PAGE + 1 }),
    db.loginLog.count({ where: { ok: false, at: { gt: new Date(Date.now() - 86_400_000) } } }),
  ]);
  const more = rows.length > PAGE;
  const list = rows.slice(0, PAGE);
  return (
    <>
      <p className="mt-3 text-xs text-muted">Failed sign-ins in the last 24 hours: <b className={failedDay ? "text-alert-600" : ""}>{failedDay}</b></p>
      <form className="mt-3 flex flex-wrap items-end gap-2 text-sm">
        <input type="hidden" name="tab" value="signin" />
        <select name="kind" defaultValue={sp.kind ?? ""} className="input w-auto" aria-label="Kind"><option value="">Every kind</option>{Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <select name="res" defaultValue={sp.res ?? ""} className="input w-auto" aria-label="Result"><option value="">OK and failed</option><option value="ok">OK</option><option value="failed">Failed</option></select>
        <input name="q" defaultValue={sp.q} placeholder="Search name, e-mail, IP, code…" className="input w-64" />
        <button className="btn-primary px-4">Show</button>
        {(sp.kind || sp.res || sp.q) && <Link href="/team/logs?tab=signin" className="btn-ghost px-3 text-xs">Clear</Link>}
      </form>
      <div className="card mt-3 overflow-x-auto">
        <table className="w-full min-w-[760px] text-sm">
          <thead><tr className="text-left text-[11px] text-muted uppercase"><th className="px-4 py-2.5 font-semibold">When</th><th className="px-3 font-semibold">Who</th><th className="px-3 font-semibold">How</th><th className="px-3 font-semibold">Result</th><th className="px-3 font-semibold">Details</th><th className="px-3 font-semibold">Address · device</th></tr></thead>
          <tbody className="divide-y divide-slate-100">
            {list.length === 0 && <tr><td colSpan={6} className="p-6 text-center text-muted">No sign-ins yet{sp.q || sp.kind || sp.res ? " that match" : ""}.</td></tr>}
            {list.map((r) => (
              <tr key={r.id} className="align-top">
                <td className="px-4 py-2 text-xs text-muted tabular-nums whitespace-nowrap">{at(r.at)}</td>
                <td className="px-3 py-2 font-semibold text-ink">{r.who ?? "—"}</td>
                <td className="px-3 py-2 text-xs">{KIND[r.kind] ?? r.kind}</td>
                <td className="px-3 py-2"><Chip tone={r.ok ? "money" : "alert"}>{r.kind === "SIGN_OUT" ? "out" : r.ok ? "signed in" : "failed"}</Chip></td>
                <td className="px-3 py-2 text-xs text-muted">{r.detail}</td>
                <td className="max-w-[260px] px-3 py-2 text-xs text-muted"><div>{r.ip ?? "—"}</div><div className="truncate" title={r.userAgent ?? ""}>{r.userAgent}</div></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {more && <div className="mt-3 text-center"><Link className="btn-ghost" href={link({ before: list[list.length - 1].at.toISOString() })}>Older →</Link></div>}
    </>
  );
}

const sec = (ms: number | null) => (ms == null ? "—" : ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : ms < 120_000 ? `${Math.round(ms / 1000)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);

/** How long the 3D design took to open on each computer: download, then opening it in the browser. */
async function ViewerView(sp: SP, before: Date | null, link: (o: Partial<SP>) => string) {
  const where: Prisma.ViewerLoadLogWhereInput = {
    ...(sp.res === "ok" ? { ok: true } : sp.res === "failed" ? { ok: false } : sp.res === "slow" ? { totalMs: { gte: 30_000 } } : {}),
    ...(sp.q ? { OR: [{ who: { contains: sp.q } }, { ip: { contains: sp.q } }, { browser: { contains: sp.q } }, { gpu: { contains: sp.q } }] } : {}),
    ...(before ? { at: { lt: before } } : {}),
  };
  const rows = await db.viewerLoadLog.findMany({ where, orderBy: { at: "desc" }, take: PAGE + 1 });
  const more = rows.length > PAGE;
  const list = rows.slice(0, PAGE);
  const projects = new Map((await db.project.findMany({ where: { id: { in: [...new Set(list.map((r) => r.projectId).filter((x): x is string => !!x))] } }, select: { id: true, code: true, customerName: true } })).map((x) => [x.id, x]));
  return (
    <>
      <p className="mt-3 text-xs text-muted">Each time someone opens a project&apos;s 3D design: how long the download took, then how long this computer took to open it, with its browser and graphics. <b>Software graphics</b> = the browser draws 3D without the graphics card (hardware acceleration off) — slow. A slow download with retries on some PCs only usually means an antivirus scanning web pages (HTTPS scanning). <Link href="/team/network" className="font-semibold text-brand-600">Network test</Link> — run it on a slow PC and on a fast one to compare (results appear here). Kept 60 days.</p>
      <form className="mt-3 flex flex-wrap items-end gap-2 text-sm">
        <input type="hidden" name="tab" value="viewer" />
        <select name="res" defaultValue={sp.res ?? ""} className="input w-auto" aria-label="Result"><option value="">Every opening</option><option value="slow">Slow (30 s or more)</option><option value="failed">Failed</option><option value="ok">Opened</option></select>
        <input name="q" defaultValue={sp.q} placeholder="Search name, IP, browser, graphics…" className="input w-64" />
        <button className="btn-primary px-4">Show</button>
        {(sp.res || sp.q) && <Link href="/team/logs?tab=viewer" className="btn-ghost px-3 text-xs">Clear</Link>}
      </form>
      <div className="card mt-3 overflow-x-auto">
        <table className="w-full min-w-[900px] text-sm">
          <thead><tr className="text-left text-[11px] text-muted uppercase"><th className="px-4 py-2.5 font-semibold">When</th><th className="px-3 font-semibold">Who · project</th><th className="px-3 font-semibold">Result</th><th className="px-3 font-semibold">Download</th><th className="px-3 font-semibold">Opening</th><th className="px-3 font-semibold">Browser · graphics</th><th className="px-3 font-semibold">Address</th></tr></thead>
          <tbody className="divide-y divide-slate-100">
            {list.length === 0 && <tr><td colSpan={7} className="p-6 text-center text-muted">Nothing yet{sp.q || sp.res ? " that matches" : ""}.</td></tr>}
            {list.map((r) => {
              const pr = r.projectId ? projects.get(r.projectId) : null;
              return (
                <tr key={r.id} className="align-top" data-viewer-log-row>
                  <td className="px-4 py-2 text-xs text-muted tabular-nums whitespace-nowrap">{at(r.at)}</td>
                  <td className="px-3 py-2"><div className="font-semibold text-ink">{r.who ?? "—"}</div>{pr && <Link href={`/team/projects/${pr.id}`} className="text-xs text-brand-600">{pr.code} · {pr.customerName}</Link>}</td>
                  <td className="px-3 py-2"><Chip tone={!r.ok ? "alert" : r.totalMs >= 30_000 && !r.error ? "sun" : "money"}>{r.error?.startsWith("Network test") ? (r.ok ? "network OK" : "network slow") : r.error?.startsWith("Upload failed") ? "upload failed" : r.ok ? sec(r.totalMs) : r.error?.startsWith("Still loading") ? "still loading" : "failed"}</Chip>{r.error && <div className={`mt-1 max-w-[220px] text-xs ${r.ok ? "text-muted" : "text-alert-600"}`}>{r.error}</div>}</td>
                  <td className="px-3 py-2 text-xs tabular-nums">{r.cached ? "kept copy" : sec(r.downloadMs)}{r.bytes != null && <span className="text-muted"> · {(r.bytes / 1048576).toFixed(1)} MB</span>}{r.retries > 0 && <div className="text-sun-600">{r.retries} retr{r.retries === 1 ? "y" : "ies"}</div>}</td>
                  <td className="px-3 py-2 text-xs tabular-nums">{sec(r.openMs)}</td>
                  <td className="max-w-[300px] px-3 py-2 text-xs"><div>{r.browser}{r.cores ? ` · ${r.cores} cores` : ""}{r.memoryGb ? ` · ${r.memoryGb} GB` : ""}</div><div className="truncate text-muted" title={r.gpu ?? ""}>{r.gpu}</div>{r.software && <Chip tone="alert">software graphics</Chip>}</td>
                  <td className="px-3 py-2 text-xs text-muted">{r.ip ?? "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {more && <div className="mt-3 text-center"><Link className="btn-ghost" href={link({ before: list[list.length - 1].at.toISOString() })}>Older →</Link></div>}
    </>
  );
}

async function SecurityView(sp: SP, before: Date | null, link: (o: Partial<SP>) => string) {
  const h = await headers();
  const me = callerIp({ headers: h }).ip;
  const raw = [["x-forwarded-for", h.get("x-forwarded-for")], ["x-real-ip", h.get("x-real-ip")], ["cf-connecting-ip", h.get("cf-connecting-ip")]].filter(([, v]) => v) as [string, string][];
  const ipq = sp.ip ? cleanIpEntry(sp.ip) ?? sp.ip.trim().slice(0, 64) : null;
  await ready();
  const now = new Date();
  const where: Prisma.SecurityEventWhereInput = {
    ...(ipq ? { ip: { contains: ipq } } : {}),
    ...(sp.kind && EVENT[sp.kind] ? { kind: sp.kind } : {}),
    ...(before ? { at: { lt: before } } : {}),
  };
  const [blocks, past, allow, erp, events, day] = await Promise.all([
    db.ipBlock.findMany({ where: { OR: [{ until: null }, { until: { gt: now } }] }, orderBy: { createdAt: "desc" }, take: 500 }),
    db.ipBlock.findMany({ where: { until: { lte: now } }, orderBy: { until: "desc" }, take: 20 }),
    db.ipAllow.findMany({ orderBy: { createdAt: "desc" } }),
    db.erpClient.findMany({ select: { name: true, allowedIps: true } }),
    db.securityEvent.findMany({ where, orderBy: { at: "desc" }, take: PAGE + 1 }),
    db.securityEvent.groupBy({ by: ["kind"], where: { at: { gt: new Date(Date.now() - 86_400_000) } }, _count: { _all: true } }),
  ]);
  const more = events.length > PAGE;
  const list = events.slice(0, PAGE);
  const n = (k: string) => day.find((d) => d.kind === k)?._count._all ?? 0;
  const erpIps = erp.flatMap((c) => (c.allowedIps ?? "").split(/[\s,;]+/).filter(Boolean).map((ip) => ({ ip, who: c.name })));
  const left = (d: Date | null) => {
    if (!d) return "until unblocked";
    const m = Math.max(0, Math.round((d.getTime() - Date.now()) / 60_000));
    return m < 60 ? `${m} min left` : m < 48 * 60 ? `${Math.round(m / 60)} h left` : `${Math.round(m / 1440)} days left`;
  };
  return (
    <>
      <div className="card mt-4 p-4 text-sm">
        <h2 className="font-bold text-ink">Your address, as the portal sees it: <code className="rounded bg-canvas px-1.5 py-0.5">{me ?? "unknown"}</code>{me && isPrivate(me) ? <Chip tone="sun">a private address</Chip> : null}</h2>
        <p className="mt-1 text-xs text-muted">Check it against <a className="font-semibold text-brand-600" href="https://www.google.com/search?q=what+is+my+ip" target="_blank" rel="noreferrer">what is my IP</a>. If it is not the same, the hosting&apos;s proxy adds more hops: set <code>TRUST_PROXY_HOPS</code> (now {Math.max(1, Number(process.env.TRUST_PROXY_HOPS) || 1)}) so the right address is blocked. A private address means every visitor looks the same: blocking would then hit everyone, so private addresses are never blocked.</p>
        {raw.length > 0 && <p className="mt-1 text-[11px] text-muted break-all">{raw.map(([k, v]) => `${k}: ${v}`).join(" · ")}</p>}
      </div>

      <p className="mt-4 text-xs text-muted">Last 24 hours: <b className="text-alert-600">{n("AUTO_BLOCK")}</b> blocked automatically · <b>{blocks.reduce((a, b) => a + b.hits, 0)}</b> requests refused by the blocks now in force · <b>{n("AI_BOT")}</b> AI bots · <b>{n("SCRIPT")}</b> scripts · <b>{n("PROBE")}</b> probes · <b>{n("RATE_LIMIT")}</b> too fast · <b>{n("LOGIN_FAIL")}</b> failed sign-ins</p>
      <p className="mt-1 text-xs text-muted">How it works: each suspicious request counts ({Object.entries(WEIGHTS).map(([k, v]) => `${EVENT[k]?.label.toLowerCase() ?? k} ${v}`).join(", ")}). {THRESHOLD} within 10 minutes blocks the address — 1 hour the first time, 24 hours the second, 7 days after that (within 30 days). Blocks run out by themselves because many mobile customers share one address. Signed-in team members are never stopped. Where {OFFICE_PEOPLE} or more of the team signed in within 30 days (an office), too many requests and failed sign-ins count {OFFICE_FACTOR} times less.</p>

      <section className="card mt-4 p-4">
        <h2 className="font-bold text-ink">Blocked now <span className="text-sm font-normal text-muted">({blocks.length})</span></h2>
        <div className="mt-3"><BlockForm /></div>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[760px] text-sm">
            <thead><tr className="text-left text-[11px] text-muted uppercase"><th className="py-2 pr-3 font-semibold">Address</th><th className="px-3 font-semibold">How</th><th className="px-3 font-semibold">Why</th><th className="px-3 font-semibold">Since · how long</th><th className="px-3 font-semibold">Refused</th><th /></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {blocks.length === 0 && <tr><td colSpan={6} className="py-4 text-center text-muted">Nobody is blocked.</td></tr>}
              {blocks.map((b) => (
                <tr key={b.ip} className="align-top">
                  <td className="py-2 pr-3"><Link className="font-mono font-semibold text-ink hover:text-brand-600" href={`/team/logs?tab=security&ip=${encodeURIComponent(b.ip)}`}>{b.ip}</Link></td>
                  <td className="px-3 py-2"><Chip tone={b.source === "MANUAL" ? "navy" : "alert"}>{b.source === "MANUAL" ? `by ${b.createdBy ?? "admin"}` : "automatic"}</Chip></td>
                  <td className="px-3 py-2 text-xs text-muted">{b.reason}</td>
                  <td className="px-3 py-2 text-xs text-muted whitespace-nowrap">{at(b.createdAt)}<br />{liftedForOffice(b) ? <b className="text-money-600">not applied: an office</b> : left(b.until)}</td>
                  <td className="px-3 py-2 text-xs tabular-nums">{b.hits}{b.lastHitAt ? <span className="text-muted"> · last {at(b.lastHitAt)}</span> : null}</td>
                  <td className="py-2 text-right"><RowButton action="unblock" ip={b.ip} label="Unblock" done={`${b.ip} unblocked`} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {past.length > 0 && (
          <details className="mt-3 text-xs text-muted">
            <summary className="cursor-pointer font-semibold">Blocks that ran out ({past.length} latest)</summary>
            <ul className="mt-2 grid gap-1">{past.map((b) => <li key={b.ip}><Link className="font-mono text-ink" href={`/team/logs?tab=security&ip=${encodeURIComponent(b.ip)}`}>{b.ip}</Link> · {b.reason} · ended {b.until ? at(b.until) : ""} · {b.hits} refused</li>)}</ul>
          </details>
        )}
      </section>

      <section className="card mt-4 p-4">
        <h2 className="font-bold text-ink">Never block</h2>
        <p className="mt-1 text-xs text-muted">Add the office&apos;s internet address and anything else that must always get through. PVERP&apos;s addresses from the ERP connection are included by themselves.</p>
        <div className="mt-3"><AllowForm /></div>
        <ul className="mt-3 divide-y divide-slate-100 text-sm">
          {allow.map((a) => (
            <li key={a.ip} className="flex flex-wrap items-center gap-3 py-2">
              <code className="font-semibold text-ink">{a.ip}</code><span className="text-xs text-muted">{a.note ?? ""}{a.createdBy ? ` · added by ${a.createdBy}` : ""}</span>
              <span className="ml-auto"><RowButton action="unallow" ip={a.ip} label="Remove" done={`${a.ip} taken off the never-block list`} /></span>
            </li>
          ))}
          {erpIps.map((a) => <li key={`erp-${a.ip}`} className="flex gap-3 py-2"><code className="text-ink">{a.ip}</code><span className="text-xs text-muted">PVERP lock · {a.who}</span></li>)}
          {allow.length === 0 && erpIps.length === 0 && <li className="py-2 text-xs text-muted">Nothing yet.</li>}
        </ul>
      </section>

      {offices().length > 0 && (
        <section className="card mt-4 p-4">
          <h2 className="font-bold text-ink">Offices, found by themselves</h2>
          <p className="mt-1 text-xs text-muted">Two or more of the team signed in from these addresses. Too many requests and failed sign-ins count {OFFICE_FACTOR} times less here, but a probe, a bot or a script still blocks them. To be sure an office is never stopped, press the button.</p>
          <ul className="mt-3 divide-y divide-slate-100 text-sm">
            {offices().map((o) => {
              const safe = allow.some((a) => a.ip === o.ip);
              return (
                <li key={o.ip} className="flex flex-wrap items-center gap-3 py-2">
                  <code className="font-semibold text-ink">{o.ip}</code><span className="text-xs text-muted">{o.people} of the team{me && netOf(me) === o.ip ? " · your address now" : ""}</span>
                  <span className="ml-auto">{safe ? <Chip tone="money">never blocked</Chip> : <NeverBlockButton ip={o.ip} />}</span>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <h2 className="mt-6 font-bold text-ink">Security log</h2>
      <form className="mt-2 flex flex-wrap items-end gap-2 text-sm">
        <input type="hidden" name="tab" value="security" />
        <select name="kind" defaultValue={sp.kind ?? ""} className="input w-auto" aria-label="Kind"><option value="">Everything</option>{Object.entries(EVENT).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select>
        <input name="ip" defaultValue={sp.ip} placeholder="Address…" className="input w-56" />
        <button className="btn-primary px-4">Show</button>
        {(sp.kind || sp.ip) && <Link href="/team/logs?tab=security" className="btn-ghost px-3 text-xs">Clear</Link>}
      </form>
      <div className="card mt-3 overflow-x-auto">
        <table className="w-full min-w-[760px] text-sm">
          <thead><tr className="text-left text-[11px] text-muted uppercase"><th className="px-4 py-2.5 font-semibold">When</th><th className="px-3 font-semibold">Address</th><th className="px-3 font-semibold">What</th><th className="px-3 font-semibold">Details</th><th className="px-3 font-semibold">Page · device</th></tr></thead>
          <tbody className="divide-y divide-slate-100">
            {list.length === 0 && <tr><td colSpan={5} className="p-6 text-center text-muted">Nothing suspicious yet{sp.ip || sp.kind ? " that matches" : ""}.</td></tr>}
            {list.map((e) => (
              <tr key={e.id} className="align-top">
                <td className="px-4 py-2 text-xs text-muted tabular-nums whitespace-nowrap">{at(e.at)}</td>
                <td className="px-3 py-2"><Link className="font-mono text-xs font-semibold text-ink hover:text-brand-600" href={`/team/logs?tab=security&ip=${encodeURIComponent(e.ip)}`}>{e.ip}</Link></td>
                <td className="px-3 py-2"><Chip tone={EVENT[e.kind]?.tone ?? "sun"}>{EVENT[e.kind]?.label ?? e.kind}</Chip></td>
                <td className="max-w-[280px] px-3 py-2 text-xs text-muted">{e.detail}</td>
                <td className="max-w-[300px] px-3 py-2 text-xs text-muted"><div className="truncate" title={e.path ?? ""}>{e.path}</div><div className="truncate" title={e.userAgent ?? ""}>{e.userAgent}</div></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {more && <div className="mt-3 text-center"><Link className="btn-ghost" href={link({ before: list[list.length - 1].at.toISOString() })}>Older →</Link></div>}
    </>
  );
}
