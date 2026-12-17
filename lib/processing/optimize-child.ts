// Runs the model compression (scripts/optimize-glb.mjs) in its own Node process. In the web process it froze every
// page and download for everyone — about 2 s for a 9 MB model, 20 s for 36 MB — and a model too big for memory
// stopped the whole server. Now only the separate process works hard (at low priority) and, if it runs out of
// memory, only it stops. Falls back to compressing here only when the script is missing (e.g. an old build).
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { optimizeGlb, type OptimizeResult } from "./optimize";

const SCRIPT = path.join(process.cwd(), "scripts", "optimize-glb.mjs");
const TIME_LIMIT_MS = 10 * 60_000;
/** Memory for the separate process: enough for big models, less than the host has. */
const MAX_MB = 1536;

/** One model at a time: two big ones at once could take the host's memory. */
let queue: Promise<unknown> = Promise.resolve();

export function optimizeGlbIsolated(input: Uint8Array): Promise<OptimizeResult> {
  const run = queue.then(() => runChild(input), () => runChild(input));
  queue = run.catch(() => {});
  return run;
}

async function runChild(input: Uint8Array): Promise<OptimizeResult> {
  if (!existsSync(SCRIPT)) return optimizeGlb(input);
  const dir = await mkdtemp(path.join(os.tmpdir(), "evg-opt-"));
  const inFile = path.join(dir, "in.glb");
  const outFile = path.join(dir, "out.glb");
  try {
    await writeFile(inFile, input);
    const res = await new Promise<{ ok: boolean; before?: number; after?: number; note?: string; error?: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [`--max-old-space-size=${MAX_MB}`, SCRIPT, inFile, outFile], {
        cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, NODE_OPTIONS: "" },
      });
      let out = "";
      let err = "";
      child.stdout.on("data", (d: Buffer) => { out += d.toString(); });
      child.stderr.on("data", (d: Buffer) => { if (err.length < 2000) err += d.toString(); });
      const timer = setTimeout(() => child.kill("SIGKILL"), TIME_LIMIT_MS);
      child.on("error", (e) => { clearTimeout(timer); reject(e); });
      child.on("close", (code, signal) => {
        clearTimeout(timer);
        const line = out.trim().split("\n").pop() ?? "";
        try {
          const j = JSON.parse(line);
          if (j.ok) return resolve(j);
          return reject(new Error(j.error ?? "compression failed"));
        } catch {
          // no answer: stopped (out of memory, time limit) — the original model is kept
          return reject(new Error(signal ? `compression stopped (${signal === "SIGKILL" ? "took too long or ran out of memory" : signal})` : `compression stopped (exit ${code}${/heap out of memory/i.test(err) ? ", out of memory" : ""})`));
        }
      });
    });
    const glb = new Uint8Array(await readFile(outFile));
    return { glb, before: res.before ?? input.byteLength, after: res.after ?? glb.byteLength, note: res.note ?? "model compressed" };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
