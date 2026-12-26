// Feet-and-inches ⇄ metres for site-survey style input. Designs are stored in metres.
export const M_PER_FT = 0.3048;

/** Units a designer types and reads lengths in (stored values are always metres). */
export type Units = "ft" | "m" | "mm";
export const UNIT_NAMES: Record<Units, string> = { ft: "Feet & inches", m: "Metres", mm: "Millimetres" };

/** 12.345 m → `40′ 6½″` (ft), `12.35 m` or `12345 mm`. */
export function fmtLen(m: number, units: Units) {
  if (units === "m") return `${m.toFixed(2)} m`;
  if (units === "mm") return `${Math.round(m * 1000)} mm`;
  const totalIn = Math.round((m / M_PER_FT) * 12 * 2) / 2; // nearest ½ inch
  let ft = Math.floor(totalIn / 12);
  let inch = totalIn - ft * 12;
  if (inch >= 12) { ft += 1; inch -= 12; }
  const half = inch % 1 ? "½" : "";
  return `${ft}′ ${Math.floor(inch)}${half}″`;
}

/** An area: ft² in a design drawn in feet, else m². */
export const fmtArea = (m2: number, units: Units, digits = 1) => (units === "ft" ? `${Math.round(m2 * 10.7639)} ft²` : `${m2.toFixed(digits)} m²`);

export const ftIn = (m: number) => {
  const totalIn = Math.round((m / M_PER_FT) * 12 * 2) / 2;
  return { ft: Math.floor(totalIn / 12), inch: totalIn - Math.floor(totalIn / 12) * 12 };
};

export const fromFtIn = (ft: number, inch: number) => (ft + inch / 12) * M_PER_FT;

/**
 * Accepts "40' 6\"", "40 6", "40.5ft", "12.3m", "5500mm", "55cm", "6in", or a bare number in the design's units.
 * A unit typed with the number always wins, like SketchUp's measurements box.
 */
export function parseLen(text: string, units: Units): number | null {
  // "8′ 2½″", as fmtLen writes it
  const s = text.trim().toLowerCase().replace(",", ".").replace(/(\d*)\s*½/, (_, n: string) => `${n || 0}.5`);
  if (!s) return null;
  const mm = s.match(/^(-?\d+(?:\.\d+)?)\s*mm$/);
  if (mm) return parseFloat(mm[1]) / 1000;
  const cm = s.match(/^(-?\d+(?:\.\d+)?)\s*cm$/);
  if (cm) return parseFloat(cm[1]) / 100;
  const m = s.match(/^(-?\d+(?:\.\d+)?)\s*m$/);
  if (m) return parseFloat(m[1]);
  const inch = s.match(/^(\d+(?:\.\d+)?)\s*(?:"|″|in|inch|inches)$/);
  if (inch) return (parseFloat(inch[1]) / 12) * M_PER_FT;
  if (units === "mm" && /^\d+(?:\.\d+)?$/.test(s)) return parseFloat(s) / 1000;
  const fi = s.match(/^(\d+(?:\.\d+)?)\s*(?:'|′|ft|feet)?\s*(?:(\d+(?:\.\d+)?)\s*(?:"|″|in|inch|inches)?)?$/);
  if (!fi) return null;
  const a = parseFloat(fi[1]);
  const b = fi[2] ? parseFloat(fi[2]) : 0;
  const explicitFt = /(?:'|′|ft|feet)/.test(s);
  return units !== "ft" && !fi[2] && !explicitFt ? a : fromFtIn(a, b);
}

const POINTS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const NAMES: Record<string, string> = { N: "North", NE: "North-east", E: "East", SE: "South-east", S: "South", SW: "South-west", W: "West", NW: "North-west" };
export const bearingName = (deg: number) => POINTS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
export const bearingLong = (deg: number) => NAMES[bearingName(deg)];
