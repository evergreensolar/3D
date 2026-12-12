// Data handed from the server pages to the client configurator.
import type { Catalog, FinanceView, PriceResult, Selection, Text2 } from "../engine";
import type { Question, RecommendRule } from "../engine/recommend";

export interface ClientCatalog {
  catalog: Catalog;
  brands: { key: string; name: string; logoUrl: string | null; authorisedPartner: boolean }[];
  offering: Record<string, Text2>;
  questions: Question[];
  recommendRules: RecommendRule[];
  /** Only in the salesperson view. */
  coach: boolean;
  /** modelKey → GLB URL (first option of the slot that has one). */
  models: Record<string, string>;
  /** Voice guide changes by admins: own recordings (version tag per language) and caption text. */
  voice?: Record<string, VoiceOverride>;
}

export interface VoiceOverride { files?: { en?: string; bn?: string }; caption?: { en?: string; bn?: string } }

export interface QuoteInfo {
  id: string;
  code: string;
  status: string;
  customerName: string;
  validUntil: string | null;
  expired: boolean;
  locked: boolean;
  /** The customer sent it to sales; waiting for the salesperson's approval. */
  submitted?: boolean;
  language: "bn" | "en";
  versionNo: number;
}

export interface ServerPriced { result: PriceResult; finance: FinanceView; selection: Selection }

export interface ConfiguratorApi {
  /** Staff only: POST { send? } → { link, qr, whatsappUrl } — the customer's link (created if there is none). */
  share?: string;
  /** POST { selection, discount? } → ServerPriced (no save). */
  price: string;
  /** Customer page: POST { items: [{ s: selection, d: with the quote's discount }] } → { results } (what-if prices). */
  preview?: string;
  /** POST { selection, discount?, note? } → { versionNo, priced } */
  save: string;
  /** POST → { versionNo } */
  finalize: string;
  pdf: string;
}
