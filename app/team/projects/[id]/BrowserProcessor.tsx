"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { ProcessingInput, ProcessingOutput } from "@/lib/processing/types";
import type { WorkerMsg } from "@/lib/processing/browser.worker";
import { startProcessingWorker } from "@/lib/processing/start-worker";

/** No word from the background thread for this long (it reports download progress and every step): it is stuck or crashed. */
const WORKER_SILENT_MS = 3 * 60_000;
/** The same on the page itself: give up with a clear message instead of spinning for ever. */
const PAGE_SILENT_MS = 5 * 60_000;

/** Runs the processor in a background thread; null = not possible here, "stalled" = it stopped answering (use the page instead). */
function inWorker(input: ProcessingInput, onStep: (m: string) => void): Promise<ProcessingOutput | null | "stalled"> {
  const w = startProcessingWorker();
  if (!w) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    let last = Date.now();
    // a thread that ran out of memory or hung on a file sends nothing more (and often no error either)
    const dog = setInterval(() => { if (Date.now() - last > WORKER_SILENT_MS) { clearInterval(dog); w.terminate(); resolve("stalled"); } }, 5000);
    w.onmessage = (e: MessageEvent<WorkerMsg>) => {
      last = Date.now();
      const m = e.data;
      if (m.type === "step") onStep(m.text);
      else { clearInterval(dog); w.terminate(); if (m.type === "done") resolve(m.out); else if (m.type === "unsupported") resolve(null); else reject(new Error(m.error)); }
    };
    w.onerror = (e) => { clearInterval(dog); w.terminate(); e.preventDefault(); resolve(null); };
    w.postMessage({ input });
  });
}

/**
 * Processes a queued version right here in the designer's browser (no server-side Chromium needed).
 * If a server worker or another open tab already took it, this just waits for the result.
 */
export function BrowserProcessor({ versionId }: { versionId: string }) {
  const router = useRouter();
  const [step, setStep] = useState("Starting…");
  const [mine, setMine] = useState(false);
  const [t0] = useState(() => Date.now());
  const [now, setNow] = useState(t0);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    let cancelled = false;
    const log: string[] = [];

    async function go() {
      const c = await fetch(`/api/team/versions/${versionId}/process`, { method: "POST" }).then((r) => r.json()).catch(() => null);
      if (!c?.claimed) {
        // Someone else is processing it — poll until it finishes (and retry the claim if they vanish).
        setStep("Being processed elsewhere…");
        let ticks = 0;
        const t = setInterval(async () => {
          const r = await fetch(`/api/team/versions/${versionId}`).then((x) => x.json()).catch(() => null);
          if (r && (r.status === "READY" || r.status === "FAILED")) { clearInterval(t); router.refresh(); }
          else if (r?.status === "QUEUED") { clearInterval(t); started.current = false; go(); }
          // the tab that took it may have been closed or got stuck (no sign of life for 4 minutes): take it over
          else if (++ticks % 15 === 0) {
            const again = await fetch(`/api/team/versions/${versionId}/process`, { method: "POST" }).then((x) => x.json()).catch(() => null);
            if (again?.claimed) { clearInterval(t); run(again); }
          }
        }, 4000);
        return;
      }
      run(c);
    }

    async function run(c: { input: unknown }) {
      setMine(true);
      // sign of life every minute, so another open tab does not take the job over while this one works
      const beat = setInterval(() => { fetch(`/api/team/versions/${versionId}/process`, { method: "PATCH" }).catch(() => {}); }, 60_000);
      try {
        let lastAt = Date.now(), lastText = "Starting";
        const onStep = (m: string) => { lastAt = Date.now(); lastText = m; if (!/ MB$/.test(m)) log.push(m); if (!cancelled) setStep(m); };
        // background thread first, so the page stays responsive; the page itself only on old browsers or when the thread got stuck
        const w = await inWorker(c.input as ProcessingInput, onStep);
        let out: ProcessingOutput;
        if (w && w !== "stalled") out = w;
        else {
          const why = w === "stalled" ? `the background thread stopped answering at “${lastText}” — trying again on this page` : "background thread not available — processing on the page";
          log.push(why); setStep(w === "stalled" ? "The background thread got stuck — trying again on this page…" : "Processing on this page…");
          lastAt = Date.now();
          const { runProcessing } = await import("@/lib/processing/run");
          let dog: ReturnType<typeof setInterval> | undefined;
          const stuck = new Promise<never>((_, reject) => {
            dog = setInterval(() => {
              if (Date.now() - lastAt > PAGE_SILENT_MS) reject(new Error(`Stopped at “${lastText}”: nothing happened for 5 minutes. The model may be too big or damaged for this computer — try again, or export a lighter GLB (fewer details / textures) from SketchUp.`));
            }, 5000);
          });
          try { out = await Promise.race([runProcessing(c.input as ProcessingInput, onStep), stuck]); }
          finally { clearInterval(dog); }
        }
        setStep("Building the PDF report…");
        const fd = new FormData();
        fd.append("meta", JSON.stringify({
          snapshots: out.snapshots.map(({ dataUrl: _d, ...m }) => m), summary: out.summary, energy: out.energy, layout: out.layout, totalWp: out.totalWp,
          panelCount: out.panelCount, bbox: out.bbox, log: out.log,
        }));
        for (const s of out.snapshots) fd.append(`snap:${s.name}`, await (await fetch(s.dataUrl)).blob(), `${s.name}.jpg`);
        fd.append("panels", new Blob([JSON.stringify(out.panelsFile)], { type: "application/json" }), "panels.json");
        if (out.glb) fd.append("glb", new Blob([out.glb], { type: "model/gltf-binary" }), "model.glb");
        const r = await fetch(`/api/team/versions/${versionId}/process/complete`, { method: "POST", body: fd });
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? `Upload failed (${r.status})`);
        router.refresh();
        clearInterval(beat);
      } catch (e) {
        clearInterval(beat);
        const error = e instanceof Error ? e.message : String(e);
        await fetch(`/api/team/versions/${versionId}/process/fail`, {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ error, log }),
        }).catch(() => {});
        router.refresh();
      }
    }
    go();
    return () => { cancelled = true; };
  }, [versionId, router]);

  return (
    <div className="mt-4 flex items-center gap-3 rounded-xl bg-blue-50 p-4 text-sm text-blue-800">
      <span className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-blue-300 border-t-blue-700" />
      <div>
        <b>Processing the design{mine ? " in this browser" : ""}</b> — {step} <span className="tabular-nums text-blue-600/80">({Math.floor((now - t0) / 60000)}:{String(Math.floor(((now - t0) / 1000) % 60)).padStart(2, "0")})</span>
        {mine && <div className="text-xs text-blue-700">Runs in the background — you can keep working on this page, just don&apos;t close it (usually under a minute).</div>}
      </div>
    </div>
  );
}
