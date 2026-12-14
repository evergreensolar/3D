// Portfolio photos (rule type PORTFOLIO, key = photo id): pictures of finished installations that go into the
// quotation PDF ("Our work"). Price editors upload them; the files stay in the portal's storage, never in the repo.
import "server-only";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { storage } from "@/lib/storage";

export interface PortfolioData { file: string; type: "image/jpeg" | "image/png"; at: string; caption?: { en?: string; bn?: string }; place?: string; kw?: number | null }
export interface PortfolioPhoto extends PortfolioData { id: string; sort: number; active: boolean }

export const PORTFOLIO_MAX_BYTES = 4 * 1024 * 1024;
export const PORTFOLIO_MAX_PHOTOS = 24;
/** How many go into one PDF. */
export const PORTFOLIO_IN_PDF = 6;

/** JPEG or PNG from the first bytes (what pdfkit can draw); anything else is refused. */
export function imageType(b: Buffer): { type: "image/jpeg" | "image/png"; ext: "jpg" | "png" } | null {
  if (b.length > 8 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { type: "image/jpeg", ext: "jpg" };
  if (b.length > 8 && b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a) return { type: "image/png", ext: "png" };
  return null;
}

export async function listPortfolio(onlyActive = false): Promise<PortfolioPhoto[]> {
  const rows = await db.configuratorRule.findMany({ where: { type: "PORTFOLIO", ...(onlyActive ? { active: true } : {}) }, orderBy: [{ sort: "asc" }, { createdAt: "asc" }] });
  return rows.map((r) => ({ ...(r.data as unknown as PortfolioData), id: r.key, sort: r.sort, active: r.active }));
}

export async function savePortfolio(id: string, data: PortfolioData, extra?: { sort?: number; active?: boolean }) {
  const d = data as unknown as Prisma.InputJsonValue;
  await db.configuratorRule.upsert({
    where: { type_key: { type: "PORTFOLIO", key: id } },
    create: { type: "PORTFOLIO", key: id, data: d, sort: extra?.sort ?? 0, active: extra?.active ?? true },
    update: { data: d, ...(extra?.sort !== undefined ? { sort: extra.sort } : {}), ...(extra?.active !== undefined ? { active: extra.active } : {}) },
  });
}

/** The photos for a PDF, with their bytes (a missing file is skipped, never an error). */
export async function portfolioForPdf(): Promise<{ img: Buffer; caption?: { en?: string; bn?: string }; place?: string; kw?: number | null }[]> {
  const out = [];
  for (const p of (await listPortfolio(true)).slice(0, PORTFOLIO_IN_PDF)) {
    try {
      const img = await storage().get(p.file);
      if (imageType(img)) out.push({ img, caption: p.caption, place: p.place, kw: p.kw });
    } catch { /* file gone: leave it out */ }
  }
  return out;
}
