"use client";
import { useState } from "react";
import { browserLabel } from "@/lib/scene/gpu";

type Row = { name: string; state: "waiting" | "running" | "ok" | "failed"; text?: string };
const KB = 1024, MB = 1024 * 1024;
// small sizes first: when they pass and big ones stall, the line drops full-size packets (an MTU "black hole")
const DOWN = [16 * KB, 256 * KB, 2 * MB, 8 * MB];
const UP = [1 * KB, 16 * KB, 512 * KB, 2 * MB];
const LIMIT_MS = 40_000;

const mbit = (bytes: number, ms: number) => (bytes * 8) / 1e6 / (ms / 1000);
const size = (b: number) => (b >= MB ? `${b / MB} MB` : `${b / KB} KB`);

class Stalled extends Error { constructor(msg: string, public bytes: number) { super(msg); } }

/** Downloads, giving up only when nothing arrives for 40 s (a slow but working line still finishes). */
async function timed(url: string) {
  const ac = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => { clearTimeout(timer); timer = setTimeout(() => ac.abort(), LIMIT_MS); };
  const t0 = performance.now();
  let bytes = 0;
  try {
    arm();
    const r = await fetch(url, { cache: "no-store", signal: ac.signal });
    if (!r.ok) throw new Error(`server answered ${r.status}`);
    const reader = r.body!.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      arm();
    }
    return { ms: performance.now() - t0, bytes };
  } catch (e) {
    throw ac.signal.aborted ? new Stalled(`nothing for ${LIMIT_MS / 1000} s`, bytes) : e;
  } finally {
    clearTimeout(timer);
  }
}

/** Uploads with progress; gives up only when nothing moves for 40 s (or no answer for 2 min once all is sent). */
function sendUp(body: Blob) {
  return new Promise<{ ms: number }>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const t0 = performance.now();
    let sent = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = (ms = LIMIT_MS) => { clearTimeout(timer); timer = setTimeout(() => { xhr.abort(); reject(new Stalled(`nothing for ${ms / 1000} s`, sent)); }, ms); };
    xhr.upload.onprogress = (e) => { sent = e.loaded; arm(); };
    xhr.upload.onload = () => arm(120_000);
    xhr.onload = () => { clearTimeout(timer); xhr.status < 300 ? resolve({ ms: performance.now() - t0 }) : reject(new Error(`server answered ${xhr.status}`)); };
    xhr.onerror = () => { clearTimeout(timer); reject(new Error("connection dropped")); };
    xhr.open("PUT", "/api/team/speedtest");
    xhr.setRequestHeader("content-type", "application/octet-stream");
    arm();
    xhr.send(body);
  });
}

const why = (e: unknown) => e instanceof Stalled && e.bytes > 0 ? `stopped after ${(e.bytes / MB).toFixed(1)} MB — ${e.message}` : (e as Error).message;

/** Measures this computer's line to the portal server: answer time, download and upload speed. */
export function NetworkTest() {
  const [rows, setRows] = useState<Row[]>([]);
  const [verdict, setVerdict] = useState<{ ok: boolean; text: string; mtu?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [route, setRoute] = useState<string | null>(null);

  async function run() {
    setBusy(true); setVerdict(null);
    const list: Row[] = [
      { name: "Answer time (6 tries)", state: "waiting" },
      ...DOWN.map((b) => ({ name: `Download ${size(b)}`, state: "waiting" as const })),
      ...UP.map((b) => ({ name: `Upload ${size(b)}`, state: "waiting" as const })),
    ];
    const set = (i: number, r: Partial<Row>) => { list[i] = { ...list[i], ...r }; setRows([...list]); };
    setRows([...list]);
    const t0 = performance.now();
    const parts: string[] = [];
    // how this computer reaches the server: IPv4 / IPv6, and the browser's connection type (HTTP/3 runs over UDP)
    const info = await fetch(`/api/team/speedtest?info=1&n=${Date.now()}`, { cache: "no-store" }).then((r) => r.json()).catch(() => null) as { ip?: string; v6?: boolean } | null;
    let via = info?.ip ? `${info.v6 ? "IPv6" : "IPv4"} ${info.ip}` : "address unknown";
    setRoute(via);
    let failed = 0, downBest = 0, upBest = 0;
    let smallOk = 0, bigFailed = false; // small = up to 16 KB

    set(0, { state: "running" });
    try {
      const times: number[] = [];
      for (let i = 0; i < 6; i++) times.push((await timed(`/api/team/speedtest?bytes=0&n=${Date.now()}`)).ms);
      times.sort((a, b) => a - b);
      const ping = times[3];
      set(0, { state: "ok", text: `${Math.round(ping)} ms usual · ${Math.round(times[5])} ms slowest` });
      parts.push(`answer ${Math.round(ping)} ms`);
    } catch (e) { failed++; set(0, { state: "failed", text: why(e) }); parts.push(`answer failed (${why(e)})`); }

    for (let k = 0; k < DOWN.length; k++) {
      const i = 1 + k;
      set(i, { state: "running" });
      try {
        const r = await timed(`/api/team/speedtest?bytes=${DOWN[k]}&n=${Date.now()}`);
        const s = mbit(r.bytes, r.ms); if (DOWN[k] >= 256 * KB) downBest = Math.max(downBest, s);
        if (DOWN[k] <= 16 * KB) smallOk++;
        set(i, { state: "ok", text: DOWN[k] <= 16 * KB ? `${Math.round(r.ms)} ms` : `${(r.ms / 1000).toFixed(1)} s · ${s.toFixed(1)} Mbit/s` });
      } catch (e) { failed++; if (DOWN[k] > 16 * KB) bigFailed = true; set(i, { state: "failed", text: why(e) }); parts.push(`download ${size(DOWN[k])} failed (${why(e)})`); break; }
    }
    for (let k = 0; k < UP.length; k++) {
      const i = 1 + DOWN.length + k;
      set(i, { state: "running" });
      try {
        const body = new Uint8Array(UP[k]);
        crypto.getRandomValues(body.subarray(0, 65536)); // random start, so nothing on the way can shrink it much
        for (let o = 65536; o < body.length; o += 65536) body.set(body.subarray(0, Math.min(65536, body.length - o)), o);
        const { ms } = await sendUp(new Blob([body]));
        const s = mbit(UP[k], ms); if (UP[k] >= 512 * KB) upBest = Math.max(upBest, s);
        if (UP[k] <= 16 * KB) smallOk++;
        set(i, { state: "ok", text: UP[k] <= 16 * KB ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s · ${s.toFixed(1)} Mbit/s` });
      } catch (e) { failed++; if (UP[k] > 16 * KB) bigFailed = true; set(i, { state: "failed", text: why(e) }); parts.push(`upload ${size(UP[k])} failed (${why(e)})`); break; }
    }
    const proto = performance.getEntriesByType("resource").map((e) => e as PerformanceResourceTiming)
      .filter((e) => e.name.includes("/api/team/speedtest?bytes=") && e.nextHopProtocol).pop()?.nextHopProtocol;
    const protoText = proto === "h3" ? "HTTP/3 (QUIC, UDP)" : proto === "h2" ? "HTTP/2 (TCP)" : proto ? proto : "";
    if (protoText) { via += ` · ${protoText}`; setRoute(via); }
    parts.unshift(via);
    if (downBest) parts.push(`download ${downBest.toFixed(1)} Mbit/s`);
    if (upBest) parts.push(`upload ${upBest.toFixed(1)} Mbit/s`);

    const mtu = failed > 0 && bigFailed && smallOk >= 2;
    if (mtu) parts.push("small transfers pass, big ones stall: full-size packets are dropped (MTU)");
    const v = mtu
      ? { ok: false, mtu: true, text: "Small transfers pass but big ones stall. The network on the way drops full-size packets (an MTU \"black hole\", usually the office router or line). A Mac finds a way round this by itself; Windows does not. Fix it once on the router (MTU / MSS clamping), or on this PC — see the steps below." }
      : failed
      ? { ok: false, text: "Some transfers stopped with no data. On this computer or this network something holds them up: an antivirus that scans web pages, a firewall, or the office line. Try the same test on this computer through a phone hotspot: if it passes there, the office network is the cause; if it fails there too, it is this computer." }
      : downBest < 2 || upBest < 1
        ? { ok: false, text: "The line to the server is slow from here. A large 3D design will take a long time. Compare with another computer or a phone hotspot to see whether it is this computer or the office line." }
        : { ok: true, text: "The line to the server is fine from this computer. If the 3D is still slow here, it is the computer itself (graphics) — the 3D page says so when that is the case." };
    setVerdict(v);
    setBusy(false);
    void fetch("/api/team/speedtest", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ok: v.ok, summary: parts.join(", ").slice(0, 500), totalMs: Math.round(performance.now() - t0), browser: browserLabel(),
        cores: navigator.hardwareConcurrency || null, memoryGb: (navigator as { deviceMemory?: number }).deviceMemory ?? null,
      }),
    }).catch(() => {});
  }

  return (
    <div className="card max-w-2xl p-4 sm:p-6">
      <p className="text-sm text-slate-600">Checks this computer&apos;s connection to the portal: how fast the server answers and how fast files go down and up. Takes under a minute; the result is kept in admin Logs → 3D loading.</p>
      <button className="btn-primary mt-4" onClick={run} disabled={busy} data-network-run>{busy ? "Testing…" : rows.length ? "Test again" : "Test this connection"}</button>
      {route && <p className="mt-3 text-xs text-slate-600 num" data-network-route>Connected by: {route}</p>}
      {rows.length > 0 && (
        <table className="mt-4 w-full text-sm">
          <tbody>
            {rows.map((r) => (
              <tr key={r.name} className="border-t border-slate-100" data-network-row={r.state}>
                <td className="py-2 pr-3">{r.name}</td>
                <td className={`py-2 num ${r.state === "failed" ? "text-red-600" : r.state === "ok" ? "text-slate-800" : "text-slate-400"}`}>
                  {r.state === "running" ? "testing…" : r.state === "waiting" ? "—" : r.text}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {verdict && <p className={`mt-4 rounded-lg p-3 text-sm ${verdict.ok ? "bg-green-50 text-green-800" : "bg-amber-50 text-amber-900"}`} data-network-verdict>{verdict.text}</p>}
      {verdict?.mtu && <MtuSteps />}
    </div>
  );
}

/** What to do on a Windows PC when full-size packets are dropped. */
function MtuSteps() {
  return (
    <div className="mt-3 space-y-2 rounded-lg bg-slate-50 p-3 text-xs text-slate-700" data-network-mtu>
      <p className="font-semibold">Check (Windows): open Command Prompt and run</p>
      <pre className="overflow-x-auto rounded bg-white p-2">ping -f -l 1472 design.evergreensolar.co.in</pre>
      <p>&ldquo;Packet needs to be fragmented&rdquo; or no reply means the line is smaller than normal. Lower the number (1464, 1452, 1440 …) until replies come; add 28 to that number: that is the line&apos;s MTU.</p>
      <p className="font-semibold">Fix on this PC (Command Prompt &rarr; Run as administrator):</p>
      <pre className="overflow-x-auto rounded bg-white p-2">netsh interface ipv4 show subinterfaces{"\n"}netsh interface ipv4 set subinterface &quot;Ethernet&quot; mtu=1452 store=persistent</pre>
      <p>Use the adapter name from the first line (e.g. &ldquo;Wi-Fi&rdquo;) and the MTU found above. Better, once for every PC: on the office router set the WAN MTU / &ldquo;MSS clamping&rdquo; (the internet provider can do it).</p>
    </div>
  );
}
