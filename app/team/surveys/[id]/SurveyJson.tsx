// PVERP's site survey shown as it was sent, in whatever layout: sections, label/value rows, lists, and links to
// photos (thumbnails) and files. Only links the PVERP lock allows are shown as links.
import type { ReactNode } from "react";
import { formatIST } from "@/lib/time";

const label = (k: string) => k.replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^\w/, (c) => c.toUpperCase());
const isLink = (v: unknown): v is string => typeof v === "string" && /^https?:\/\/\S+$/i.test(v);
const isImage = (u: string) => /\.(jpe?g|png|webp|gif|heic)(\?|$)/i.test(u);
const scalar = (v: unknown) => v === null || ["string", "number", "boolean"].includes(typeof v);

const isVideo = (u: string) => /\.(mp4|mov|webm|m4v)(\?|$)/i.test(u);

function Value({ v, linkOk, kind }: { v: unknown; linkOk: (u: string) => boolean; kind?: string }): ReactNode {
  if (v === null || v === undefined || v === "") return <span className="text-muted">—</span>;
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (isLink(v)) {
    if (!linkOk(v)) return <span className="text-alert-600" title={v}>link not on PVERP&apos;s domain — not opened</span>;
    if (kind === "video" || (!kind && isVideo(v))) return <a href={v} data-media-view="video" target="_blank" rel="noopener noreferrer" className="relative block h-20 w-28"><video src={`${v}#t=0.5`} muted preload="metadata" className="h-20 w-28 rounded-lg bg-black object-cover ring-1 ring-black/10" /><span className="absolute inset-0 grid place-items-center text-xl text-white drop-shadow">▶</span></a>;
    return kind === "image" || (!kind && isImage(v))
      ? <a href={v} data-media-view="image" target="_blank" rel="noopener noreferrer"><img src={v} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-20 w-28 rounded-lg object-cover ring-1 ring-black/10" /></a>
      : <a href={v} target="_blank" rel="noopener noreferrer" className="font-semibold break-all text-brand-600">Open ↗</a>;
  }
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v) && !Number.isNaN(Date.parse(v))) return <span title={v}>{formatIST(v)}</span>;
  return <span className="break-words whitespace-pre-line">{String(v)}</span>;
}

/** Any JSON value as label / value rows, lists and galleries (also used for "Other fields" in SurveyReport). */
export function Node({ v, linkOk, depth }: { v: unknown; linkOk: (u: string) => boolean; depth: number }): ReactNode {
  if (scalar(v)) return <Value v={v} linkOk={linkOk} />;
  if (depth > 8) return <span className="text-muted">…</span>;
  if (Array.isArray(v)) {
    if (!v.length) return <span className="text-muted">none</span>;
    if (v.every(scalar)) {
      const links = v.every(isLink);
      return <div className={links ? "flex flex-wrap gap-2" : ""}>{v.map((x, i) => <div key={i}><Value v={x} linkOk={linkOk} /></div>)}</div>;
    }
    // a list of files ({ label, url }): a gallery
    const fileOf = (x: unknown) => { const o = x as Record<string, unknown>; const k = ["url", "fileUrl", "downloadUrl", "link", "href", "src"].find((kk) => isLink(o?.[kk])); if (!k) return null; const c = String(o.category ?? o.mimeType ?? o.type ?? "").toLowerCase(); return { url: o[k] as string, name: [o.label, o.name, o.title, o.slot].find((n) => typeof n === "string") as string | undefined, kind: c.includes("video") ? "video" : c.includes("image") || c.includes("photo") ? "image" : c ? "file" : undefined }; };
    const files = v.map(fileOf);
    if (files.every(Boolean)) {
      return (
        <div className="flex flex-wrap gap-3">
          {files.map((f, i) => <figure key={i} className="w-28"><Value v={f!.url} linkOk={linkOk} kind={f!.kind} /><figcaption className="mt-1 truncate text-[11px] text-muted" title={f!.name}>{f!.name ?? `File ${i + 1}`}</figcaption></figure>)}
        </div>
      );
    }
    return <div className="space-y-2">{v.map((x, i) => <div key={i} className="rounded-lg bg-canvas p-2"><div className="mb-1 text-[10px] font-semibold text-muted">#{i + 1}</div><Node v={x} linkOk={linkOk} depth={depth + 1} /></div>)}</div>;
  }
  const entries = Object.entries(v as Record<string, unknown>).filter(([k]) => !k.startsWith("_"));
  if (!entries.length) return <span className="text-muted">—</span>;
  // plain values (and empty lists) as label / value rows; nested parts below them, full width, indented
  const flat = entries.filter(([, x]) => scalar(x) || (Array.isArray(x) && !x.length));
  const nested = entries.filter(([, x]) => !(scalar(x) || (Array.isArray(x) && !x.length)));
  return (
    <div className="space-y-2">
      {flat.length > 0 && (
        <dl className="grid grid-cols-[minmax(90px,40%)_1fr] gap-x-3 gap-y-1">
          {flat.map(([k, x]) => (
            <div key={k} className="contents">
              <dt className="text-muted">{label(k)}</dt>
              <dd className="min-w-0 text-ink"><Node v={x} linkOk={linkOk} depth={depth + 1} /></dd>
            </div>
          ))}
        </dl>
      )}
      {nested.map(([k, x]) => (
        <div key={k}>
          <div className="text-[11px] font-semibold text-ink">{label(k)}</div>
          <div className="mt-1 border-l-2 border-slate-100 pl-3"><Node v={x} linkOk={linkOk} depth={depth + 1} /></div>
        </div>
      ))}
    </div>
  );
}

const leaves = (v: unknown): number => (scalar(v) ? 1 : Array.isArray(v) ? v.reduce((a: number, x) => a + leaves(x), 0) : v && typeof v === "object" ? Object.values(v).reduce((a: number, x) => a + leaves(x), 0) : 0);

/** Top-level objects become their own sections; plain values go in a first "Details" block. */
export function SurveyJson({ raw, linkOk }: { raw: unknown; linkOk: (u: string) => boolean }) {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : { value: raw };
  // { data: { … } } answers: show what is inside
  const body = Object.keys(o).length <= 3 && o.data && typeof o.data === "object" && !Array.isArray(o.data) ? (o.data as Record<string, unknown>) : o;
  const plain = Object.entries(body).filter(([, x]) => scalar(x));
  const groups = Object.entries(body).filter(([, x]) => !scalar(x));
  return (
    <div className="mt-3 grid gap-3 text-xs sm:grid-cols-2">
      {plain.length > 0 && (
        <div className="rounded-xl p-3 ring-1 ring-slate-200">
          <h3 className="mb-2 text-[11px] font-semibold text-muted uppercase">Details</h3>
          <Node v={Object.fromEntries(plain)} linkOk={linkOk} depth={0} />
        </div>
      )}
      {groups.map(([k, x]) => (
        <div key={k} className={`rounded-xl p-3 ring-1 ring-slate-200 ${leaves(x) > 12 ? "sm:col-span-2" : ""}`}>
          <h3 className="mb-2 text-[11px] font-semibold text-muted uppercase">{label(k)}</h3>
          <Node v={x} linkOk={linkOk} depth={0} />
        </div>
      ))}
    </div>
  );
}
