// PVERP's site survey laid out like PVERP's own "Site survey report": survey and people, system, roof,
// measurements, earthing, electrical, cabling, PVERP's quotation, then photos, drawings, videos, voice remarks and
// documents, and last
// every other field PVERP sent. Read by lib/erp/survey-report.ts. Unit checks are notes only: no value is changed.
// Server component; photos and videos open in the page's viewer (data-media-view); only links the PVERP lock
// allows are shown.
import type { ReactNode } from "react";
import type { ReportMedia, ReportQuotation, ReportRow, SurveyReport as Report } from "@/lib/erp/survey-report";
import { leafPaths, withTeamNames } from "@/lib/erp/survey-report";
import { Node } from "./SurveyJson";

function Block({ title, children, note }: { title: string; children: ReactNode; note?: string }) {
  return (
    <section className="rounded-xl p-4 ring-1 ring-slate-200">
      <h3 className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-300 pb-1.5 text-[11px] font-semibold tracking-wider text-ink uppercase">
        {title}{note && <span className="font-normal tracking-normal text-muted normal-case">{note}</span>}
      </h3>
      {children}
    </section>
  );
}

function Flag({ text }: { text: string }) {
  return <p className="mt-1 rounded-lg bg-amber-50 px-2 py-1 text-[11px] leading-snug text-amber-900 ring-1 ring-amber-200">⚠ {text}</p>;
}

function Rows({ rows }: { rows: ReportRow[] }) {
  if (!rows.length) return null;
  return (
    <dl className="mt-1 grid gap-x-8 sm:grid-cols-2">
      {rows.map((r) => (
        <div key={r.path + r.label} className={`border-b border-dashed border-slate-200 py-1.5 ${r.value.length > 42 || r.flag ? "sm:col-span-2" : ""}`}>
          <div className="flex items-baseline justify-between gap-4">
            <dt className="shrink-0 text-muted">{r.label}</dt>
            <dd className={`min-w-0 text-right font-semibold break-words ${r.value === "—" ? "text-muted" : "text-ink"}`}>
              {r.href ? <a href={r.href} target="_blank" rel="noopener noreferrer" className="text-brand-600">{r.value}</a> : r.value}
            </dd>
          </div>
          {r.note && <p className="mt-0.5 text-right text-[11px] text-muted">{r.note}</p>}
          {r.flag && <Flag text={r.flag} />}
        </div>
      ))}
    </dl>
  );
}

function Quotation({ q }: { q: ReportQuotation }) {
  return (
    <>
      {q.hint && <p className="mt-2 rounded-lg bg-canvas px-3 py-2 text-sm font-semibold text-ink">{q.hint} <span className="text-[11px] font-normal text-muted">(worked out from the item lines below)</span></p>}
      {q.notes.map((n, i) => <p key={i} className="mt-1 text-[11px] text-muted">{n}</p>)}
      <Rows rows={q.rows} />
      {q.items.length > 0 && (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-300 text-[11px] text-muted">
                <th className="py-1.5 pr-2 font-semibold">#</th><th className="py-1.5 pr-3 font-semibold">Item</th><th className="py-1.5 pr-3 font-semibold">Category</th>
                <th className="py-1.5 pr-3 text-right font-semibold">Quantity</th><th className="py-1.5 text-right font-semibold">Warranty</th>
              </tr>
            </thead>
            <tbody>
              {q.items.map((it, i) => (
                <tr key={it.path} className="border-b border-dashed border-slate-200 align-top">
                  <td className="py-1.5 pr-2 text-muted">{i + 1}</td>
                  <td className="py-1.5 pr-3">
                    {it.specification || (it.description && it.description !== it.name) ? (
                      <details>
                        <summary className="cursor-pointer font-semibold text-ink">{it.name ?? "—"}</summary>
                        <dl className="mt-1 space-y-0.5 text-[11px] text-muted">
                          {it.specification && <div><dt className="inline font-semibold">Specification: </dt><dd className="inline">{it.specification.slice(0, 600)}{it.specification.length > 600 ? "…" : ""}</dd></div>}
                          {it.description && it.description !== it.name && <div><dt className="inline font-semibold">Description: </dt><dd className="inline">{it.description.slice(0, 600)}{it.description.length > 600 ? "…" : ""}</dd></div>}
                        </dl>
                      </details>
                    ) : <span className="font-semibold text-ink">{it.name ?? "—"}</span>}
                  </td>
                  <td className="py-1.5 pr-3 text-muted">{it.category ?? "—"}</td>
                  <td className="py-1.5 pr-3 text-right font-semibold whitespace-nowrap text-ink">{it.quantity ?? "—"}</td>
                  <td className={`py-1.5 text-right whitespace-nowrap ${it.warranty ? "text-ink" : "text-muted"}`}>{it.warranty ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/** File hosts the PVERP lock does not open, with the exact entry to add (lib/erp/guard.ts blockedFileHosts). */
export interface BlockedHost { host: string; add: string | null; count: number }

function BlockedHosts({ hosts, admin, erpName }: { hosts: BlockedHost[]; admin: boolean; erpName: string }) {
  if (!hosts.length) return null;
  const addable = hosts.filter((h) => h.add), shared = hosts.filter((h) => !h.add);
  const links = (n: number) => `${n} link${n > 1 ? "s" : ""}`;
  return (
    <div className="rounded-xl bg-alert-50 p-3 text-xs text-alert-600 ring-1 ring-alert-500/30">
      <b>{hosts.reduce((a, h) => a + h.count, 0)} photo / video / file links are not opened: their host is not allowed by the lock to {erpName}.</b>
      {addable.length > 0 && (<>
        <p className="mt-1">If this is {erpName}&apos;s own storage, an admin adds {addable.length > 1 ? "these entries" : "this entry"} to <b>&quot;Other hosts PVERP keeps photos / files on&quot;</b> under {admin ? <a href="/team/surveys/erp" className="font-semibold text-brand-600">Design requests → ERP connection → Lock to PVERP</a> : "Design requests → ERP connection → Lock to PVERP (admins)"}:</p>
        <ul className="mt-1 space-y-0.5">{addable.map((h) => <li key={h.add}><code className="rounded bg-white px-1 py-0.5 font-semibold text-ink">{h.add}</code> <span className="text-muted">({links(h.count)}{h.add !== h.host ? `, e.g. ${h.host}` : ""})</span></li>)}</ul>
        <p className="mt-1 text-muted">Only that exact host is let in; the lock stays on for every other address.</p>
      </>)}
      {shared.length > 0 && <p className="mt-1">Cannot be allowed (a shared storage host or an address, open to anyone&apos;s files): {shared.map((h) => `${h.host} (${links(h.count)})`).join(", ")}. Ask {erpName} to send these links on its own bucket host (e.g. https://&lt;bucket&gt;.s3.&lt;region&gt;.amazonaws.com/…).</p>}
    </div>
  );
}

function Media({ items, linkOk }: { items: ReportMedia[]; linkOk: (u: string) => boolean }) {
  return (
    <ul className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
      {items.map((m) => (
        <li key={m.path}>
          {!linkOk(m.url) ? <div className="grid aspect-[4/3] place-items-center rounded-xl bg-canvas p-2 text-center text-[11px] text-alert-600">Not opened: {hostOf(m.url)} is not allowed by the PVERP lock</div>
            : m.kind === "image" ? <a href={m.url} data-media-view="image" data-label={m.label} target="_blank" rel="noopener noreferrer"><img src={m.url} alt={m.label} loading="lazy" referrerPolicy="no-referrer" className="aspect-[4/3] w-full rounded-xl bg-canvas object-cover ring-1 ring-black/5" /></a>
            : m.kind === "video" ? <a href={m.url} data-media-view="video" data-label={m.label} target="_blank" rel="noopener noreferrer" className="relative block"><video src={`${m.url}#t=0.5`} muted preload="metadata" className="aspect-[4/3] w-full rounded-xl bg-black object-cover" /><span className="absolute inset-0 grid place-items-center text-3xl text-white drop-shadow">▶</span></a>
            : m.kind === "audio" ? <div className="grid aspect-[4/3] place-items-center rounded-xl bg-canvas p-2"><audio src={m.url} controls preload="none" className="w-full" /></div>
            : <a href={m.url} target="_blank" rel="noopener noreferrer" className="grid aspect-[4/3] place-items-center rounded-xl bg-canvas text-xs font-semibold text-brand-600 ring-1 ring-black/5">Open file ↗</a>}
          <p className="mt-1 truncate text-xs text-ink" title={m.label}>{m.label}</p>
        </li>
      ))}
    </ul>
  );
}

const hostOf = (u: string) => { try { return new URL(u).hostname; } catch { return "the link"; } };

/**
 * `team`: portal users by PVERP user id (looked up by the page), to name people PVERP sent with only an id and add the
 * mobile of people it named without one. `blocked`: file hosts the lock does not open, with what an admin would add.
 */
export function SurveyReport({ rep, linkOk, team, blocked = [], admin = false, erpName = "PVERP" }: { rep: Report; linkOk: (u: string) => boolean; team?: ReadonlyMap<string, { name: string; phone: string | null }>; blocked?: BlockedHost[]; admin?: boolean; erpName?: string }) {
  const h = rep.head;
  const people = team ? withTeamNames(rep.people, team) : rep.people;
  const otherCount = rep.other === undefined ? 0 : leafPaths(rep.other).length;
  return (
    <div className="mt-3 space-y-3 text-sm">
      <header className="flex flex-wrap items-start justify-between gap-3 rounded-xl bg-canvas p-4">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold tracking-wider text-muted uppercase">Site survey report</p>
          <p className="mt-0.5 text-xl font-bold tracking-tight text-ink">{h.name ?? "Customer"}</p>
          {h.address && <p className="text-muted">{h.address}</p>}
          {h.rows.length > 0 && <p className="mt-1 text-xs text-muted">{h.rows.map((r) => <span key={r.path + r.label} className="mr-3 inline-block"><span>{r.label}:</span> {r.href ? <a href={r.href} target="_blank" rel="noopener noreferrer" className="font-semibold text-brand-600">{r.value} ↗</a> : <b className="text-ink">{r.value}</b>}</span>)}</p>}
        </div>
        <div className="text-right text-xs">
          {h.status && <span className="inline-block rounded-full bg-white px-2.5 py-1 font-semibold text-ink ring-1 ring-slate-200">{h.status}</span>}
          {h.reference && <p className="mt-1 text-muted">Ref. {h.reference}</p>}
        </div>
      </header>

      {rep.flags.length > 0 && (
        <div className="rounded-xl bg-amber-50 p-3 text-xs text-amber-900 ring-1 ring-amber-200">
          <b>Check with PVERP before designing ({rep.flags.length})</b>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">{rep.flags.map((f, i) => <li key={i}>{f.message} <code className="text-[10px] text-amber-700">{f.path}</code></li>)}</ul>
          <p className="mt-1 text-amber-800">Shown as PVERP sent them: nothing here has been changed or used to correct the design.</p>
        </div>
      )}

      <Block title="Survey">
        <Rows rows={rep.survey} />
        {people.length > 0 && (
          <div className="mt-3">
            <p className="text-[11px] font-semibold text-muted">Survey people and contacts</p>
            <ul className="mt-1 space-y-1">
              {people.map((p, i) => (
                <li key={i} className="flex flex-wrap items-baseline gap-x-2">
                  <b className="text-ink">{p.name ?? "—"}</b>
                  {p.roles.length > 0 && <span className="text-muted">· {p.roles.join(", ")}</span>}
                  {p.mobile && <a href={`tel:${p.mobile}`} className="font-semibold text-brand-600">{p.mobile}</a>}
                  {p.email && <a href={`mailto:${p.email}`} className="text-brand-600">{p.email}</a>}
                  {p.erpUserId && <span className="text-[11px] text-muted">PVERP id {p.erpUserId}{p.fromTeam ? " · name from the portal's sales team" : p.mobileFromTeam ? " · mobile from the portal's sales team" : ""}</span>}
                </li>
              ))}
            </ul>
          </div>
        )}
        {rep.location && (
          <p className="mt-3 text-sm">
            <span className="text-muted">Survey location: </span>
            {rep.location.text && <span className="text-ink">{rep.location.text} </span>}
            {rep.location.mapUrl && <a href={rep.location.mapUrl} target="_blank" rel="noopener noreferrer" className="font-semibold text-brand-600">({rep.location.lat}, {rep.location.lng}) on the map ↗</a>}
          </p>
        )}
      </Block>

      {rep.sections.map((s) => (
        <Block key={s.key} title={s.title}>
          <Rows rows={s.rows} />
          {s.notes.map((n, i) => (n.startsWith("PVERP sent") ? <p key={i} className="mt-2 text-[11px] text-muted">{n}</p> : <Flag key={i} text={n} />))}
        </Block>
      ))}

      {rep.quotation && (
        <Block title="Quotation in PVERP" note={rep.quotation.items.length ? `${rep.quotation.items.length} items` : undefined}>
          <Quotation q={rep.quotation} />
        </Block>
      )}

      <BlockedHosts hosts={blocked} admin={admin} erpName={erpName} />
      {rep.media.map((g) => (
        <Block key={g.key} title={g.title} note={`${g.items.length}`}>
          <Media items={g.items} linkOk={linkOk} />
        </Block>
      ))}
      {!rep.media.length && <Block title="Photos and files"><p className="mt-2 text-xs text-muted">No photo, video or file links were found in what PVERP sent.</p></Block>}

      {rep.other !== undefined && (
        <Block title="Other fields from PVERP" note={`${otherCount} not shown above`}>
          <div className="mt-2 text-xs"><Node v={rep.other} linkOk={linkOk} depth={0} /></div>
        </Block>
      )}
    </div>
  );
}
