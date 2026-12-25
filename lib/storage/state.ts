// Where the files are now, kept in the database (StorageState, one row) and shared by every bundle and process:
//   LOCAL      everything on the server's disk (as always; no R2 needed)
//   COPYING    read from the disk; the background job copies every file to R2, new files too
//   R2         read from R2 when a file is known to be there (StorageObject), else from the disk
//   RETURNING  an admin asked to go back: files the disk no longer has are copied back, then LOCAL
// Rules that keep every file safe:
//   1. A new or replaced file is always written to the disk first. While a file is on the disk after a write, that is
//      the newest version; R2 is only used for a file whose row says COPIED, and a write takes that mark away.
//   2. Only the clean-up (job.ts) removes a file from the disk, after comparing it once more with R2.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Prisma, StorageObject } from "@prisma/client";
import { db } from "@/lib/db";
import { dataDir } from "@/lib/config";
import { S3Storage } from "./s3";
import { connectionFor, type R2Connection } from "./r2-settings";
import { explainR2, isMissing, StorageUnavailableError } from "./errors";

export type Stage = "LOCAL" | "COPYING" | "R2" | "RETURNING";
export type ObjectState = "PENDING" | "COPIED" | "WRITING" | "DELETING" | "MISSING";

export interface TestStep { id: string; label: string; ok: boolean | null; detail?: string; tell?: string }
export interface Notice { id: string; at: string; text: string; sub: string }

export interface StateData {
  /** "endpoint|bucket" the rows of StorageObject are about. */
  target: string | null;
  /** Since when files are read from where they are read now. */
  since: string | null;
  paused?: boolean;
  /** An admin went back to the disk: R2 is not switched on again until an admin connects again. */
  hold?: boolean;
  startedAt?: string | null;
  switchedAt?: string | null;
  /** The last time R2 failed while it served the portal: the clean-up waits a full day after it. */
  lastErrorAt?: string | null;
  lastError?: string | null;
  cleanup?: "WAIT" | "NOW" | "KEEP";
  cleanupStartedAt?: string | null;
  cleanedAt?: string | null;
  problem?: { since: string; text: string; told?: boolean } | null;
  scan?: { at: string; files: number; bytes: number; unknown: number; sample: string[] } | null;
  test?: { id: string; at: string; key: string | null; ok: boolean | null; browser: "waiting" | "ok" | "failed" | "not run"; steps: TestStep[] } | null;
  notices?: Notice[];
}
export interface FileState { stage: Stage; data: StateData; rev: number; dbDown?: boolean }

/** The clock of the clean-up and the retries, so the tests can move a day ahead. */
export const clock = { now: () => Date.now() };
/** In a row's etag: what is on R2 was found wrong, so it is sent again whatever R2 says about it. */
export const SEND_AGAIN = "send-again";

const ID = "main";
const FRESH_MS = 5_000;

interface Shared {
  state?: { v: FileState; at: number };
  client?: { target: string; stamp: string; s3: S3Storage; at: number };
  locks: Map<string, Promise<unknown>>;
  /** Consecutive R2 failures; after a few, R2 is left alone for a moment so pages do not wait for it one by one. */
  health: { fails: number; openUntil: number; savedAt: number; down: boolean };
  /** Keys lately not found on R2 (a file without a row is looked up there once in a while, not on every page). */
  absent: Map<string, number>;
  /** Tells the background job, when it runs in this process, that a file waits. */
  kick?: (key?: string) => void;
  /** Downloads that came to the portal because the browser could not read from R2 directly (today). */
  detours: { day: string; n: number };
}
// one for the whole process: each server bundle holds its own copy of this module
const g = globalThis as unknown as { __evgFiles?: Shared };
export const shared = (): Shared => (g.__evgFiles ??= { locks: new Map(), health: { fails: 0, openUntil: 0, savedAt: 0, down: false }, absent: new Map(), detours: { day: "", n: 0 } });

export const EMPTY: FileState = { stage: "LOCAL", data: { target: null, since: null }, rev: 0 };

// ---------------------------------------------------------------- the stage

/**
 * A note beside config.json that files are (partly) on R2: when the database cannot be read at the very start, the
 * portal then knows it must not act as if everything were on the disk. The database always decides.
 */
const markerFile = () => path.join(dataDir(), "file-storage.json");
function readMarker(): Stage | null {
  try { return existsSync(markerFile()) ? (JSON.parse(readFileSync(markerFile(), "utf8")) as { stage: Stage }).stage : null; } catch { return null; }
}
function writeMarker(stage: Stage) {
  try { if (stage !== "LOCAL" || existsSync(markerFile())) writeFileSync(markerFile(), JSON.stringify({ stage, at: new Date().toISOString() }), { mode: 0o600 }); }
  catch (e) { console.error("[files] could not write the marker file", (e as Error).message); }
}

/** The database says "everything on the disk", the note beside config.json says files are on R2. */
export const strayMarker = (s: FileState) => s.stage === "LOCAL" && ["R2", "RETURNING"].includes(readMarker() ?? "");

let asking: Promise<FileState> | null = null;
/** The stage now: asked from the database at most every few seconds (another process may have changed it). */
export async function fileState(fresh = false): Promise<FileState> {
  const s = shared();
  if (!fresh && s.state && Date.now() - s.state.at < FRESH_MS) return s.state.v;
  return (asking ??= ask().finally(() => { asking = null; }));
}
async function ask(): Promise<FileState> {
  const s = shared();
  let v: FileState;
  try {
    const row = await db.storageState.findUnique({ where: { id: ID } });
    v = row ? { stage: row.stage as Stage, data: row.data as unknown as StateData, rev: row.rev } : EMPTY;
  } catch {
    // no database: the last known state; at the very start only the marker can tell
    const m = readMarker();
    v = s.state?.v ?? (m && m !== "LOCAL" ? { ...EMPTY, stage: m, dbDown: true } : EMPTY);
  }
  // a change made here while the question was on its way is newer than its answer
  if (s.state && !s.state.v.dbDown && s.state.v.rev > v.rev) { s.state.at = Date.now(); return s.state.v; }
  s.state = { v, at: Date.now() };
  return v;
}

/** Changes the state in one step; `change` gives the new state, or null to leave it as it is. */
export async function updateFileState(change: (s: FileState) => { stage?: Stage; data?: Partial<StateData> } | null): Promise<FileState> {
  for (let i = 0; i < 20; i++) {
    const row = await db.storageState.findUnique({ where: { id: ID } });
    const cur: FileState = row ? { stage: row.stage as Stage, data: row.data as unknown as StateData, rev: row.rev } : EMPTY;
    const c = change(cur);
    if (!c) return cur;
    const next: FileState = { stage: c.stage ?? cur.stage, data: { ...cur.data, ...c.data }, rev: cur.rev + 1 };
    // the marker is written before the stage moves on, never after
    if (next.stage !== "LOCAL" && next.stage !== cur.stage) writeMarker(next.stage);
    const data = next.data as unknown as Prisma.InputJsonValue;
    const done = row
      ? (await db.storageState.updateMany({ where: { id: ID, rev: row.rev }, data: { stage: next.stage, data, rev: next.rev } })).count === 1
      : await db.storageState.create({ data: { id: ID, stage: next.stage, data, rev: next.rev } }).then(() => true, (e) => { if ((e as { code?: string }).code === "P2002") return false; throw e; });
    if (!done) { await new Promise((r) => setTimeout(r, 10 + Math.random() * 40)); continue; }
    if (next.stage === "LOCAL" && cur.stage !== "LOCAL") writeMarker("LOCAL");
    shared().state = { v: next, at: Date.now() };
    return next;
  }
  throw new Error("The storage state could not be saved");
}

export const addNotice = (d: StateData, text: string, sub: string): Partial<StateData> => ({ notices: [{ id: `fs-${Date.now()}`, at: new Date().toISOString(), text, sub }, ...(d.notices ?? [])].slice(0, 10) });

// ---------------------------------------------------------------- R2 itself

export function newClient(c: Omit<R2Connection, "source">): S3Storage {
  return new S3Storage(c.bucket, { endpoint: c.endpoint, region: "auto", forcePathStyle: true, credentials: { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey } });
}

/** The R2 connection in use, or an error "not answering" when there is none for the bucket the files are in. */
export async function r2(): Promise<S3Storage> {
  const s = shared();
  if (s.client && Date.now() - s.client.at < 30_000) return s.client.s3;
  const { data } = await fileState();
  const c = await connectionFor(data.target);
  if (!c) throw new StorageUnavailableError("The file storage settings are missing or are for another bucket. An admin can enter them again on Admin → File storage.");
  const stamp = createHash("sha256").update(`${c.endpoint}|${c.bucket}|${c.accessKeyId}|${c.secretAccessKey}`).digest("hex");
  // the same settings: the same client, with its open connections
  if (s.client?.stamp === stamp) { s.client.at = Date.now(); return s.client.s3; }
  // the client before is not closed: a download may still be running on it
  s.client = { target: data.target ?? "", stamp, s3: newClient(c), at: Date.now() };
  return s.client.s3;
}
/** After the settings were saved. */
export function forgetClient() {
  const s = shared();
  s.client = undefined;
  s.absent.clear();
  s.health = { fails: 0, openUntil: 0, savedAt: 0, down: false };
}

/** R2 failed several times in a row just now: asked again after a short rest. */
export const r2Resting = () => shared().health.openUntil > Date.now();

/** R2 failed and has not answered since: no new links straight to it (the pulse in job.ts asks it every few seconds). */
export const r2Suspect = () => r2Resting() || shared().health.down;

export function r2Ok() { const h = shared().health; h.fails = 0; h.openUntil = 0; h.down = false; }

/**
 * An R2 request failed while serving the portal: counted, and kept in the state (the clean-up waits for a quiet day).
 * `answers`: R2 works, but a file there is not right; that is no reason to leave R2 alone.
 */
export async function r2Failed(why: string, answers = false) {
  const h = shared().health;
  if (!answers) { h.down = true; if (++h.fails >= 3) h.openUntil = Date.now() + 30_000; }
  if (Date.now() - h.savedAt < 60_000) return;
  h.savedAt = Date.now();
  await updateFileState((s) => (s.stage === "R2" ? { data: { lastErrorAt: new Date(clock.now()).toISOString(), lastError: why } } : null)).catch(() => { h.savedAt = 0; });
}

/** Runs a read on R2 with the rest and the counting above. "Not there" is an answer, not a failure. */
export async function onR2<T>(run: (s3: S3Storage) => Promise<T>): Promise<T> {
  if (r2Resting()) throw new StorageUnavailableError();
  try {
    const v = await run(await r2());
    r2Ok();
    return v;
  } catch (e) {
    if (isMissing(e)) { r2Ok(); throw e; }
    if (e instanceof StorageUnavailableError) throw e;
    const why = explainR2(e);
    console.error("[files] R2:", why);
    await r2Failed(why);
    throw new StorageUnavailableError();
  }
}

// ---------------------------------------------------------------- one row per file

export const idOf = (key: string) => createHash("sha256").update(key).digest("hex");
export type Row = StorageObject & { state: ObjectState };

let waiting: { ids: string[]; done: Promise<Map<string, Row>> } | null = null;
/** The row of a key. Lookups made side by side (a page with many files) go to the database as one query. */
export async function rowOf(key: string): Promise<Row | null> {
  const id = idOf(key);
  if (!waiting) {
    const batch = { ids: [] as string[], done: null as unknown as Promise<Map<string, Row>> };
    batch.done = new Promise<void>((r) => setImmediate(r)).then(async () => {
      if (waiting === batch) waiting = null;
      const rows = await db.storageObject.findMany({ where: { id: { in: [...new Set(batch.ids)] } } });
      return new Map(rows.map((x) => [x.id, x as Row]));
    });
    waiting = batch;
  }
  const b = waiting;
  b.ids.push(id);
  return (await b.done).get(id) ?? null;
}

/** One at a time for the same key: a write, a delete and the clean-up of a file never cross. */
export async function withKey<T>(key: string, run: () => Promise<T>): Promise<T> {
  const { locks } = shared();
  const before = locks.get(key) ?? Promise.resolve();
  const mine = before.catch(() => {}).then(run);
  locks.set(key, mine);
  try {
    return await mine;
  } finally {
    if (locks.get(key) === mine) locks.delete(key);
  }
}

/** Creates or changes the row of a key (two processes may create it at the same moment: the second then updates). */
export async function saveRow(key: string, data: Omit<Prisma.StorageObjectUpdateInput, "id" | "key" | "gen">): Promise<void> {
  const id = idOf(key);
  const update = { ...data, gen: { increment: 1 } };
  if ((await db.storageObject.updateMany({ where: { id }, data: update as Prisma.StorageObjectUpdateManyMutationInput })).count) return;
  try {
    await db.storageObject.create({ data: { ...(data as unknown as Prisma.StorageObjectCreateInput), id, key, gen: 1 } });
  } catch (e) {
    if ((e as { code?: string }).code !== "P2002") throw e;
    await db.storageObject.updateMany({ where: { id }, data: update as Prisma.StorageObjectUpdateManyMutationInput });
  }
}

/** Which version of a file is on the disk (a write always gives a new time). */
export const tagOf = (st: { size: number; mtimeMs: number }) => `${st.size}-${Math.round(st.mtimeMs * 1000)}`;

export async function logFile(action: "LOCAL_DELETED" | "MISMATCH" | "BROUGHT_BACK" | "SWITCH" | "ERROR", key: string, o: { size?: number; sha256?: string | null; note?: string } = {}) {
  await db.storageLog.create({ data: { action, key, size: o.size ?? 0, sha256: o.sha256 ?? null, note: o.note?.slice(0, 2000) ?? null } }).catch((e) => console.error("[files] log", (e as Error).message));
}
