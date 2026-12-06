"use client";
// Named photo slots with a camera button each. Photos are shrunk to ~1600 px on the phone; failed uploads
// stay queued and are retried when the network comes back (while this page is open).
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Chip } from "@/components/ui/kit";
import type { SlotView } from "@/lib/erp/view";

type Q = { slot: string; file: Blob; name: string; state: "waiting" | "uploading" | "error"; pct: number; error?: string };

const HINT: Record<string, string> = {
  ROOF_CORNER_1: "Stand at a roof corner, show both edges", ROOF_CORNER_2: "Next corner, clockwise", ROOF_CORNER_3: "Next corner, clockwise", ROOF_CORNER_4: "Last corner",
  HORIZON_NORTH: "From the roof centre, facing north — show trees and buildings", HORIZON_EAST: "Facing east", HORIZON_SOUTH: "Facing south", HORIZON_WEST: "Facing west",
  COMPASS: "Phone compass on the roof edge, edge A in view", DB_METER: "Distribution board and meter, labels readable", ELECTRICITY_BILL: "Full first page, readable",
  SKETCH: "Hand sketch with every edge length", WALKAROUND: "Slow walk around the roof edge, 1–2 minutes",
};

async function shrink(file: File): Promise<Blob> {
  if (!file.type.startsWith("image/") || file.type === "image/gif") return file;
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" } as ImageBitmapOptions);
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
    const out = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.85));
    return out && out.size < file.size ? out : file;
  } catch {
    return file; // HEIC on some browsers: send as is
  }
}

function send(url: string, slot: string, blob: Blob, name: string, onPct: (p: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const fd = new FormData();
    fd.append("slot", slot);
    fd.append("file", blob, name);
    const x = new XMLHttpRequest();
    x.open("POST", url);
    x.upload.onprogress = (e) => e.lengthComputable && onPct(Math.round((e.loaded / e.total) * 100));
    x.onload = () => (x.status >= 200 && x.status < 300 ? resolve() : reject(new Error((() => { try { return JSON.parse(x.responseText).error; } catch { return `Upload failed (${x.status})`; } })())));
    x.onerror = () => reject(new Error("No network — will retry"));
    x.send(fd);
  });
}

export function SlotUploader({ surveyId, slots, open, obstacles }: { surveyId: string; slots: SlotView[]; open: boolean; obstacles: string[] }) {
  const router = useRouter();
  const [queue, setQ] = useState<Q[]>([]);
  const ref = useRef<Q[]>([]);
  // the queue lives in a ref (read by the upload loop) and in state (drawn on screen)
  const setQueue = useCallback((f: (q: Q[]) => Q[]) => { ref.current = f(ref.current); setQ(ref.current); }, []);
  const busy = useRef(false);
  const url = `/api/field/surveys/${surveyId}/files`;

  const pump = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      for (;;) {
        const next = ref.current.find((x) => x.state === "waiting");
        if (!next) break;
        setQueue((q) => q.map((x) => (x === next ? { ...x, state: "uploading", pct: 0, error: undefined } : x)));
        try {
          await send(url, next.slot, next.file, next.name, (pct) => setQueue((q) => q.map((x) => (x.slot === next.slot ? { ...x, pct } : x))));
          setQueue((q) => q.filter((x) => x.slot !== next.slot));
          router.refresh();
        } catch (e) {
          setQueue((q) => q.map((x) => (x.slot === next.slot ? { ...x, state: "error", error: e instanceof Error ? e.message : String(e) } : x)));
          break; // wait for the network / the retry timer
        }
      }
    } finally {
      busy.current = false;
    }
  }, [router, url, setQueue]);

  useEffect(() => {
    const retry = () => { setQueue((q) => q.map((x) => (x.state === "error" ? { ...x, state: "waiting" } : x))); void pump(); };
    window.addEventListener("online", retry);
    const t = setInterval(() => { if (navigator.onLine) retry(); }, 20_000);
    return () => { window.removeEventListener("online", retry); clearInterval(t); };
  }, [pump, setQueue]);

  useEffect(() => {
    if (!queue.length) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [queue.length]);

  async function pick(slot: string, f: File | undefined) {
    if (!f) return;
    const blob = await shrink(f);
    const name = blob === f ? f.name : f.name.replace(/\.\w+$/, "") + ".jpg";
    setQueue((q) => [...q.filter((x) => x.slot !== slot), { slot, file: blob, name, state: "waiting", pct: 0 }]);
    setTimeout(() => void pump(), 0);
  }

  const need = slots.filter((s) => s.required && s.state !== "stored" && s.state !== "downloading").length;
  return (
    <>
      <p className={`mt-3 rounded-xl p-3 text-sm font-semibold ${need ? "bg-alert-50 text-alert-600" : "bg-money-50 text-money-600"}`}>
        {need ? `${need} required photo${need === 1 ? "" : "s"} or file${need === 1 ? "" : "s"} still needed` : "All required photos and files are in. Thank you!"}
        {queue.length > 0 && <span className="block text-xs font-normal">{queue.length} upload{queue.length === 1 ? "" : "s"} in the queue — keep this page open.</span>}
      </p>
      <ul className="mt-3 grid gap-2 sm:grid-cols-2">
        {slots.map((s) => {
          const q = queue.find((x) => x.slot === s.slot);
          const o = s.slot.match(/^OBSTACLE_(\d+)/);
          const hint = o ? `${obstacles[Number(o[1]) - 1] ?? "Obstacle"} — with the 1 m marker beside it` : HINT[s.slot];
          const accept = s.type === "VIDEO" ? "video/*" : s.type === "DOCUMENT" ? "image/*,application/pdf" : "image/*";
          return (
            <li key={s.slot} className="card flex gap-3 p-3">
              <div className="grid h-20 w-20 shrink-0 place-items-center overflow-hidden rounded-xl bg-canvas text-[10px] text-muted">
                {s.url && s.mimeType?.startsWith("image/") ? <img src={s.url} alt={s.label} className="h-full w-full object-cover" /> : s.url ? (s.type === "VIDEO" ? "Video ✓" : "File ✓") : "No file"}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1">
                  <span className="text-sm font-semibold text-ink">{s.label}</span>
                  {!s.required && <span className="text-[10px] text-muted">optional</span>}
                </div>
                {hint && <div className="text-[11px] leading-snug text-muted">{hint}</div>}
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  {q ? <Chip tone={q.state === "error" ? "alert" : "energy"}>{q.state === "uploading" ? `Sending ${q.pct}%` : q.state === "error" ? "Waiting for network" : "Queued"}</Chip>
                    : s.state === "stored" ? <Chip tone="money">Received</Chip>
                    : s.state === "downloading" ? <Chip tone="energy">Coming from ERP</Chip>
                    : s.state === "failed" ? <Chip tone="alert">Could not be read — retake</Chip>
                    : s.required ? <Chip tone="alert">Needed</Chip> : <Chip>Not sent</Chip>}
                  {open && (
                    <label className="btn-secondary cursor-pointer px-2.5 py-1 text-xs">
                      {s.state === "stored" ? "Replace" : s.type === "VIDEO" ? "Record" : s.type === "PHOTO" ? "Take photo" : "Add"}
                      <input type="file" className="hidden" accept={accept} {...(s.type === "PHOTO" || s.type === "VIDEO" ? { capture: "environment" as const } : {})} onChange={(e) => { pick(s.slot, e.target.files?.[0]); e.target.value = ""; }} />
                    </label>
                  )}
                </div>
                {q?.error && <div className="mt-0.5 text-[11px] text-alert-600">{q.error}</div>}
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}
