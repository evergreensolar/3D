import path from "node:path";
import type { StorageProvider } from "./types";
import { applyConfig, dataDir } from "@/lib/config";
import { ManagedStorage } from "./managed";
import { S3Storage } from "./s3";
import { env } from "@/lib/env";

let instance: StorageProvider | null = null;
let disk: ManagedStorage | null = null;

export function storage(): StorageProvider {
  if (instance) return instance;
  applyConfig();
  const driver = process.env.STORAGE_DRIVER || "local";
  if (driver === "s3") {
    if (!process.env.S3_BUCKET) throw new Error("S3_BUCKET is required when STORAGE_DRIVER=s3");
    instance = new S3Storage(process.env.S3_BUCKET);
  } else if (driver === "local") {
    instance = diskStorage();
  } else {
    throw new Error(`Unknown STORAGE_DRIVER "${driver}"`);
  }
  return instance;
}

/** The server's disk with, once connected, Cloudflare R2 behind it (its own instance per bundle; the state is shared). */
export function diskStorage() {
  applyConfig();
  return (disk ??= new ManagedStorage(path.resolve(process.env.STORAGE_LOCAL_DIR || path.join(dataDir(), "storage"))));
}
export const keys = {
  original: (projectId: string, v: number, ext: string) => `projects/${projectId}/v${v}/original.${ext}`,
  model: (projectId: string, v: number) => `projects/${projectId}/v${v}/model.glb`,
  snapshot: (projectId: string, v: number, name: string) => `projects/${projectId}/v${v}/snapshots/${name}.jpg`,
  report: (projectId: string, v: number) => `projects/${projectId}/v${v}/report.pdf`,
  panels: (projectId: string, v: number) => `projects/${projectId}/v${v}/panels.json`,
};

export type { StorageProvider } from "./types";

/** Turn a storage URL into an absolute one (local driver URLs are relative). */
export function absoluteUrl(u: string) {
  return u.startsWith("/") ? env.appUrl + u : u;
}
