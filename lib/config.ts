// Runtime configuration written by the first-run setup page (/setup).
// Stored OUTSIDE the app folder (default ~/.evergreen-portal/config.json) so it survives redeploys.
// Values are copied into process.env at startup, so the rest of the code reads process.env as usual.
// Real environment variables always win over the file.
import { mkdirSync, readFileSync, writeFileSync, existsSync, accessSync, constants } from "node:fs";
import os from "node:os";
import path from "node:path";

export interface RuntimeConfig {
  DATABASE_URL: string;
  APP_URL: string;
  SESSION_SECRET: string;
  [key: string]: string;
}

function writable(dir: string) {
  try {
    mkdirSync(dir, { recursive: true });
    accessSync(dir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

let cachedDir: string | null = null;
/** Persistent data folder for config and (local) uploads. */
export function dataDir(): string {
  if (cachedDir) return cachedDir;
  const candidates = [process.env.EVG_DATA_DIR, path.join(os.homedir(), ".evergreen-portal"), path.join(process.cwd(), ".data")].filter(Boolean) as string[];
  cachedDir = candidates.find(writable) ?? candidates[candidates.length - 1];
  return cachedDir;
}

export const configFile = () => path.join(dataDir(), "config.json");

// Read from disk at most every few seconds: this runs on every request and every database call, and a
// synchronous file read each time holds up every other user's request.
let cfgCache: { at: number; v: Partial<RuntimeConfig> } | null = null;
const CFG_TTL_MS = 10_000;

export function readConfig(): Partial<RuntimeConfig> {
  if (cfgCache && Date.now() - cfgCache.at < CFG_TTL_MS) return cfgCache.v;
  let v: Partial<RuntimeConfig> = {};
  try {
    v = existsSync(configFile()) ? JSON.parse(readFileSync(configFile(), "utf8")) : {};
  } catch {
    v = {};
  }
  cfgCache = { at: Date.now(), v };
  return v;
}

/**
 * Saves settings to the file and puts them into process.env at once. Only the keys given here are forced over what
 * process.env holds now; every other saved key keeps the usual rule (a value set on the host wins).
 */
export function saveConfig(cfg: Partial<RuntimeConfig>) {
  const merged = { ...readConfig(), ...cfg };
  writeFileSync(configFile(), JSON.stringify(merged, null, 2), { mode: 0o600 });
  cfgCache = null; // the new settings take effect at once
  applyConfig(true, Object.keys(cfg));
}

// Which process.env keys came from the config file (so the rest were set on the host). Kept on globalThis: the
// server bundles each hold their own copy of this module, but share one process.env.
const g = globalThis as unknown as { __evgFromFile?: Set<string> };
const fromFile = () => (g.__evgFromFile ??= new Set());

/** The value of a variable set on the host itself (not copied from the config file), or null. */
export function hostEnvValue(name: string): string | null {
  const v = process.env[name];
  return v && !fromFile().has(name) ? v : null;
}

/** Copies config values into process.env (env vars set by the host take priority unless `force`, for `only` keys when given). */
export function applyConfig(force = false, only?: string[]) {
  const cfg = readConfig();
  for (const [k, v] of Object.entries(cfg)) {
    if (typeof v !== "string") continue;
    const forced = force && (!only || only.includes(k));
    if (forced || !process.env[k]) { process.env[k] = v; fromFile().add(k); }
  }
  if (!process.env.STORAGE_LOCAL_DIR) process.env.STORAGE_LOCAL_DIR = path.join(dataDir(), "storage");
}

/**
 * For another process (the worker): takes these keys from the file again, so a switch saved by the web server reaches
 * it without a restart. A value set on the host is left alone.
 */
export function reloadFromFile(keys: string[]) {
  cfgCache = null;
  const cfg = readConfig();
  for (const k of keys) {
    const v = cfg[k];
    if (typeof v === "string" && !hostEnvValue(k)) { process.env[k] = v; fromFile().add(k); }
  }
}

export function isConfigured() {
  applyConfig();
  return !!(process.env.DATABASE_URL && process.env.SESSION_SECRET && (process.env.SESSION_SECRET?.length ?? 0) >= 32);
}
