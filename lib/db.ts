import { PrismaClient } from "@prisma/client";
import { applyConfig } from "@/lib/config";

// Created lazily: the database URL may only become known after the first-run setup.
const g = globalThis as unknown as { prisma?: PrismaClient; prismaUrl?: string };

/**
 * A pool big enough for several people at once. Prisma's default is 2 × CPUs + 1, which on a small host is 3 —
 * a page runs several queries side by side, so with a few users every query waits its turn. Kept modest so the
 * host's per-user MySQL connection limit is never reached. A limit already in the URL is kept.
 */
export function withPool(url: string) {
  if (!/^mysql:/i.test(url) || /[?&]connection_limit=/.test(url)) return url;
  return `${url}${url.includes("?") ? "&" : "?"}connection_limit=${Number(process.env.DB_POOL ?? 10) || 10}&pool_timeout=20`;
}

export function getDb(): PrismaClient {
  if (!process.env.DATABASE_URL) applyConfig();
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("Database is not configured yet — open /setup");
  if (!g.prisma || g.prismaUrl !== url) {
    void g.prisma?.$disconnect();
    g.prisma = new PrismaClient({ datasourceUrl: withPool(url) });
    g.prismaUrl = url;
  }
  return g.prisma;
}

export const db: PrismaClient = new Proxy({} as PrismaClient, {
  get(_t, prop) {
    const client = getDb();
    const v = Reflect.get(client, prop, client);
    return typeof v === "function" ? v.bind(client) : v;
  },
});
