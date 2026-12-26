// Types shared by the pricing engine, the server and the configurator UI.
// Everything here is plain data (JSON-serialisable) so the same catalogue snapshot can be
// sent to the browser for instant (optimistic) pricing and used on the server as the authority.

/** Text in both customer languages. Bengali is the default customer language. */
export interface Text2 { en: string; bn: string }

/**
 * How one pricing term of an option turns into rupees. Every term is an *absolute* cost for the
 * quantity it measures; the engine prices a slot as cost(selected option, actual quantities)
 * − cost(the package's baseline option, the package's included quantities). So:
 *  - FIXED                 rate                     (flat ₹; the baseline usually has 0 → a flat ± amount)
 *  - PER_PANEL             rate × panel count
 *  - PER_KW                rate × DC kWp
 *  - PER_FLOOR             rate × floors above the package's included floors
 *  - PER_METRE             rate × cable metres        (same option → rate × metres above the included metres)
 *  - DELTA_VS_BASELINE_SKU unit price × slot quantity (panels for the panel slot, 1 otherwise)
 *                          → (selected unit × count) − (baseline unit × baseline count)
 */
export type AdjustmentType = "FIXED" | "PER_PANEL" | "PER_KW" | "PER_FLOOR" | "PER_METRE" | "DELTA_VS_BASELINE_SKU";
export const ADJUSTMENT_TYPES: AdjustmentType[] = ["FIXED", "PER_PANEL", "PER_KW", "PER_FLOOR", "PER_METRE", "DELTA_VS_BASELINE_SKU"];

export interface PriceTerm {
  type: AdjustmentType;
  /** ₹ — a flat amount, a rate per unit, or the SKU unit price. Whole rupees recommended. */
  rate: number;
  /** Optional label for the "How is this price calculated?" expander, e.g. "GI steel + legs". */
  label?: Text2;
}

export type RoofType = "RCC" | "TIN_SHED" | "ASBESTOS" | "OTHER";
export const ROOF_TYPES: RoofType[] = ["RCC", "TIN_SHED", "ASBESTOS", "OTHER"];

/** A condition on the quote context. Fields: roofType, floors, dcKwp, panelCount, phase, kwTier,
 * packageType, choice.<slotKey>, answers.<key>. A condition on an unknown (unset) field passes. */
export interface Condition {
  field: string;
  op: "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "in" | "nin";
  value: string | number | boolean | (string | number)[];
}
/** All conditions must hold. An `{ any: [...] }` entry holds when one of its conditions holds. */
export type ConditionList = (Condition | { any: Condition[] })[];

export interface OptionRules {
  /** Hidden unless all hold. */
  showIf?: ConditionList;
  /** Shown greyed out and not selectable when all hold. */
  incompatibleIf?: ConditionList;
  /** Marked "Recommended" when all hold. */
  recommendIf?: ConditionList;
  /** Marked "Not needed" when all hold (salesperson sees "Do not oversell"). */
  notNeededIf?: ConditionList;
  incompatibleReason?: Text2;
}

/** ERP material produced by choosing an option (for "Convert to project / order"). */
export interface BomMaterial {
  code: string;
  name: string;
  qty: number;
  per: "UNIT" | "PANEL" | "KW" | "METRE" | "FLOOR";
  uom?: string;
}

export interface CoachText {
  points?: Text2[];
  objections?: { q: Text2; a: Text2 }[];
}

export type SlotKind = "PANEL" | "INVERTER" | "CHOICE" | "INFO";

export interface CatalogSlot {
  key: string;
  kind: SlotKind;
  name: Text2;
  desc?: Text2;
  /** Which placeholder model / hotspot in the 3D scene ("panels", "inverter", "structure", …). */
  modelKey: string;
  sort: number;
  /** Badges keys from the Standard Offering (e.g. "warranty25", "service72h"). */
  badges?: string[];
  coach?: CoachText;
}

export interface CatalogOption {
  key: string;
  slotKey: string;
  name: Text2;
  desc?: Text2;
  /** One line: why choose this ("+12% more power per panel"). */
  benefit?: Text2;
  brandKey?: string | null;
  /** panel: { wp, areaM2, dcr } · inverter: { acKw, phase, family, hybrid, batBus, batChems, topology } ·
   * structure: { kgPerPanel, legsPerPanel, heightFrontM, heightRearM } ·
   * battery: { kwh, usableKwh, chem, bus, nomV, cycles, warrantyYears, needsHybrid, backupHrsAt1kW, pcuOk, replaceYear } ·
   * any option: awaitingPrice (no admin price yet: never offered, see engine/battery.ts) · anything else free-form. */
  spec: Record<string, unknown>;
  terms: PriceTerm[];
  warranty?: Text2;
  imageUrl?: string | null;
  modelUrl?: string | null;
  rules?: OptionRules;
  /** "Why we recommend this" line shown when the option is recommended. */
  why?: Text2;
  erpMaterials?: BomMaterial[];
  coach?: CoachText;
  sort: number;
}

export type PackageType = "CONFIGURABLE" | "FIXED_KIT";

export interface CatalogPackage {
  key: string;
  type: PackageType;
  name: Text2;
  /** Nominal size of this tier, kW. Configurable tiers are picked by DC kWp (largest tier ≤ kWp). */
  kwTier: number;
  /** ₹ for the baseline configuration below. */
  basePrice: number;
  /** slotKey → optionKey included in the base price (the baseline of each slot). */
  defaults: Record<string, string>;
  /** Panels included in the base price. */
  baselinePanelCount: number;
  /** Floors above ground included (1 = G+1). */
  includedFloors: number;
  /** Cable run (roof → inverter → meter) included, metres. */
  includedCableM: number;
  /** ₹ per panel above (or below) the baseline count for installation and balance of system
   * not covered by a slot (labour, connectors, hardware). The "per-panel marginal price". */
  extraPanelRate: number;
  /** Slots the customer cannot change (fixed kits). */
  lockedSlots?: string[];
  erpMaterials?: BomMaterial[];
}

export interface Preset {
  key: string;
  name: Text2;
  desc?: Text2;
  choices: Record<string, string>;
  sort: number;
}

export interface SubsidySlab { fromKw: number; toKw: number; perKw: number }

export interface EngineSettings {
  /**
   * How the size of the system is priced. "WP" (default): by its total watt-peak — the package prices are points on
   * one price line, so the same panels always cost the same, whichever size the customer started from.
   * "PANEL": the older way (package of the size + a fixed amount per panel more or less).
   */
  sizePricing?: "WP" | "PANEL" | "PACKAGE";
  /**
   * "PACKAGE" pricing: the customer's size picks one package and stays in it. How many panels (of the package's
   * own panel) fewer or more than the package the customer may take — package key → { less, more }. Default 1 / 1.
   * A different panel is allowed for the same watt-peak range.
   */
  panelLimits?: Record<string, { less: number; more: number }>;
  /**
   * What a building of a given height adds, typed in directly: package key → floors above ground ("2" = G+2) → ₹.
   * When set for the quote's package and floors it replaces every per-floor rate, and the longer cable for the
   * extra floors is not charged separately (the amount covers lifting, labour and all accessories).
   */
  floorExtra?: Record<string, Record<string, number>>;
  /**
   * Key of the one standard kit every other size is worked out from (watt-peak pricing only). When set, a panel
   * more or less than the kit costs the kit panel's own price + the kit's extraPanelRate (cable and installation).
   * Not set: the price runs on the line through all the package prices.
   */
  sizeAnchor?: string;
  minKw: number;
  maxKw: number;
  minPanels: number;
  maxPanels: number;
  /** DC/AC ratio band the inverter suggestion keeps to. */
  dcAcMin: number;
  dcAcMax: number;
  /** Automatic inverter: "NEAREST" (default) = AC rating closest to the DC kWp; "SMALLEST" = the smallest one allowed. */
  inverterRule?: "NEAREST" | "SMALLEST";
  /**
   * Package pricing: whether a cheaper or smaller panel, or fewer panels, may take money off the package price.
   * Default (unset/false): never — the package price is the least the package costs; a dearer panel or more panels add.
   */
  panelCredit?: boolean;
  /** Above this DC kWp a three-phase inverter is required. */
  threePhaseAboveKw: number;
  /** A customer on three-phase supply gets a three-phase inverter even below the threshold. */
  matchSupplyPhase: boolean;
  /** Extra cable run per floor above the included floors, metres. */
  cableMetresPerFloor: number;
  /** Panel footprint incl. spacing as a multiple of the panel area (for the roof-area warning). */
  roofAreaFactor: number;
  /** Default panel area when an option has no areaM2, m². */
  defaultPanelAreaM2: number;
  gstPct: number;
  /** Prices in the catalogue already include GST. */
  pricesIncludeGst: boolean;
  /** Show prices "inclusive" or "exclusive" of GST. */
  taxDisplay: "INCLUSIVE" | "EXCLUSIVE";
  subsidy: { enabled: boolean; slabs: SubsidySlab[]; maxAmount: number; requiresDcr: boolean; note: Text2 };
  /**
   * Generation and savings. unitsPerKwpPerDay is the expected (P50, average-year) generation shown and used for savings;
   * sizingUnitsPerKwpPerDay (optional, default 3.8) sizes the system from the bill, kept apart so a change in the
   * generation figure does not change recommended sizes and prices. years / degradationPct / tariffRisePct /
   * co2KgPerUnit are optional (SAVINGS_DEFAULTS).
   */
  savings: { enabled: boolean; unitsPerKwpPerDay: number; sizingUnitsPerKwpPerDay?: number; tariff: number; years?: number; degradationPct?: number; tariffRisePct?: number; co2KgPerUnit?: number;
    /** Battery quotes: power-cut hours a day the backup figure assumes (default 1.5). */
    outageHoursPerDay?: number;
    /** Battery quotes: ₹ a unit of backup is worth (e.g. what a diesel generator costs). Unset or 0 = not shown. */
    backupValuePerKwh?: number };
  emi: { enabled: boolean; ratePct: number; months: number; downPaymentPct: number };
  /** Sizing from the bill: kW = monthly units ÷ (savings.sizingUnitsPerKwpPerDay × 30), rounded up to this step. */
  sizingStepKw: number;
  /** Free gifts unlocked by the quote value (and, optionally, by chosen options). Default: DEFAULT_OFFERS. */
  offers?: OfferRule[];
  /** LA extender: one piece adds this many metres to the lightning-arrester mast. Default 3. */
  laExtenderLengthM?: number;
  /** ₹ per LA extender piece. Default 2500. Raised (high-rise) structures must have one. */
  laExtenderPrice?: number;
  /** What the base price includes (up to G+1): material and make, shown to the customer instead of per-metre rates. */
  includedMaterials?: IncludedMaterial[];
}

export interface IncludedMaterial { name: Text2; detail: Text2 }

/** A file attached to a structure design (the .BEN analysis file, a drawing PDF/DWG, a photo…). */
export interface DesignFile { name: string; key: string; size: number; uploadedAt: string }

/**
 * One engineered structure for a range of panel counts. The whole structure has one price: a 7-panel
 * system on low-rise is built (and priced) with the low-rise design for up to 10 panels.
 */
export interface StructureDesign {
  key: string;
  /** The structure option this design belongs to (e.g. "lowrise", "highrise"). */
  optionKey: string;
  minPanels: number;
  maxPanels: number;
  /** Rows of panels front to back: 1 = single tier (all panels side by side east–west). */
  tiers: number;
  /** Price of the complete structure for this design (GI steel, legs, fixing, fabrication). */
  cost: number;
  name: Text2;
  /** e.g. "1 row × 6, east–west". */
  layout?: Text2;
  /** Steel weight of the whole structure (for the facts line), optional. */
  steelKg?: number;
  files?: DesignFile[];
  /** The Library structure (Design Studio → Library → Structures) this design shows and takes its panel count from. */
  libraryId?: string;
  /** Set when the linked Library structure was hidden or deleted: the design cannot be used. */
  unavailable?: boolean;
  /** 3D model of this design (set for the browser when a .glb file is attached). */
  modelUrl?: string;
  sort?: number;
  /** Lightning-arrester extension this design needs, metres (overrides the option's spec.laExtensionM). */
  laExtensionM?: number;
  /** Set for a design that belongs to one fixed kit only (e.g. a Reliance kit's own structure and 3D model).
   *  Kit designs are used for that kit and never for configurable packages. */
  kitKey?: string;
  /** Measured from the design's 3D model (or typed in): roof space the structure takes, metres. */
  footprintWM?: number;
  footprintDM?: number;
  /** Height above the roof at the low (front) edge of the panels and at the high (rear) edge, metres. */
  heightFrontM?: number;
  heightRearM?: number;
}

export interface Catalog {
  settings: EngineSettings;
  packages: CatalogPackage[];
  slots: CatalogSlot[];
  options: CatalogOption[];
  presets: Preset[];
  /** Panel-count bands per structure option. Options without designs keep their per-panel terms. */
  structureDesigns?: StructureDesign[];
}

/** What the browser is allowed to send. Never a price. */
export interface Selection {
  /** kW the customer typed. */
  requestedKw: number;
  /** Explicit panel count; null/undefined = derived from requestedKw and the panel's Wp. */
  panelCount?: number | null;
  /** Floors above ground (0 = ground floor only, 1 = G+1, …). Default: the package's included floors. */
  floors?: number | null;
  /** Extra cable metres on top of what the floors imply (inverter far from the roof). */
  extraCableM?: number | null;
  roofType?: RoofType | null;
  /** Customer's supply phase. */
  phase?: 1 | 3 | null;
  /** Usable roof area, m² (optional, for the warning). */
  roofAreaM2?: number | null;
  /** slotKey → optionKey. Missing slots use the package default. */
  choices: Record<string, string>;
  /** AUTO: the engine picks the inverter. MANUAL: keep choices.inverter. */
  inverterMode?: "AUTO" | "MANUAL";
  /** Force a package (fixed kits). Configurable packages are chosen automatically. */
  packageKey?: string | null;
  /** Preferred number of panel rows for the structure (1 = single tier). Used when two designs cover the count. */
  structureTiers?: number | null;
  /** Questionnaire answers (used by Recommended / Not needed marks). */
  answers?: Record<string, string | number | boolean | null>;
  /** Staff only: lightning-arrester mast extension, metres. null = what the structure needs. */
  laExtensionM?: number | null;
  /** Staff only: note on the LA extension (site detail, where the mast goes). */
  laNote?: string | null;
  /** PM Surya Ghar (subsidy) or not, chosen when the quote is made. Unset = the scheme when subsidy is on. */
  subsidyScheme?: "PM_SURYA_GHAR" | "NONE" | null;
}

export type OptionStatus = "AVAILABLE" | "RECOMMENDED" | "NOT_NEEDED" | "INCOMPATIBLE" | "HIDDEN";

export interface CalcPart {
  side: "selected" | "included";
  type: AdjustmentType;
  qty: number;
  unit: "panel" | "kW" | "floor" | "m" | "unit";
  rate: number;
  amount: number;
  label?: Text2;
  /** The typed-in amount for the building's height (settings.floorExtra): counts as the floors' price. */
  floor?: true;
}

export interface PriceLine {
  slotKey: string;
  optionKey: string;
  baselineOptionKey: string | null;
  /** ₹ difference against the base package (negative = saving). Rounded to whole rupees. */
  amount: number;
  parts: CalcPart[];
  /** Extra facts for the explainer, e.g. { steelKg: 42 }. */
  facts?: Record<string, number>;
  locked: boolean;
}

export interface Warning {
  /** e.g. OPTION_RESET, INVERTER_PHASE … · battery: NO_HYBRID_INVERTER (no inverter can charge the chosen battery, so
   *  the battery went back to "none") · BATTERY_NEEDS_HYBRID (the inverter was moved to a hybrid one for the battery). */
  code: string;
  slotKey?: string;
  /** Values for the message template in the i18n files. */
  vars?: Record<string, string | number>;
  severity: "info" | "warn" | "error";
}

export interface InverterPick {
  optionKey: string;
  acKw: number;
  phase: 1 | 3;
  ratio: number;
  auto: boolean;
  requiredPhase: 1 | 3;
  minAcKw: number;
}

export interface PriceResult {
  packageKey: string;
  packageType: PackageType;
  kwTier: number;
  requestedKw: number;
  panelOptionKey: string;
  panelWp: number;
  panelCount: number;
  panelCountAuto: boolean;
  /** "PACKAGE" pricing: the panel counts this package allows with the chosen panel. */
  panelRange?: { min: number; max: number; nextKw?: number; prevKw?: number };
  /** The fewest panels (of the chosen panel) the company builds: the size of its smallest package. */
  panelFloor?: number;
  dcKwp: number;
  floors: number;
  extraFloors: number;
  cableM: number;
  roofType: RoofType | null;
  /** slotKey → resolved optionKey (after rules, auto-inverter and kit locks). */
  choices: Record<string, string>;
  inverter: InverterPick | null;
  basePrice: number;
  lines: PriceLine[];
  /** Installation / balance of system for panels above or below the baseline count. */
  extraPanels: { count: number; rate: number; amount: number };
  discount: { amount: number; reason: string } | null;
  /** base + lines + extraPanels − discount, as stored in the catalogue (incl. GST when pricesIncludeGst). */
  total: number;
  tax: { gstPct: number; inclusive: number; exclusive: number; gst: number; display: "INCLUSIVE" | "EXCLUSIVE" };
  optionStatus: Record<string, Record<string, OptionStatus>>;
  warnings: Warning[];
  /** The structure design used (null when the chosen structure is priced per panel). */
  structure: StructurePick | null;
  /** Lightning-arrester extension: what the structure needs, what is priced (staff may override) and its cost. */
  la: LaExtension;
  /** Free gifts: which are unlocked, and how far the quote is from the others (for upselling). */
  offers: OfferStatus[];
  /** The battery chosen (absent when there is none, so on-grid results are unchanged). */
  battery?: BatteryPick;
  /** true when the result can be finalized (no "error" warnings). */
  valid: boolean;
}

/** A free gift the customer gets once the quote total reaches minTotal and every required option is chosen. */
export interface OfferRule {
  key: string;
  /** The gift, e.g. "Free panel cleaning brush". */
  gift: Text2;
  /** Short reason line, e.g. "On systems of ₹1,90,000 or more". */
  note?: Text2;
  /** Quote total (after discount, as priced) at or above which the gift is unlocked. */
  minTotal: number;
  /** Options that must also be chosen (all of them). */
  requires?: { slotKey: string; optionKey: string }[];
  /** ERP material/service code added to the BOM at zero price when unlocked. */
  erpCode?: string;
  emoji?: string;
  /** Picture of the gift (a transparent PNG under /cq-gifts/), shown turning in 3D in place of the emoji. */
  image?: string;
}

export interface OfferStatus {
  key: string;
  gift: Text2;
  note: Text2 | null;
  emoji: string;
  /** Picture of the gift, when there is one (the cleaning brush has one by default). */
  image: string | null;
  minTotal: number;
  unlocked: boolean;
  /** ₹ still needed to reach minTotal (0 when reached). */
  shortBy: number;
  /** Required options not chosen yet. */
  missing: { slotKey: string; optionKey: string }[];
  erpCode: string | null;
}

export interface LaExtension {
  /** Metres the chosen structure needs (0 for low structures). */
  neededM: number;
  /** Metres of mast extension fitted: pieces × length of one extender. */
  metres: number;
  /** Extender pieces fitted (staff entry rounded up to whole pieces, never below what the structure needs). */
  units: number;
  /** Length of one extender, m. */
  unitM: number;
  /** ₹ per extender piece. */
  rate: number;
  /** true when the structure makes the extender compulsory. */
  mandatory: boolean;
  /** ₹ above what the base package includes (part of the "la" line). */
  amount: number;
  /** true when staff entered the metres. */
  override: boolean;
  note: string | null;
}

/** The chosen battery bank, for the finance view, the PDF and the 3D scene. */
export interface BatteryPick {
  optionKey: string;
  /** Nominal and usable energy, kWh. */
  kwh: number;
  usableKwh: number;
  /** "LFP" | "LEAD_ACID_TUBULAR" | "LEAD_ACID_VRLA". */
  chem: string;
  /** Hours of backup at a steady 1 kW. */
  backupHrsAt1kW: number;
  warrantyYears?: number;
  /** Year a replacement is due (10 LFP, 5 lead-acid unless the option says). */
  replaceYear: number;
  /** ₹ the battery adds to the price (its price line, as the catalogue stores prices). */
  amount: number;
}

export interface StructurePick {
  designKey: string;
  optionKey: string;
  minPanels: number;
  maxPanels: number;
  tiers: number;
  cost: number;
  /** The design's capacity is larger than the panel count (e.g. 7 panels on the 10-panel design). */
  spare: number;
  /** Panel count at which the next (bigger) design starts, if any. */
  nextBandFrom: number | null;
  /** Other designs of the same structure that also fit this panel count (e.g. single vs double tier). */
  alternatives: { designKey: string; tiers: number; maxPanels: number; cost: number }[];
}
