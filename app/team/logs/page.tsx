// Admin: the API log (every call between the portal and PVERP, both ways) and, beside it, the sign-in log.
import Link from "next/link";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { requireTeamUser } from "@/lib/auth/session";
import { PageHeader, Chip, rv } from "@/components/ui/kit";
import { formatIST } from "@/lib/time";

export const dynamic = "force-dynamic";
export const metadata = { title: "Logs" };

const PAGE = 50;
const KIND: Record<string, string> = {
  STAFF_PASSWORD: "Team · password", PVERP_SSO: "Team · from PVERP", FIELD_OTP: "Site engineer · OTP", CUSTOMER_OTP: "Customer · project OTP",
  QUOTE_OTP: "Customer · quotation OTP", QUOTE_MOBILE: "Customer · quotation mobile", QUOTE_CODE: "Customer · access code", SIGN_OUT: "Signed out",
  PASSWORD_CHANGE: "Team · password changed", PASSWORD_RESET: "Team · forgot password",
};

type SP = { tab?: string; dir?: string; client?: string; res?: string; q?: string; kind?: string; before?: string };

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
  const tab = sp.tab === "signin" ? "signin" : "api";
  const before = sp.before && !Number.isNaN(Date.parse(sp.before)) ? new Date(sp.before) : null;
  const link = (o: Partial<SP>) => {
    const m = { ...sp, ...o };
    const qs = Object.entries(m).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join("&");
    return `/team/logs${qs ? `?${qs}` : ""}`;
  };
  const dbi = database();
  const tabs = [{ key: "api", label: "API log" }, { key: "signin", label: "Sign-in log" }];

  return (
    <main className="mx-auto max-w-7xl px-4 pt-6 pb-16 sm:px-6 sm:pt-8">
      <PageHeader eyebrow={["Admin", "Logs"]} title="What came in, what went out, who signed in"
        sentence={<>Every call between the portal and PVERP, both ways, with its answer — and every sign-in and sign-out. Keys, tickets and link tokens are hidden; site-survey details from PVERP are not kept. API log: 90 days, sign-in log: a year. <Link className="font-semibold text-brand-600" href="/team/surveys/erp">ERP connection &amp; PVERP lock →</Link></>} />
      {dbi && <p {...rv(3)} className="reveal mt-3 text-xs text-muted">Database: <b className="text-ink">{dbi.name}</b> on {dbi.host}{dbi.user ? ` · user ${dbi.user}` : ""}</p>}
      <div {...rv(4)} className="reveal mt-6 flex flex-wrap gap-2">
        {tabs.map((t) => (
          <Link key={t.key} href={`/team/logs?tab=${t.key}`} className={`chip ${t.key === tab ? "bg-brand-600 text-white ring-brand-600" : "bg-white text-slate-600 ring-slate-200"}`}>{t.label}</Link>
        ))}
      </div>
      {tab === "api" ? await ApiLogView(sp, before, link) : await SignInView(sp, before, link)}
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
