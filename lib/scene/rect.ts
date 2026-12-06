// Smallest-area rectangle around 2D points (rotating calipers over the convex hull).
// Used to read a panel's true length × width and its long-side direction from the model.

export interface Rect2 {
  /** Long and short side. */
  long: number; short: number;
  /** Unit vector of the long side. */
  ax: [number, number];
  /** Rectangle centre. */
  c: [number, number];
}

export function hull2(points: [number, number][]): [number, number][] {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const cr = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo: [number, number][] = [], up: [number, number][] = [];
  for (const q of pts) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 1e-12) lo.pop(); lo.push(q); }
  for (const q of [...pts].reverse()) { while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], q) <= 1e-12) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

export function minAreaRect(points: [number, number][]): Rect2 | null {
  const h = hull2(points);
  if (h.length < 3) return null;
  let best: (Rect2 & { area: number }) | null = null;
  for (let i = 0; i < h.length; i++) {
    const a = h[i], b = h[(i + 1) % h.length];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (L < 1e-6) continue;
    const c = (b[0] - a[0]) / L, s = (b[1] - a[1]) / L;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const q of h) { const x = q[0] * c + q[1] * s, y = -q[0] * s + q[1] * c; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    const area = (x1 - x0) * (y1 - y0);
    if (best && area >= best.area) continue;
    const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
    const centre: [number, number] = [mx * c - my * s, mx * s + my * c];
    best = x1 - x0 >= y1 - y0
      ? { long: x1 - x0, short: y1 - y0, ax: [c, s], c: centre, area }
      : { long: y1 - y0, short: x1 - x0, ax: [-s, c], c: centre, area };
  }
  if (!best) return null;
  const { area: _a, ...r } = best; void _a;
  return r;
}
