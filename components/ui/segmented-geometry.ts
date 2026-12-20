// Pure helpers for the segmented switch (components/ui/Segmented.tsx): where the sliding "thumb" goes, and which
// option the arrow keys move to. No DOM here, so tests/micro-segmented.test.ts can check them in node.

/** A rectangle: left/top/width/height in CSS pixels (a DOMRect fits). */
export type Box = { left: number; top: number; width: number; height: number };

/**
 * Where the thumb sits inside the track, for the active option.
 * track/item: their rectangles on screen (getBoundingClientRect), so the answer is exact to the sub-pixel.
 * borderLeft/borderTop: the track's border widths (clientLeft/clientTop): an absolutely placed thumb starts inside
 *   the border, at the padding edge.
 * scrollLeft/scrollTop: how far the track is scrolled (a strip that scrolls sideways keeps the thumb on its option).
 * scale: on-screen size / layout size of the track (an ancestor zoom or scale-in animation); 1 when not scaled.
 * Returns null when there is nothing to point at: no item, or the item is not shown (zero size, display: none).
 */
export function thumbBox(o: {
  track: Box; item: Box | null | undefined;
  borderLeft?: number; borderTop?: number; scrollLeft?: number; scrollTop?: number; scale?: number;
}): Box | null {
  const { track, item } = o;
  if (!item || !(item.width > 0) || !(item.height > 0)) return null;
  const s = o.scale && Number.isFinite(o.scale) && o.scale > 0 ? o.scale : 1;
  const r = (n: number) => Math.round(n * 100) / 100;
  return {
    left: r((item.left - track.left) / s - (o.borderLeft ?? 0) + (o.scrollLeft ?? 0)),
    top: r((item.top - track.top) / s - (o.borderTop ?? 0) + (o.scrollTop ?? 0)),
    width: r(item.width / s),
    height: r(item.height / s),
  };
}

/** True when two thumb positions are the same to within a quarter pixel (no need to touch the DOM). */
export function sameBox(a: Box | null, b: Box | null): boolean {
  if (!a || !b) return a === b;
  const near = (x: number, y: number) => Math.abs(x - y) < 0.25;
  return near(a.left, b.left) && near(a.top, b.top) && near(a.width, b.width) && near(a.height, b.height);
}

/**
 * Keyboard: the option the key moves to, skipping disabled ones and wrapping round at the ends.
 * ArrowRight/ArrowDown → next, ArrowLeft/ArrowUp → previous, Home → first, End → last.
 * from: the index of the focused option (-1 when none). Returns null for other keys or when no option can be picked.
 */
export function nextSegment(from: number, key: string, disabled: readonly boolean[]): number | null {
  const n = disabled.length;
  if (!n || disabled.every(Boolean)) return null;
  const firstFrom = (start: number, step: 1 | -1) => {
    for (let k = 0, i = start; k < n; k++, i = (i + step + n) % n) if (!disabled[i]) return i;
    return null;
  };
  switch (key) {
    case "ArrowRight": case "ArrowDown": return firstFrom(from < 0 ? 0 : (from + 1) % n, 1);
    case "ArrowLeft": case "ArrowUp": return firstFrom(from < 0 ? n - 1 : (from - 1 + n) % n, -1);
    case "Home": return firstFrom(0, 1);
    case "End": return firstFrom(n - 1, -1);
    default: return null;
  }
}

/** The option that takes Tab focus (roving tabindex): the active one, else the first that can be picked. */
export function tabStop(active: number, disabled: readonly boolean[]): number {
  if (active >= 0 && active < disabled.length && !disabled[active]) return active;
  const i = disabled.findIndex((d) => !d);
  return i;
}
