import type { Project, DesignVersion } from "@prisma/client";
import { addressCustomer } from "@/lib/notify/address";
import { formatIST } from "@/lib/time";
import { compassPoint } from "@/lib/scene/sun";
import type { Layout } from "@/lib/scene/layout";
import { panelDirections } from "@/lib/engineering/mounting";
import type { EngineeringDesign } from "@/lib/engineering/types";
import { savedDesignOf, stringsNote, systemSize } from "@/lib/engineering/size";

export const kwLabel = (p: Pick<Project, "systemSizeKw">) => (p.systemSizeKw ? `${p.systemSizeKw} kW` : "Size pending");

type SizedVersion = { engineering: unknown; detectedPanelCount: number | null; lockedAt?: Date | string | null };

/**
 * "6 × 615 Wp · WAAREE WS-615". With version `v`'s saved electrical design (not approved before sizes followed it):
 * the design's module and the model's panels, the same as the system size (lib/engineering/size.ts).
 */
export function panelLabel(p: Pick<Project, "panelCount" | "panelWattage" | "panelMake" | "panelModel">, v?: SizedVersion | null) {
  const s = v ? systemSize({ systemSizeKw: null, panelCount: p.panelCount }, v) : null;
  const d = s?.source === "design" ? savedDesignOf(v!.engineering) : null;
  const make = d ? [d.module.make, d.module.model].filter(Boolean).join(" ") : [p.panelMake, p.panelModel].filter(Boolean).join(" ");
  const wp = d ? d.module.wp : p.panelWattage;
  const rating = wp ? `${wp} Wp` : "";
  const n = d ? s!.panels : p.panelCount;
  const count = n ? `${n} × ` : "";
  return `${count}${rating}${make ? ` · ${make}` : ""}` || "—";
}

/** "3.69 kWp", with "· 6 of 7 panels in strings · 3.69 kWp" when the strings do not hold every panel. */
export function sizeText(p: Pick<Project, "systemSizeKw" | "panelCount">, v?: SizedVersion | null, empty = "Calculated after processing") {
  const s = systemSize(p, v);
  if (!s.kwp) return empty;
  const note = stringsNote(s);
  return `${s.kwp} kWp${note ? ` (${note})` : ""}`;
}

const facing = (x: { tiltDeg: number; azimuthDeg: number }) => `${x.tiltDeg}° facing ${compassPoint(x.azimuthDeg)} (${x.azimuthDeg}°)`;

/** "10° facing E (101°): 120 panels · 10° facing W (281°): 60 panels"; one direction: "15° facing S (180°)". */
export function directionText(l: Pick<Layout, "tiltDeg" | "azimuthDeg" | "directions">): string {
  const all = l.directions ?? [];
  if (all.length < 2) return facing(l);
  const n = (x: number) => `${x} panel${x === 1 ? "" : "s"}`, shown = all.slice(0, 4), rest = all.slice(4).reduce((s, x) => s + x.panels, 0);
  return [...shown.map((x) => `${facing(x)}: ${n(x.panels)}`), ...(rest ? [`${n(rest)} facing other ways`] : [])].join(" · ");
}

/** A version's layout, with the panels' directions from its saved design when it was processed before they were kept; an approved one stays as approved. */
export function versionLayout(p: Pick<Project, "northOffsetDeg">, v: Pick<DesignVersion, "layout" | "engineering" | "lockedAt">): Layout | null {
  const l = v.layout as Layout | null, groups = (v.engineering as unknown as EngineeringDesign | null)?.groups;
  if (!l || l.directions || v.lockedAt || !groups?.length || groups.reduce((s, g) => s + g.count, 0) !== l.panelCount) return l;
  return { ...l, directions: panelDirections(groups.flatMap((g) => Array<[number, number, number]>(g.count).fill(g.normal)), p.northOffsetDeg) };
}

export function layoutLines(l: Layout | null | undefined) {
  if (!l || !l.panelCount) return [];
  return [
    { label: "Panel tilt & direction", value: directionText(l) },
    ...structureLines(l),
  ];
}

const m2 = (x: number) => `${x.toFixed(2)} m`;
const withRange = (x: number, r?: [number, number] | null) => (r ? `${m2(x)} (${r[0].toFixed(2)}–${r[1].toFixed(2)})` : m2(x));

/** Structure lines: a raised structure shows its front and back heights; flush / tin shed needs none. */
export function structureLines(l: Layout) {
  if (l.mount === "structure" && l.frontClearM != null && l.backClearM != null) {
    const same = Math.abs(l.backClearM - l.frontClearM) < 0.05;
    return [
      { label: "Structure", value: l.structureType },
      ...(same ? [{ label: "Height above roof", value: withRange(l.frontClearM, l.frontRangeM) }] : [
        { label: "Front height (lower edge)", value: withRange(l.frontClearM, l.frontRangeM) },
        { label: "Back height (upper edge)", value: withRange(l.backClearM, l.backRangeM) },
      ]),
    ];
  }
  if (l.mount === "flush") return [{ label: "Structure", value: l.structureType }];
  return [{ label: "Structure", value: l.structureHeightM !== null ? `${l.structureType}, ≈${l.structureHeightM} m clear height` : l.structureType }];
}

export function projectDetails(p: Project, v?: DesignVersion | null) {
  return [
    { label: "Customer", value: addressCustomer(p) },
    { label: "Address", value: p.address },
    { label: "System size", value: sizeText(p, v) },
    { label: "Panels", value: panelLabel(p, v) },
    ...layoutLines(v ? versionLayout(p, v) : null),
    ...((v?.engineering as { inverter?: { make: string; model: string; acKw: number; mpptCount: number }; inverterCount?: number } | null)?.inverter
      ? (() => { const e = v!.engineering as unknown as { inverter: { make: string; model: string; acKw: number; mpptCount: number }; inverterCount: number }; return [{ label: "Inverter", value: `${e.inverterCount > 1 ? `${e.inverterCount} × ` : ""}${e.inverter.make} ${e.inverter.model} · ${e.inverter.acKw} kW · ${e.inverter.mpptCount === 1 ? "single MPPT" : `${e.inverter.mpptCount} MPPT`}` }]; })()
      : ((v?.designJson as { inverter?: { name?: string; kw?: number } | null } | null)?.inverter?.kw)
      ? [{ label: "Inverter", value: `${(v!.designJson as { inverter: { name?: string; kw: number } }).inverter.name || "Inverter"} · ${(v!.designJson as { inverter: { kw: number } }).inverter.kw} kW` }]
      : []),
    ...(v ? [{ label: "Design version", value: `Version ${v.number}${v.processedAt ? ` · ${formatIST(v.processedAt, { dateStyle: "medium" })}` : ""}` }] : []),
  ];
}
