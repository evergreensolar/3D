"use client";
import { browserLabel } from "@/lib/scene/gpu";
// Robust upload of a model file through /api/team/uploads: gzipped in the browser first where possible (a SketchUp GLB
// or DAE shrinks many times; the server unpacks it), sent in parts with byte progress, and a part that makes no
// progress for 45 s is sent again (5 tries). A slow office line used to sit on "Uploading 0%" with no end.

export interface UploadProgress {
  /** Bytes sent of the (possibly gzipped) file. */
  sent: number;
  total: number;
  /** Size of the file as chosen, and whether it is sent gzipped. */
  original: number;
  gzipped: boolean;
  phase: "compressing" | "sending";
  retry?: { attempt: number; of: number; reason: string };
}

export interface UploadedFile { uploadId: string; chunks: number; gzipped: boolean }

const STALL_MS = 45_000;
const REPLY_MS = 5 * 60_000;
const TRIES = 5;

/** GLB / DAE: gzip in the browser (ZIP files are compressed already). */
async function maybeGzip(file: Blob, name: string): Promise<{ blob: Blob; gzipped: boolean }> {
  if (!/\.(glb|dae)$/i.test(name) || typeof CompressionStream === "undefined" || file.size < 64 * 1024) return { blob: file, gzipped: false };
  try {
    const gz = await new Response(file.stream().pipeThrough(new CompressionStream("gzip"))).blob();
    return gz.size < file.size * 0.9 ? { blob: gz, gzipped: true } : { blob: file, gzipped: false };
  } catch {
    return { blob: file, gzipped: false };
  }
}

function putPart(url: string, body: Blob, onBytes: (n: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let last = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = (ms = STALL_MS, why = `no progress for ${STALL_MS / 1000} s`) => {
      clearTimeout(timer);
      timer = setTimeout(() => { xhr.abort(); reject(new Error(why)); }, ms);
    };
    xhr.upload.onprogress = (e) => { onBytes(e.loaded - last); last = e.loaded; arm(); };
    // the whole part has left this computer: a proxy or a slow line may still be passing it on, so wait longer for
    // the server's answer instead of sending it again
    xhr.upload.onload = () => arm(REPLY_MS, `no answer from the server for ${REPLY_MS / 60_000} min`);
    xhr.onload = () => {
      clearTimeout(timer);
      if (xhr.status >= 200 && xhr.status < 300) { onBytes(body.size - last); resolve(); }
      else {
        let msg = `server answered ${xhr.status}`;
        try { msg = (JSON.parse(xhr.responseText) as { error?: string }).error ?? msg; } catch { /* keep */ }
        reject(Object.assign(new Error(msg), { fatal: xhr.status === 401 || xhr.status === 403 }));
      }
    };
    xhr.onerror = () => { clearTimeout(timer); reject(new Error("connection dropped")); };
    xhr.open("PUT", url);
    arm();
    xhr.send(body);
  });
}

const sz = (b: number) => (b < 1048576 ? `${b ? Math.max(1, Math.round(b / 1024)) : 0} KB` : `${(b / 1048576).toFixed(1)} MB`);

/** A model upload that gave up: one line on admin Logs → 3D loading, so a failing office PC shows up with its cause. */
function reportFailure(summary: string) {
  void fetch("/api/team/speedtest", {
    method: "POST", headers: { "content-type": "application/json" }, keepalive: true,
    body: JSON.stringify({
      kind: "upload", ok: false, summary: summary.slice(0, 500), totalMs: 0,
      browser: browserLabel(), cores: navigator.hardwareConcurrency || null,
      memoryGb: (navigator as { deviceMemory?: number }).deviceMemory ?? null,
    }),
  }).catch(() => {});
}

export async function uploadFile(file: Blob, onProgress: (p: UploadProgress) => void, name = (file as File).name ?? ""): Promise<UploadedFile> {
  onProgress({ sent: 0, total: file.size, original: file.size, gzipped: false, phase: "compressing" });
  const { blob, gzipped } = await maybeGzip(file, name);
  const start = await fetch("/api/team/uploads", { method: "POST" });
  const sj = (await start.json().catch(() => ({}))) as { id?: string; chunkBytes?: number; error?: string };
  if (!start.ok || !sj.id || !sj.chunkBytes) throw new Error(sj.error ?? `Could not start the upload (${start.status})`);
  const n = Math.ceil(blob.size / sj.chunkBytes);
  let sent = 0;
  const report = (extra: Partial<UploadProgress> = {}) => onProgress({ sent, total: blob.size, original: file.size, gzipped, phase: "sending", ...extra });
  report();
  for (let i = 0; i < n; i++) {
    const part = blob.slice(i * sj.chunkBytes, Math.min(blob.size, (i + 1) * sj.chunkBytes));
    const before = sent;
    for (let attempt = 1; ; attempt++) {
      try {
        await putPart(`/api/team/uploads/${sj.id}?index=${i}`, part, (d) => { sent += d; report(); });
        break;
      } catch (e) {
        sent = before;
        if ((e as { fatal?: boolean }).fatal || attempt >= TRIES) {
          const msg = (e as Error).message;
          if (!(e as { fatal?: boolean }).fatal) reportFailure(`${name || "model"}: part ${i + 1} of ${n} (${sz(part.size)}${gzipped ? `, packed from ${sz(file.size)}` : ""}) — ${msg} after ${TRIES} tries; ${sz(before)} of ${sz(blob.size)} sent`);
          throw new Error(`Upload stopped at ${Math.round((before / blob.size) * 100)}% (${msg}) — check the connection and try again.`);
        }
        report({ retry: { attempt: attempt + 1, of: TRIES, reason: (e as Error).message } });
        await new Promise((r) => setTimeout(r, 1500 * attempt));
      }
    }
  }
  return { uploadId: sj.id, chunks: n, gzipped };
}

/** "Uploading 12.3 of 40.0 MB (gzipped from 120 MB)" */
export function uploadText(p: UploadProgress) {
  const mb = (b: number) => (b / 1048576).toFixed(1);
  if (p.phase === "compressing") return `Packing ${mb(p.original)} MB…`;
  const pct = p.total ? Math.floor((p.sent / p.total) * 100) : 0;
  const retry = p.retry ? ` · ${p.retry.reason}, trying again (${p.retry.attempt}/${p.retry.of})` : "";
  return `Uploading ${pct}% · ${mb(p.sent)} of ${mb(p.total)} MB${p.gzipped ? ` (packed from ${mb(p.original)})` : ""}${retry}`;
}
