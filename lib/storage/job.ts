// The background job that moves the files to Cloudflare R2 (and back), inside the web server, one step at a time:
//   COPYING    every file under the storage folder is uploaded and checked (size, MD5, SHA-256); when a last look over
//              the folder finds nothing left, the portal starts reading from R2 by itself
//   R2         new files follow within seconds; after a quiet day the server's copies are compared with R2 once more,
//              byte for byte (SHA-256), and removed
//   RETURNING  files the disk no longer has come back and are checked, then the portal reads from the disk again
// It goes on by itself after a restart (every file has its row), works on a few files at a time at a limited speed so
// people do not notice it, and stops at once when R2 gives errors: a file is only ever removed after its check.
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { db } from "@/lib/db";
import { dataDir } from "@/lib/config";
import { diskStorage } from "./index";
import type { ManagedStorage } from "./managed";
import { explainR2, isMissing, isStorageUnavailable } from "./errors";
import { addNotice, strayMarker, clock, fileState, idOf, logFile, r2, r2Failed, r2Ok, SEND_AGAIN, shared, tagOf, updateFileState, withKey, type FileState, type Row, type Stage, type StateData } from "./state";
import type { S3Storage } from "./s3";

export const DAY_MS = 24 * 3600_000;
const LEASE_MS = 90_000;
/** A file just written is left alone by the clean-up for a while (its links on open pages point to the portal). */
const SETTLE_MS = 10 * 60_000;
const STUCK_MS = 30 * 60_000;
const FULL_SCAN_MS = DAY_MS;
/** Folders the portal itself writes to; a file elsewhere counts when it has the .meta.json the portal writes beside it. */
const OURS = new Set(["projects", "surveys", "field-surveys", "library", "objects", "configurator"]);
export const TEST_PREFIX = "evg-connection-test/";
/** Free space that must stay on the disk after files were copied back. */
const KEEP_FREE = 300 * 1024 * 1024;

interface Job { running: Promise<void> | null; timer?: ReturnType<typeof setInterval>; soon?: ReturnType<typeof setTimeout>; fresh: Set<string>; busy: Set<string>; restUntil: number; restMs: number; probedAt: number; me: string; due: number }
const g = globalThis as unknown as { __evgFileJob?: Job };
const job = (): Job => (g.__evgFileJob ??= { running: null, fresh: new Set(), busy: new Set(), restUntil: 0, restMs: 0, probedAt: 0, due: 0, me: `${os.hostname().slice(0, 60)}-${process.pid}-${randomBytes(4).toString("hex")}` });


const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const iso = (ms = clock.now()) => new Date(ms).toISOString();

/** Paused, switched back, or another server took over: the work stops here and nothing more is touched. */
class Stopped extends Error {}
/** R2 itself does not work (no answer, refused): no use going on with the next file. */
class R2Down extends Error {}

const plain = (e: unknown) => (isStorageUnavailable(e) || e instanceof R2Down ? (e as Error).message : explainR2(e));
/** Errors about one file only (a damaged transfer, an odd file), as opposed to R2 not working. */
const aboutFile = (e: unknown) => {
  const x = e as { fileOnly?: boolean; code?: string; name?: string; Code?: string } | null;
  return !!x?.fileOnly || x?.code === "ENOENT" || x?.code === "EACCES" || x?.code === "EISDIR" || x?.name === "BadDigest" || x?.name === "InvalidDigest" || x?.name === "EntityTooLarge";
};
const fileError = (m: string) => Object.assign(new Error(m), { fileOnly: true });

// ---------------------------------------------------------------- gentle

const lane = { at: 0 };
/** Megabytes a second the job may read or send, all files together (R2_COPY_MBPS, default 8). */
const speed = () => Math.min(500, Math.max(0.5, Number(process.env.R2_COPY_MBPS) || 8)) * 1048576;
/** Waits so the job stays under its speed, and longer while the server is busy with people's requests. */
async function pace(bytes: number) {
  const now = Date.now();
  lane.at = Math.max(lane.at, now - 100) + (bytes / speed()) * 1000;
  const wait = lane.at - now;
  if (wait < 5) return;
  await sleep(wait);
  const late = Date.now() - now - wait;
  if (late > 80) await sleep(Math.min(2000, late * 2));
}

async function hashFile(file: string, signal?: AbortSignal) {
  const sha = createHash("sha256"), md5 = createHash("md5");
  let size = 0;
  for await (const c of createReadStream(file, { highWaterMark: 256 * 1024 })) {
    if (signal?.aborted) throw new Stopped();
    sha.update(c as Buffer); md5.update(c as Buffer); size += (c as Buffer).length;
    await pace((c as Buffer).length / 4); // reading the disk is much lighter than sending
  }
  return { size, sha256: sha.digest("hex"), md5Hex: md5.digest("hex") };
}

// ---------------------------------------------------------------- the storage folder

/** A normal file really inside the folder (no link on the way out of it), or null. */
async function ownFile(st: ManagedStorage, key: string) {
  const p = st.pathOf(key);
  const s = await fs.lstat(p).catch((e) => { if (isMissing(e) || e.code === "ENOTDIR") return null; throw e; });
  if (!s?.isFile()) return s ? { odd: true as const, p, s } : null;
  const [real, root] = await Promise.all([fs.realpath(path.dirname(p)), fs.realpath(st.folder)]);
  return { odd: real !== root && !real.startsWith(root + path.sep) ? (true as const) : (false as const), p, s };
}

const REMOVING = ".removing";
/** Never looked into, even when the storage folder is set to (or around) the data folder: settings and unfinished uploads. */
const notFiles = (root: string) => { const d = path.resolve(dataDir()); return new Set([path.join(d, "config.json"), path.join(d, "file-storage.json"), path.join(d, "uploads"), ...(d !== path.resolve(root) ? [d] : [])]); };

type Found = { key: string; size: number; tag: string; mtimeMs: number } | { odd: string };
/** Every file under the folder, one after another. Links are never followed; .part leftovers and .meta.json are passed over. */
async function* walk(root: string, dir = "", skip = notFiles(root)): AsyncGenerator<Found> {
  const entries = await fs.readdir(path.join(root, dir), { withFileTypes: true }).catch((e) => { if (isMissing(e)) return []; throw e; });
  const names = new Set(entries.map((e) => e.name));
  for (const e of entries) {
    let key = dir ? `${dir}/${e.name}` : e.name;
    if (skip.has(path.resolve(root, key))) continue;
    if (e.isDirectory()) { yield* walk(root, key, skip); continue; }
    if (!e.isFile()) { yield { odd: key }; continue; }
    if (e.name.endsWith(".part") || e.name.endsWith(".meta.json")) continue;
    if (e.name.endsWith(REMOVING)) {
      // the server stopped in the middle of a removal: the file gets its name back (never over a newer one)
      const was = key.slice(0, -REMOVING.length);
      if (!(await fs.link(path.join(root, key), path.join(root, was)).then(() => true, () => false))) { yield { odd: key }; continue; }
      await fs.unlink(path.join(root, key));
      key = was;
    } else if (!(names.has(`${e.name}.meta.json`) || (dir && OURS.has(key.split("/")[0]) && !e.name.startsWith("."))) || key.length > 700) { yield { odd: key }; continue; }
    const s = await fs.lstat(path.join(root, key)).catch(() => null);
    if (s?.isFile()) yield { key, size: s.size, tag: tagOf(s), mtimeMs: s.mtimeMs };
  }
}

/**
 * Looks over the whole folder and gives every file its row. A file whose row says "copied" but which has changed on
 * the disk since (written while the database was away, or by a process that did not know yet) waits to be copied
 * again. Returns how many files wait because of this look.
 */
async function scan(st: ManagedStorage, stage: Stage, live: () => Promise<FileState>) {
  let files = 0, bytes = 0, unknown = 0, waiting = 0;
  const sample: string[] = [];
  const odd = (k: string) => { unknown++; if (sample.length < 50) sample.push(k); };
  const flush = async (batch: Exclude<Found, { odd: string }>[]) => {
    const rows = new Map((await db.storageObject.findMany({ where: { id: { in: batch.map((f) => idOf(f.key)) } } })).map((r) => [r.id, r as Row]));
    const fresh = batch.filter((f) => !rows.has(idOf(f.key)));
    if (fresh.length) {
      const r = await db.storageObject.createMany({ skipDuplicates: true, data: fresh.map((f) => ({ id: idOf(f.key), key: f.key, state: "PENDING", gen: 1, size: f.size, localTag: f.tag })) });
      waiting += r.count;
    }
    for (const f of batch) {
      const row = rows.get(idOf(f.key));
      if (!row) continue;
      const where = { id: row.id, gen: row.gen };
      if (row.state === "MISSING") {
        waiting += (await db.storageObject.updateMany({ where, data: { state: "PENDING", size: f.size, localTag: f.tag, localDeletedAt: null, nextTryAt: new Date() } })).count;
      } else if (row.state === "COPIED" && row.localTag === f.tag) {
        // the clean-up was stopped between its note and the removal: the file is still here
        if (row.localDeletedAt) await db.storageObject.updateMany({ where, data: { localDeletedAt: null } });
      } else if (row.state === "COPIED") {
        // the same bytes with another time (the host moved the files): only the time is noted
        const h = f.size === row.size && row.sha256 ? await hashFile(st.pathOf(f.key)) : null;
        if (h && h.sha256 === row.sha256) await db.storageObject.updateMany({ where, data: { localTag: f.tag, localDeletedAt: null } });
        // while R2 is read, an older file put back by the host's own backup must not replace the newer one on R2
        else if (stage !== "COPYING" && f.mtimeMs <= (row.copiedAt?.getTime() ?? 0)) odd(f.key);
        else waiting += (await db.storageObject.updateMany({ where, data: { state: "PENDING", onR2: false, size: f.size, localTag: f.tag, localDeletedAt: null, gen: { increment: 1 }, nextTryAt: new Date() } })).count;
      }
    }
  };
  let batch: Exclude<Found, { odd: string }>[] = [];
  for await (const f of walk(st.folder)) {
    if ("odd" in f) { odd(f.odd); continue; }
    files++; bytes += f.size;
    batch.push(f);
    if (batch.length >= 100) { await flush(batch); batch = []; await live(); await sleep(10); }
  }
  if (batch.length) await flush(batch);
  await updateFileState((s) => ({ data: { scan: { at: iso(), files, bytes, unknown, sample } } }));
  return waiting;
}

// ---------------------------------------------------------------- one file

/** Uploads one file and checks it; its row says COPIED only when the disk still holds exactly what was uploaded. */
async function copyOne(st: ManagedStorage, s3: S3Storage, row: Row, signal: AbortSignal) {
  const where = { id: row.id, gen: row.gen };
  const f = await ownFile(st, row.key);
  if (!f) {
    // no file on the disk: a write that never got there leaves R2's copy as it was, and a disk that lost its files (or
    // a database put back from before the change to R2) finds them again on R2; otherwise there is nothing to copy
    const gone = { state: "COPIED", onR2: true, localDeletedAt: row.localDeletedAt ?? new Date(), lastError: null };
    if (row.onR2) { await db.storageObject.updateMany({ where, data: gone }); return; }
    const far = await s3.head(row.key).catch((e) => { if (e?.$metadata?.httpStatusCode === 403) return null; throw e; });
    if (far && (!row.sha256 || far.sha256 === row.sha256)) await db.storageObject.updateMany({ where, data: { ...gone, size: far.size, sha256: far.sha256, etag: far.etag, contentType: far.contentType, copiedAt: new Date() } });
    else await db.storageObject.updateMany({ where, data: { state: "MISSING", lastError: "The file is not on the server's disk." } });
    return;
  }
  if (f.odd) throw fileError("Not a normal file inside the storage folder; left as it is.");
  const tag = tagOf(f.s);
  const h = await hashFile(f.p, signal);
  if (h.size !== f.s.size) throw fileError("The file changed while it was read; it is tried again.");
  const contentType = row.contentType || (await st.contentType(row.key));
  // a token that may not list answers "refused" for a file that is not there yet: the upload shows what is true
  const there = await s3.head(row.key).catch((e) => { if (e?.$metadata?.httpStatusCode === 403) return null; throw e; });
  const same = (etag: string | null) => !etag || !/^[0-9a-f]{32}$/.test(etag) || etag === h.md5Hex;
  let etag = there?.etag ?? null;
  if (row.etag === SEND_AGAIN || !there || there.size !== h.size || there.sha256 !== h.sha256 || !same(there.etag) || there.contentType !== contentType) {
    etag = await s3.upload(row.key, f.p, { bytes: h.size, md5Hex: h.md5Hex, sha256: h.sha256, contentType, pace, signal });
    if (!same(etag)) throw fileError("R2 answered with another checksum than the file's; it is sent again.");
    const now = await s3.head(row.key);
    if (now?.size !== h.size) throw fileError("R2 shows another size than the file's; it is sent again.");
    // an ETag that is not the MD5 says nothing: the object is read back instead
    if (!etag || !/^[0-9a-f]{32}$/.test(etag)) { if ((await s3.hash(row.key, { pace, signal })).sha256 !== h.sha256) throw fileError("The copy on R2 differs from the file; it is sent again."); }
  }
  const after = await ownFile(st, row.key);
  if (!after || tagOf(after.s) !== tag) { await db.storageObject.updateMany({ where, data: { nextTryAt: new Date() } }); return; }
  await db.storageObject.updateMany({ where, data: { state: "COPIED", onR2: true, size: h.size, sha256: h.sha256, etag, contentType, localTag: tag, localDeletedAt: null, copiedAt: new Date(), attempts: 0, lastError: null } });
}

/** A file the portal deleted: removed from R2 too, then its row goes. */
async function deleteOne(st: ManagedStorage, s3: S3Storage, row: Row) {
  // under the key's lock the disk part of the delete is done; a file that is still there wins and is kept
  const kept = await withKey(row.key, () => ownFile(st, row.key));
  if (kept) { await db.storageObject.updateMany({ where: { id: row.id, gen: row.gen, state: "DELETING" }, data: { state: "PENDING", onR2: false } }); return; }
  await s3.delete(row.key);
  await db.storageObject.deleteMany({ where: { id: row.id, gen: row.gen, state: "DELETING" } });
}

const RETRY_MIN = [1, 2, 5, 15, 30, 60];

/** Works through the files that wait (new ones first), two at a time. Throws R2Down when R2 itself does not work. */
async function workQueue(st: ManagedStorage, live: () => Promise<FileState>, signal: AbortSignal) {
  const j = job();
  let bad = 0, good = 0, said = "", down: Error | null = null;
  const done = new Set<string>();
  const next = async (): Promise<Row | null> => {
    const old = new Date(Date.now() - 5 * 60_000);
    // a write in progress is left alone; one that never finished is looked at after a while
    const ready = { nextTryAt: { lte: new Date(clock.now()) }, OR: [{ state: { in: ["PENDING", "DELETING"] } }, { state: "WRITING", updatedAt: { lt: old } }] };
    const free = (r: Row) => !j.busy.has(r.id) && !done.has(`${r.id}:${r.gen}`);
    while (j.fresh.size) {
      const id = idOf(j.fresh.values().next().value!);
      j.fresh.delete(j.fresh.values().next().value!);
      const r = (await db.storageObject.findFirst({ where: { id, ...ready } })) as Row | null;
      if (r && free(r)) return r;
    }
    return ((await db.storageObject.findMany({ where: ready, orderBy: { nextTryAt: "asc" }, take: 40 + j.busy.size + 2 * bad })) as Row[]).find(free) ?? null;
  };
  let picking: Promise<unknown> = Promise.resolve();
  const pick = () => { // one at a time, so two workers never take the same file
    const p = picking.catch(() => {}).then(async () => { const r = await next(); if (r) j.busy.add(r.id); return r; });
    picking = p;
    return p;
  };
  const worker = async () => {
    while (!down && !signal.aborted) {
      await live();
      const row = await pick();
      if (!row) return;
      try {
        const s3 = await r2();
        if (row.state === "DELETING") await deleteOne(st, s3, row);
        else await copyOne(st, s3, row, signal);
        bad = 0; good++;
        r2Ok();
        await sleep(20);
      } catch (e) {
        if (e instanceof Stopped || signal.aborted) throw new Stopped();
        const text = aboutFile(e) ? (e as Error & { fileOnly?: boolean }).fileOnly ? (e as Error).message : `The file could not be read on the server (${(e as { code?: string }).code ?? (e as Error).name}).` : plain(e);
        const wait = RETRY_MIN[Math.min(row.attempts, RETRY_MIN.length - 1)] * 60_000;
        await db.storageObject.updateMany({ where: { id: row.id, gen: row.gen }, data: { attempts: { increment: 1 }, lastError: text, nextTryAt: new Date(clock.now() + wait) } });
        done.add(`${row.id}:${row.gen}`);
        if (!aboutFile(e)) {
          console.error("[files] R2:", said = text);
          await r2Failed(text);
          // the first refusal of the service may be a hiccup; three in a row are not
          if (++bad >= 3 || isStorageUnavailable(e)) down = new R2Down(text);
        }
      } finally {
        j.busy.delete(row.id);
      }
    }
  };
  // both have ended before anything else goes on, also when one of them failed
  for (const r of await Promise.allSettled([worker(), worker()])) if (r.status === "rejected") throw r.reason;
  if (down) throw down;
  if (bad && !good) await setProblem(said);
}

const WAITING = { state: { in: ["PENDING", "WRITING", "DELETING"] } };

/** Puts, reads and deletes a small object: R2 works in both directions right now. */
export async function probe(s3: S3Storage) {
  // always the same name: a try that is cut off half-way leaves nothing that adds up
  const key = `${TEST_PREFIX}probe.txt`, text = Buffer.from(`Evergreen storage check ${iso()}`);
  await s3.put(key, text, { contentType: "text/plain" });
  if (!(await s3.get(key)).equals(text)) throw new Error("A test file came back changed");
  await s3.delete(key);
}

// ---------------------------------------------------------------- the clean-up of the server's disk

/** When the clean-up may start (ms), or null when an admin keeps the server's copies. */
export function cleanupDue(d: StateData): number | null {
  if (d.cleanup === "KEEP" || !d.switchedAt) return null;
  if (d.cleanup === "NOW") return 0;
  return Math.max(Date.parse(d.switchedAt), d.lastErrorAt ? Date.parse(d.lastErrorAt) : 0) + DAY_MS;
}

/** Moves a file aside, looks once more that it is the very file that was checked, and only then deletes it. */
async function removeChecked(p: string, checked: { ino: number; size: number; mtimeMs: number }) {
  const aside = `${p}${REMOVING}`;
  await fs.rename(p, aside);
  const now = await fs.lstat(aside);
  if (now.ino !== checked.ino || now.size !== checked.size || now.mtimeMs !== checked.mtimeMs) {
    // another process wrote a new version in this very moment: put back, unless an even newer one is there
    await fs.link(aside, p).catch(() => {});
    if (await fs.lstat(p).catch(() => null)) await fs.unlink(aside);
    return false;
  }
  await fs.unlink(aside);
  await fs.rm(`${p}.meta.json`, { force: true });
  return true;
}

/** Compares one file with R2 byte for byte (SHA-256 of both, read now) and removes the server's copy when they are equal. */
async function cleanOne(st: ManagedStorage, s3: S3Storage, row: Row, signal: AbortSignal, live: () => Promise<FileState>): Promise<"deleted" | "gone" | "changed" | "differs"> {
  const where = { id: row.id, gen: row.gen, state: "COPIED", onR2: true };
  const f = await ownFile(st, row.key);
  if (!f) { await db.storageObject.updateMany({ where, data: { localDeletedAt: new Date() } }); return "gone"; }
  if (f.odd) return "changed";
  if (tagOf(f.s) !== row.localTag) return "changed"; // the next look over the folder decides
  const mine = await hashFile(f.p, signal);
  let theirs: { size: number; sha256: string } | null = null;
  try {
    theirs = await s3.hash(row.key, { pace, signal });
  } catch (e) {
    if (signal.aborted) throw new Stopped();
    if (!isMissing(e)) throw e;
  }
  if (!theirs || theirs.sha256 !== mine.sha256 || theirs.size !== mine.size) {
    const why = !theirs ? "it is not on R2" : `the copy on R2 differs (${theirs.size} bytes there, ${mine.size} here)`;
    await logFile("MISMATCH", row.key, { size: mine.size, sha256: mine.sha256, note: `Kept on the server and copied again: ${why}.` });
    // read from the disk again from now on, and copied once more
    await db.storageObject.updateMany({ where, data: { state: "PENDING", onR2: false, etag: SEND_AGAIN, lastError: `Before removing it from the server: ${why}. Copied again.`, nextTryAt: new Date(clock.now()) } });
    console.error(`[files] clean-up: ${row.key}: ${why}; kept and copied again`);
    return "differs";
  }
  return withKey(row.key, async () => {
    // paused, "Keep" or "Back" pressed, or an R2 error, while the file was compared
    const due = cleanupDue((await live()).data);
    if (due === null || clock.now() < due) return "changed";
    // the note first: a file without its note would be a deletion nobody can look up
    if (!(await db.storageObject.updateMany({ where, data: { localDeletedAt: new Date(), sha256: mine.sha256 } })).count) return "changed";
    const now = await ownFile(st, row.key);
    const still = now && !now.odd && now.s.ino === f.s.ino && now.s.mtimeMs === f.s.mtimeMs && now.s.size === f.s.size;
    if (!still || !(await removeChecked(f.p, f.s).catch((e) => { console.error("[files] could not remove", row.key, (e as Error).message); return false; }))) {
      await db.storageObject.updateMany({ where, data: { localDeletedAt: null } });
      return "changed";
    }
    await logFile("LOCAL_DELETED", row.key, { size: mine.size, sha256: mine.sha256 });
    return "deleted";
  });
}

async function cleanup(st: ManagedStorage, live: () => Promise<FileState>, signal: AbortSignal) {
  let s = await live();
  const forced = s.data.cleanup === "NOW";
  const rows = () => db.storageObject.findMany({
    where: { state: "COPIED", onR2: true, localDeletedAt: null, nextTryAt: { lte: new Date(clock.now()) }, ...(forced ? {} : { copiedAt: { lt: new Date(clock.now() - SETTLE_MS) } }), ...(after ? { id: { gt: after } } : {}) },
    orderBy: { id: "asc" }, take: 50,
  }) as Promise<Row[]>;
  let after = "";
  let batch = await rows();
  if (!batch.length) { if (forced) await updateFileState(() => ({ data: { cleanup: "WAIT", cleanedAt: iso() } })); return; }
  if (!s.data.cleanupStartedAt) s = await updateFileState(() => ({ data: { cleanupStartedAt: iso() } }));
  // which files are the portal's and which are unknown is looked at first
  if (!s.data.scan || clock.now() - Date.parse(s.data.scan.at) > 3600_000) await scan(st, "R2", live);
  let files = 0, bytes = 0, differs = 0;
  try {
    for (; batch.length; batch = await rows()) {
      await workQueue(st, live, signal);
      for (const row of batch) {
        // the clean-up of many files takes hours: a new file does not wait for its end
        if (job().fresh.size) await workQueue(st, live, signal);
        after = row.id;
        const now = await live();
        const due = cleanupDue(now.data);
        if (due === null || clock.now() < due) return; // "Keep" pressed, or R2 failed for a reader meanwhile
        const r = await cleanOne(st, await r2(), row, signal, live).catch(async (e) => {
          if (!aboutFile(e)) throw e;
          // this file cannot be read or removed on the server: left, and looked at again later
          await db.storageObject.updateMany({ where: { id: row.id, gen: row.gen }, data: { lastError: `Not removed from the server: ${(e as Error).message}`, nextTryAt: new Date(clock.now() + 3600_000) } });
          return "changed" as const;
        });
        if (r === "deleted") { files++; bytes += row.size; }
        if (r === "differs") await updateFileState((x) => ({ data: addNotice(x.data, "A file on R2 was not right", `${row.key.slice(0, 80)}: the server's copy was kept and is copied again.`) }));
        if (r === "differs" && ++differs >= 3) throw new R2Down("Several files on R2 differ from the server's copies. They are kept and copied again; please look at the list on this page.");
        await sleep(20);
      }
    }
    await updateFileState((x) => ({ data: { cleanedAt: iso(), ...(x.data.cleanup === "NOW" ? { cleanup: "WAIT" as const } : {}) } }));
  } finally {
    if (files) console.log(`[files] clean-up: ${files} file(s), ${(bytes / 1048576).toFixed(1)} MB removed from the server's disk after their check on R2`);
    if (files >= 20 || (files && s.data.cleanedAt == null)) await updateFileState((x) => ({ data: addNotice(x.data, "Files removed from the server's disk", `${files} files, ${(bytes / 1048576).toFixed(0)} MB, each compared with Cloudflare R2 first`) })).catch(() => {});
  }
}

// ---------------------------------------------------------------- back to the disk

/** Bytes that must come back from R2 before the disk has everything, and the free space of the disk. */
export async function returnNeeds() {
  const r = await db.storageObject.aggregate({ where: { onR2: true, localDeletedAt: { not: null }, state: { not: "DELETING" } }, _sum: { size: true }, _count: { _all: true } });
  const v = await fs.statfs(diskStorage().folder).catch(() => null);
  const need = r._sum.size ?? 0, free = v ? v.bavail * v.bsize : null;
  return { files: r._count._all, need, free, fits: free === null || need === 0 || free > need + KEEP_FREE };
}

async function bringBack(st: ManagedStorage, s3: S3Storage, row: Row, signal: AbortSignal) {
  const have = await ownFile(st, row.key);
  if (have?.odd) throw fileError("Something else stands in this file's place on the server.");
  if (have && tagOf(have.s) === row.localTag) {
    if (row.localDeletedAt) await db.storageObject.updateMany({ where: { id: row.id, gen: row.gen }, data: { localDeletedAt: null } });
    return;
  }
  if (have && row.state === "WRITING") return; // a newer version is on the disk
  if (have && row.sha256 && have.s.size === row.size && (await hashFile(have.p, signal)).sha256 === row.sha256) {
    await db.storageObject.updateMany({ where: { id: row.id, gen: row.gen }, data: { localTag: tagOf(have.s), localDeletedAt: null } });
    return;
  }
  const v = await fs.statfs(st.folder);
  if (v.bavail * v.bsize < row.size + KEEP_FREE / 3) throw new R2Down("There is not enough free space on the server's disk to copy the files back.");
  const p = st.pathOf(row.key);
  await fs.mkdir(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.${Date.now()}.part`;
  const sha = createHash("sha256");
  let size = 0;
  try {
    const o = await s3.open(row.key);
    const out = await fs.open(tmp, "w");
    try {
      for await (const c of o.chunks) {
        if (signal.aborted) throw new Stopped();
        sha.update(c); size += c.length;
        await out.write(c);
        await pace(c.length);
      }
      await out.sync();
    } finally {
      await out.close();
    }
    const got = sha.digest("hex");
    if (size !== row.size || (row.sha256 && got !== row.sha256)) throw fileError("The copy on R2 is not what was checked when it was made; it is not used and tried again.");
    await withKey(row.key, async () => {
      const now = await db.storageObject.findUnique({ where: { id: row.id } });
      if (!now || now.gen !== row.gen) return; // replaced or deleted meanwhile: the disk has the newer version
      // an older file in its place (not from the portal) is moved aside, never overwritten
      if (await fs.lstat(p).catch(() => null)) await fs.rename(p, `${p}.old-${Date.now()}`);
      await fs.writeFile(`${p}.meta.json`, JSON.stringify({ contentType: row.contentType || o.contentType || "application/octet-stream" }));
      // fails when another process has just written a newer version: that one stays
      await fs.link(tmp, p).catch(async (e) => {
        if (e.code === "EEXIST") throw fileError("A newer file arrived meanwhile; it is looked at again.");
        await fs.rename(tmp, p); // a disk without hard links
      });
      await db.storageObject.updateMany({ where: { id: row.id, gen: row.gen }, data: { localTag: tagOf(await fs.stat(p)), localDeletedAt: null, sha256: got, attempts: 0, lastError: null } });
    });
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => {});
  }
}

async function returnAll(st: ManagedStorage, live: () => Promise<FileState>, signal: AbortSignal) {
  let after = "", left = 0, last = "";
  for (;;) {
    const rows = (await db.storageObject.findMany({ where: { onR2: true, state: { not: "DELETING" }, ...(after ? { id: { gt: after } } : {}) }, orderBy: { id: "asc" }, take: 100 })) as Row[];
    if (!rows.length) break;
    for (const row of rows) {
      after = row.id;
      await live();
      const f = row.localDeletedAt ? null : await ownFile(st, row.key);
      if (f && !f.odd && tagOf(f.s) === row.localTag) continue;
      try {
        await bringBack(st, await r2(), row, signal);
      } catch (e) {
        if (e instanceof Stopped || signal.aborted) throw new Stopped();
        if (!isMissing(e) && !aboutFile(e)) throw e;
        left++;
        last = (e as { fileOnly?: boolean }).fileOnly ? (e as Error).message : "The file is not on R2.";
        await db.storageObject.updateMany({ where: { id: row.id, gen: row.gen }, data: { attempts: { increment: 1 }, lastError: last } });
      }
    }
  }
  if (left) throw new R2Down(`${left} file(s) could not be copied back yet: ${last}`);
  // a file only found on R2 while the others came back (it had no row): the next round brings it
  if (await db.storageObject.count({ where: { onR2: true, localDeletedAt: { not: null }, state: { not: "DELETING" } } })) return;
  // everything is on the disk: from the next request on it is read from there, and nothing claims to be on R2
  await live();
  const s = await updateFileState((x) => (x.stage === "RETURNING" ? { stage: "LOCAL", data: { since: iso(), hold: true, problem: null, cleanup: "WAIT", cleanupStartedAt: null, cleanedAt: null, switchedAt: null, startedAt: null, ...addNotice(x.data, "Files are on this server's disk again", "Everything was copied back and checked. Cloudflare R2 stays off until an admin connects it again.") } } : null));
  if (s.stage === "LOCAL") {
    await db.storageObject.updateMany({ where: { state: { not: "DELETING" } }, data: { state: "PENDING", onR2: false, localDeletedAt: null, copiedAt: null, attempts: 0, lastError: null, nextTryAt: new Date() } });
    await logFile("SWITCH", "", { note: "Back to the server's disk" });
    console.log("[files] back to the server's disk");
  }
}

// ---------------------------------------------------------------- the round

/** Everything is on R2 and checked: the portal reads from there from now on. */
async function copying(st: ManagedStorage, live: () => Promise<FileState>, signal: AbortSignal) {
  const s = await live();
  if (!s.data.scan) await scan(st, "COPYING", live);
  for (let i = 0; i < 5; i++) {
    await workQueue(st, live, signal);
    if (await db.storageObject.count({ where: WAITING })) {
      // files that failed wait for their next try; the rest is done
      const failing = await db.storageObject.findFirst({ where: { ...WAITING, attempts: { gte: 5 } }, orderBy: { attempts: "desc" } });
      if (failing) await setProblem(`Some files could not be copied yet: ${failing.lastError ?? "unknown reason"}`);
      return;
    }
    // the last look: every file in the folder has a checked copy of exactly the version on the disk
    if (await scan(st, "COPYING", live)) continue;
    if (await db.storageObject.count({ where: WAITING })) continue;
    await probe(await r2());
    await live();
    const at = iso();
    const n = await updateFileState((x) => (x.stage === "COPYING" && !x.data.paused ? { stage: "R2", data: { since: at, switchedAt: at, cleanup: x.data.cleanup === "KEEP" ? "KEEP" : "WAIT", lastErrorAt: null, lastError: null, problem: null, cleanupStartedAt: null, cleanedAt: null, ...addNotice(x.data, "Files now come from Cloudflare R2", "Every file was copied and checked. The server's own copies are removed after a day without errors.") } } : null));
    if (n.stage === "R2") {
      await logFile("SWITCH", "", { note: "Now reading from R2" });
      console.log("[files] every file is on R2 and checked: reading from R2 now");
    }
    return;
  }
}

async function onR2Round(st: ManagedStorage, live: () => Promise<FileState>, signal: AbortSignal) {
  await workQueue(st, live, signal);
  const j = job();
  if (clock.now() - j.probedAt > 5 * 60_000) {
    j.probedAt = clock.now();
    try { await probe(await r2()); r2Ok(); } catch (e) { shared().health.savedAt = 0; await r2Failed(plain(e)); throw new R2Down(plain(e)); }
  }
  let s = await live();
  const scanAt = s.data.scan ? Date.parse(s.data.scan.at) : 0;
  // soon after the switch once more (a second process may have been a moment behind), then once a day
  if (clock.now() - scanAt > FULL_SCAN_MS || (scanAt <= Date.parse(s.data.switchedAt ?? "") && clock.now() - Date.parse(s.data.switchedAt ?? "") > 60_000)) {
    if (await scan(st, "R2", live)) await workQueue(st, live, signal);
    s = await live();
  }
  const due = cleanupDue(s.data);
  if (due !== null && clock.now() >= due) await cleanup(st, live, signal);
}

async function setProblem(text: string) {
  await updateFileState((s) => {
    const p = s.data.problem;
    const since = p?.since ?? iso();
    const tell = !p?.told && clock.now() - Date.parse(since) >= STUCK_MS;
    if (p?.text === text && !tell) return null;
    return { data: { problem: { since, text, told: p?.told || tell }, ...(tell ? addNotice(s.data, "File storage needs a look", `${text} The portal goes on and tries again by itself.`) : {}) } };
  }).catch(() => {});
}
const clearProblem = () => updateFileState((s) => (s.data.problem ? { data: { problem: null } } : null)).catch(() => {});

/** Takes (or keeps) the right to work: with two servers for a moment (a deploy), only one moves files. */
async function lease(ms = LEASE_MS) {
  const j = job(), now = new Date();
  return (await db.storageState.updateMany({ where: { id: "main", OR: [{ leaseBy: j.me }, { leaseUntil: null }, { leaseUntil: { lt: now } }] }, data: { leaseBy: j.me, leaseUntil: new Date(now.getTime() + ms) } })).count === 1;
}

const LOST_STATE = "Files are on Cloudflare R2, but the database (put back from an older backup?) does not know it, so some may not open. Press Connect to use R2 again.";

/** One round of whatever the stage asks for. Never throws; a second call while it runs waits for the same round. */
export function runFileJob(): Promise<void> {
  const j = job();
  return (j.running ??= round().catch((e) => console.error("[files] job", e)).finally(() => { j.running = null; }));
}

async function round() {
  if ((process.env.STORAGE_DRIVER || "local") !== "local") return;
  const j = job();
  let s = await fileState(true);
  if (s.dbDown) return;
  const { dropOldTest, startFromHost } = await import("./connect");
  await dropOldTest();
  if (s.stage === "LOCAL") {
    await startFromHost();
    s = await fileState();
    if (s.stage === "LOCAL") {
      // a database put back from a backup made before the change to R2: the files are there, but nobody would know
      if (strayMarker(s) && !s.data.problem) await updateFileState((x) => (x.stage === "LOCAL" && !x.data.problem ? { data: { problem: { since: iso(), text: LOST_STATE, told: true }, ...addNotice(x.data, "File storage needs a look", LOST_STATE) } } : null));
      return;
    }
  }
  if (s.data.paused || clock.now() < j.restUntil || !(await lease())) return;
  const ctrl = new AbortController();
  // the right to work is renewed while a big file is on its way; lost, everything stops
  const beat = setInterval(() => { lease().then((ok) => { if (!ok) ctrl.abort(new Stopped()); }, () => {}); }, 20_000);
  const stage = s.stage;
  // asked before every file: the page's buttons work at once
  const live = async () => {
    const now = await fileState();
    if (ctrl.signal.aborted || now.stage !== stage || now.data.paused) { ctrl.abort(new Stopped()); throw new Stopped(); }
    return now;
  };
  // …and while a big one is on its way
  const watch = setInterval(() => { live().catch(() => {}); }, 2_000);
  try {
    const st = diskStorage();
    if (stage === "COPYING") await copying(st, live, ctrl.signal);
    else if (stage === "R2") await onR2Round(st, live, ctrl.signal);
    else await returnAll(st, live, ctrl.signal);
    j.restMs = 0;
    if (!(await db.storageObject.count({ where: { ...WAITING, attempts: { gt: 0 } } }))) await clearProblem();
  } catch (e) {
    if (!(e instanceof Stopped)) {
      const text = plain(e);
      // R2 (or the disk) does not work: everything rests for a while, longer each time
      j.restMs = Math.min(15 * 60_000, Math.max(30_000, j.restMs * 2));
      j.restUntil = clock.now() + j.restMs;
      console.error(`[files] ${stage}: ${text} (next try in ${Math.round(j.restMs / 1000)} s)`);
      if (stage === "R2") {
        shared().health.savedAt = 0;
        await r2Failed(text);
        await updateFileState((x) => (x.data.cleanup === "NOW" ? { data: { cleanup: "WAIT" } } : null)).catch(() => {});
      }
      await setProblem(text);
    }
  } finally {
    clearInterval(beat);
    clearInterval(watch);
    await db.storageState.updateMany({ where: { id: "main", leaseBy: j.me }, data: { leaseUntil: new Date() } }).catch(() => {});
  }
}

/** Forgets every wait: the next round starts at once ("Try again now", a new connection). */
export async function tryAgainNow() {
  const j = job();
  j.restMs = 0;
  j.restUntil = 0;
  j.probedAt = 0;
  j.due = 0;
  shared().health = { fails: 0, openUntil: 0, savedAt: 0, down: false };
  await db.storageObject.updateMany({ where: { ...WAITING, attempts: { gt: 0 } }, data: { nextTryAt: new Date(clock.now()), attempts: 0 } });
}

export const jobRest = () => { const j = job(); return j.restUntil > clock.now() ? j.restUntil : null; };
export const hostTestDue = (retryMs: number) => { const j = job(); if (clock.now() < j.due) return false; j.due = clock.now() + retryMs; return true; };

let missed = 0;
/**
 * Asks R2 for one file's headers while the portal reads from it: links go to the portal within seconds when R2 stops
 * answering (the server's copy, or a clear message), and straight to R2 again as soon as it is back.
 */
export async function pulse() {
  const s = await fileState();
  if (s.dbDown || (s.stage !== "R2" && s.stage !== "RETURNING")) return;
  const any = await db.storageObject.findFirst({ where: { state: "COPIED", onR2: true }, select: { key: true } });
  if (!any) return;
  try {
    await (await r2()).head(any.key, 5_000);
    missed = 0;
    if (shared().health.down) job().restUntil = 0; // it is back: the job does not wait any longer either
    r2Ok();
  } catch (e) {
    shared().health.down = true;
    // one lost request in a day of thousands is no outage; two in a row are
    if (++missed >= 2) await r2Failed(plain(e));
  }
}

/** Starts the job in this process: a round every 15 seconds, and one right after a file was written. */
export function startFileJob() {
  const j = job();
  if (j.timer) return;
  const go = () => { void runFileJob(); };
  j.timer = setInterval(() => { go(); void pulse().catch(() => {}); }, 15_000);
  j.timer.unref?.();
  j.soon = setTimeout(go, 3_000);
  shared().kick = (key) => {
    if (key) j.fresh.add(key);
    if (j.soon) clearTimeout(j.soon);
    j.soon = setTimeout(go, 300);
  };
}
