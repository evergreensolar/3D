// How the server is doing, for /api/health: how long it has been up (a crash loop shows as a few minutes again and
// again) and the longest pause of the event loop lately (one slow task freezes every page and download for everyone).
import { monitorEventLoopDelay } from "node:perf_hooks";

type IntervalHistogram = ReturnType<typeof monitorEventLoopDelay>;

const g = globalThis as unknown as { __evgHealth?: { started: number; h: IntervalHistogram; prevMax: number; since: number } };

export function startHealth() {
  if (g.__evgHealth) return;
  const h = monitorEventLoopDelay({ resolution: 20 });
  h.enable();
  g.__evgHealth = { started: Date.now(), h, prevMax: 0, since: Date.now() };
}

export function health() {
  startHealth();
  const s = g.__evgHealth!;
  // keep about 10 minutes of history: the last window's worst pause is kept when a new window starts
  if (Date.now() - s.since > 5 * 60_000) { s.prevMax = s.h.max; s.h.reset(); s.since = Date.now(); }
  const longestPauseMs = Math.round(Math.max(s.prevMax, s.h.max) / 1e6);
  return {
    ok: true,
    upMinutes: Math.floor((Date.now() - s.started) / 60_000),
    longestPauseMs,
    memoryMb: Math.round(process.memoryUsage().rss / 1048576),
  };
}
