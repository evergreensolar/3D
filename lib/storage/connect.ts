// "Connect" on Admin → File storage: saves the four values, tests them for real (put, read back, signed link, the same
// link from the admin's browser, delete) and, when all of it works, starts the copy. From there on everything happens
// by itself (job.ts). With the values set on the host the same begins at server start; the browser part cannot run
// then, and the 3D viewer falls back to the portal's own address when the bucket does not let the browser read.
import { randomBytes } from "node:crypto";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { promises as fs } from "node:fs";
import path from "node:path";
import { diskStorage } from "./index";
import { explainR2 } from "./errors";
import { connectionInput, connectionFor, hostConnection, hostConnectionProblem, parseAccount, publicConnection, saveConnection, savedConnection, targetOf, type R2Connection } from "./r2-settings";
import { cleanupDue, hostTestDue, jobRest, returnNeeds, runFileJob, startFileJob, TEST_PREFIX, tryAgainNow } from "./job";
import { addNotice, clock, fileState, forgetClient, logFile, newClient, shared, updateFileState, type StateData, type TestStep } from "./state";

const LABEL: Record<string, string> = {
  put: "Save a test file in the bucket", get: "Read it back", link: "Open it with a signed link", browser: "Open that link from this browser", delete: "Delete the test file",
};
const TEST_MS = 10 * 60_000;

/** What the bucket's owner pastes under R2 → bucket → Settings → CORS policy. */
export function corsJson(origins: (string | null | undefined)[]) {
  return JSON.stringify([{ AllowedOrigins: [...new Set(origins.filter(Boolean))], AllowedMethods: ["GET", "HEAD"], AllowedHeaders: ["Range"], MaxAgeSeconds: 3600 }], null, 2);
}

const TELL = {
  token: "Ask the bucket's owner for an R2 API token with \"Object Read & Write\" for this bucket, and enter both of its keys again.",
  bucket: "Ask the bucket's owner for the exact bucket name and the account ID it is in.",
  wait: "Wait a few minutes and press Connect again. If it stays like this, tell the bucket's owner.",
};
function tellFor(e: unknown) {
  const t = explainR2(e);
  return /bucket does not exist|account/i.test(t) ? TELL.bucket : /token|Access Key/i.test(t) ? TELL.token : TELL.wait;
}

/** The server's part of the test. The test file stays for the browser's part when `keep` is set and everything worked. */
async function serverTest(c: Omit<R2Connection, "source">, keep: boolean): Promise<{ ok: boolean; steps: TestStep[]; key: string; link: string | null; text: string }> {
  const s3 = newClient(c);
  const key = `${TEST_PREFIX}${randomBytes(9).toString("hex")}.txt`, text = `Evergreen storage test ${randomBytes(12).toString("hex")}`;
  const steps: TestStep[] = [];
  let ok = true, link: string | null = null;
  const step = async (id: string, run: () => Promise<void>) => {
    if (!ok) { steps.push({ id, label: LABEL[id], ok: null, detail: "Not tried" }); return; }
    try { await run(); steps.push({ id, label: LABEL[id], ok: true }); }
    catch (e) { ok = false; steps.push({ id, label: LABEL[id], ok: false, detail: explainR2(e), tell: tellFor(e) }); }
  };
  await step("put", () => s3.put(key, Buffer.from(text), { contentType: "text/plain" }));
  const stored = ok;
  await step("get", async () => { if ((await s3.get(key)).toString() !== text) throw new Error("It came back changed"); });
  await step("link", async () => {
    link = await s3.getUrl(key, { expiresInSec: 900 });
    const r = await fetch(link, { signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw Object.assign(new Error(`The link was refused (HTTP ${r.status})`), { $metadata: { httpStatusCode: r.status } });
    if ((await r.text()) !== text) throw new Error("The link gave something else");
  });
  if (stored && (!ok || !keep)) {
    try { await s3.delete(key); if (ok) steps.push({ id: "delete", label: LABEL.delete, ok: true }); }
    catch (e) { ok = false; steps.push({ id: "delete", label: LABEL.delete, ok: false, detail: explainR2(e), tell: TELL.token }); }
  }
  s3.close();
  return { ok, steps, key, link, text };
}

/** The copy begins: every file on the disk goes to R2, whatever an earlier try had noted about another bucket. */
async function startCopy(target: string, by: string) {
  const before = await fileState(true);
  if (before.data.target !== target) await db.storageObject.updateMany({ where: { state: { not: "DELETING" } }, data: { state: "PENDING", onR2: false, localDeletedAt: null, attempts: 0, lastError: null, nextTryAt: new Date() } });
  // tombstones of another bucket mean nothing in this one
  if (before.data.target !== target) await db.storageObject.deleteMany({ where: { state: "DELETING" } });
  await updateFileState((s) => (s.stage === "LOCAL" ? { stage: "COPYING", data: { target, hold: false, paused: false, startedAt: new Date(clock.now()).toISOString(), scan: null, problem: null, cleanup: "WAIT", switchedAt: null, lastErrorAt: null, lastError: null } } : null));
  forgetClient();
  await logFile("SWITCH", "", { note: `Copy to R2 started (${by})` });
  startFileJob();
  await tryAgainNow();
  shared().kick?.();
}

export type ConnectResult = { ok: false; error: string } | { ok: true; steps: TestStep[]; passed: boolean; test?: { id: string; link: string; text: string } };

// two admins pressing Connect at once: one after the other, so the values that are saved are the ones that were tested
let line: Promise<unknown> = Promise.resolve();
function inLine<T>(run: () => Promise<T>): Promise<T> {
  const mine = line.catch(() => {}).then(run);
  line = mine.catch(() => {});
  return mine;
}

/** The button "Connect": saves and tests. The browser then opens the link and calls finishConnect. */
export const connect = (raw: unknown, by: string) => inLine(() => doConnect(raw, by));
async function doConnect(raw: unknown, by: string): Promise<ConnectResult> {
  if ((process.env.STORAGE_DRIVER || "local") !== "local") return { ok: false, error: "STORAGE_DRIVER is set on the server itself; remove it from the host's environment to use this page." };
  const host = hostConnection();
  let c: Omit<R2Connection, "source">;
  if (host) c = host;
  else {
    const p = connectionInput.safeParse(raw);
    if (!p.success) return { ok: false, error: p.error.issues[0]?.message ?? "Please check the four fields" };
    const a = parseAccount(p.data.account);
    if (!a) return { ok: false, error: "Account: enter the account ID (32 letters and digits) or the address ending in .r2.cloudflarestorage.com" };
    if (a.bucket && a.bucket !== p.data.bucket) return { ok: false, error: `The address ends in the bucket "${a.bucket.slice(0, 63)}", but the bucket field says "${p.data.bucket}".` };
    const old = await savedConnection();
    // a kept secret only goes to the account it was entered for
    const same = old?.endpoint === a.endpoint;
    const accessKeyId = p.data.accessKeyId || (same ? old!.accessKeyId : ""), secretAccessKey = p.data.secretAccessKey || (same && (!p.data.accessKeyId || p.data.accessKeyId === old!.accessKeyId) ? old!.secretAccessKey : "");
    if (!accessKeyId || !secretAccessKey) return { ok: false, error: `Enter the ${!accessKeyId ? "Access Key ID" : "Secret Access Key"}.` };
    c = { endpoint: a.endpoint, bucket: p.data.bucket, accessKeyId, secretAccessKey };
  }
  const s = await fileState(true);
  const inUse = s.stage !== "LOCAL";
  if (inUse && s.data.target !== targetOf(c)) return { ok: false, error: `The files are ${s.stage === "COPYING" ? "being copied to" : "in"} another bucket (${s.data.target?.split("|")[1]}). Press "Back to this server's disk" first, then connect the new bucket.` };
  // the file of a test somebody else has just begun, or whose page was closed, does not stay behind
  if (s.data.test?.key) await dropTestFile(s.data.test.key);
  const t = await serverTest(c, true);
  // at first the values are kept even when the test fails, so the admin only presses the button again; while files are
  // on R2, keys that do not work never replace the ones that do
  if (!host && (t.ok || !inUse)) { await saveConnection(c, by); forgetClient(); }
  const at = new Date(clock.now()).toISOString(), id = randomBytes(12).toString("hex");
  await updateFileState(() => ({ data: { test: { id, at, key: t.ok ? t.key : null, ok: t.ok ? null : false, browser: t.ok ? "waiting" : "not run", steps: t.steps } } }));
  return { ok: true, steps: t.steps, passed: t.ok, ...(t.ok ? { test: { id, link: t.link!, text: t.text } } : {}) };
}

type FinishResult = { ok: false; error: string } | { ok: true; steps: TestStep[]; passed: boolean; started: boolean };
/** The browser's answer: could it read the link (as the 3D viewer does)? With everything right, the copy starts. */
export const finishConnect = (id: string, seen: { read: boolean; error?: string }, by: string, origin: string | null) => inLine(() => doFinish(id, seen, by, origin));
async function doFinish(id: string, seen: { read: boolean; error?: string }, by: string, origin: string | null): Promise<FinishResult> {
  const before = await fileState(true), t = before.data.test;
  if (!t || t.id !== id || !t.key || t.browser !== "waiting" || clock.now() - Date.parse(t.at) > TEST_MS) return { ok: false, error: "This test is too old. Press Connect again." };
  const c = hostConnection() ?? (await savedConnection());
  if (!c) return { ok: false, error: "The settings are gone. Enter them again." };
  if (before.stage !== "LOCAL" && before.data.target !== targetOf(c)) return { ok: false, error: "The files are in another bucket now. Press Connect again." };
  const steps: TestStep[] = [...t.steps, seen.read ? { id: "browser", label: LABEL.browser, ok: true } : {
    id: "browser", label: LABEL.browser, ok: false,
    detail: `The browser was not allowed to read the file${seen.error ? ` (${seen.error.slice(0, 120)})` : ""}. The bucket's CORS setting is missing or is for another website.`,
    tell: `Ask the bucket's owner to open R2 → the bucket → Settings → CORS policy and paste exactly this:\n${corsJson([env.appUrl, origin])}`,
  }];
  let passed = seen.read;
  const s3 = newClient(c);
  try { await s3.delete(t.key); steps.push({ id: "delete", label: LABEL.delete, ok: true }); }
  catch (e) { passed = false; steps.push({ id: "delete", label: LABEL.delete, ok: false, detail: explainR2(e), tell: TELL.token }); }
  finally { s3.close(); }
  const s = await updateFileState((x) => ({ data: { test: { ...t, key: null, ok: passed, browser: seen.read ? "ok" : "failed", steps } } }));
  if (!passed) return { ok: true, steps, passed, started: false };
  if (s.stage === "LOCAL") await startCopy(targetOf(c), by);
  else {
    // new keys for the same bucket, or the way back given up: go on with R2
    await updateFileState((x) => ({ ...(x.stage === "RETURNING" ? { stage: "R2" as const } : {}), data: { hold: false, paused: false, problem: null, ...(x.stage === "RETURNING" ? { since: new Date(clock.now()).toISOString(), switchedAt: new Date(clock.now()).toISOString() } : {}) } }));
    startFileJob();
    await tryAgainNow();
    shared().kick?.();
  }
  return { ok: true, steps, passed, started: true };
}

async function dropTestFile(key: string) {
  const c = hostConnection() ?? (await savedConnection());
  if (c) { const s3 = newClient(c); await s3.delete(key).catch(() => {}); s3.close(); }
}

/** A test file whose browser part never came is not left in the bucket. */
export async function dropOldTest() {
  const s = await fileState();
  const old = s.data.test;
  if (old?.key && clock.now() - Date.parse(old.at) > TEST_MS) {
    await dropTestFile(old.key);
    await updateFileState((x) => (x.data.test?.id === old.id ? { data: { test: { ...old, key: null, ok: false, browser: "not run" } } } : null));
  }
}

/** At server start (and from time to time) with the four values set on the host: test, then start without anybody. */
export async function startFromHost() {
  const s = await fileState();
  const c = hostConnection();
  if (!c || s.stage !== "LOCAL" || s.data.hold || s.data.paused || !hostTestDue(15 * 60_000)) return;
  const t = await serverTest(c, false);
  const at = new Date(clock.now()).toISOString();
  await updateFileState((x) => ({ data: {
    test: { id: randomBytes(12).toString("hex"), at, key: null, ok: t.ok, browser: "not run", steps: t.steps },
    ...(t.ok ? {} : { problem: { since: x.data.problem?.since ?? at, text: t.steps.find((y) => y.ok === false)?.detail ?? "The test failed", told: true }, ...(x.data.problem ? {} : addNotice(x.data, "Cloudflare R2 is not connected yet", "The values set on the host do not work. Files stay on this server's disk.")) }),
  } }));
  if (t.ok) await startCopy(targetOf(c), "values set on the host");
}

export const ACTIONS = ["pause", "retry", "back", "cleanNow", "keepCopies"] as const;
export type FileAction = (typeof ACTIONS)[number];

/** The small controls of the page. */
export async function fileAction(a: FileAction, by: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const s = await fileState(true);
  if (a === "pause") {
    if (s.stage === "LOCAL") return { ok: false, error: "Nothing is running" };
    await updateFileState(() => ({ data: { paused: true } }));
  } else if (a === "retry") {
    await updateFileState(() => ({ data: { paused: false, problem: null } }));
    startFileJob();
    await tryAgainNow();
    shared().kick?.();
  } else if (a === "back") {
    if (s.stage === "LOCAL") return { ok: false, error: "The files are already read from this server's disk" };
    if (s.stage === "R2" || s.stage === "RETURNING") {
      const n = await returnNeeds();
      if (!n.fits) return { ok: false, error: `There is not enough free space on the server: ${mb(n.need)} have to come back, ${mb(n.free ?? 0)} are free. Nothing was changed.` };
    }
    const now = new Date(clock.now()).toISOString();
    // a test another admin has open does not switch R2 on again behind this one's back
    const test = (d: StateData) => (d.test?.browser === "waiting" ? { test: { ...d.test, browser: "not run" as const } } : {});
    await updateFileState((x) => (x.stage === "COPYING"
      // while copying, everything still is on the disk: nothing has to come back
      ? { stage: "LOCAL", data: { hold: true, paused: false, problem: null, since: now, startedAt: null, ...test(x.data) } }
      : x.stage === "LOCAL" ? null : { stage: "RETURNING", data: { hold: true, paused: false, problem: null, startedAt: now, ...test(x.data) } }));
    startFileJob();
    await tryAgainNow();
    shared().kick?.();
  } else if (a === "cleanNow") {
    if (s.stage !== "R2") return { ok: false, error: "The files are not read from R2 yet" };
    await updateFileState(() => ({ data: { cleanup: "NOW", paused: false } }));
    startFileJob();
    shared().kick?.();
  } else {
    if (s.stage === "LOCAL" || s.stage === "RETURNING") return { ok: false, error: "There is nothing to keep back" };
    await updateFileState((x) => ({ data: { cleanup: x.data.cleanup === "KEEP" ? "WAIT" : "KEEP" } }));
  }
  console.log(`[files] ${a} by ${by}`);
  return { ok: true };
}

const mb = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.max(n ? 0.1 : 0, n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`);

// how much is on the disk while nothing is connected: counted in the background, at most every 10 minutes
const u = globalThis as unknown as { __evgDiskUse?: { at: number; files: number; bytes: number; busy: boolean } };
function diskUse() {
  const c = (u.__evgDiskUse ??= { at: 0, files: 0, bytes: 0, busy: false });
  if (!c.busy && Date.now() - c.at > 10 * 60_000) {
    c.busy = true;
    void (async () => {
      let files = 0, bytes = 0, n = 0;
      const root = diskStorage().folder;
      const go = async (d: string): Promise<void> => {
        for (const e of await fs.readdir(d, { withFileTypes: true }).catch(() => [])) {
          if (e.isDirectory()) await go(path.join(d, e.name));
          else if (e.isFile() && !e.name.endsWith(".meta.json") && !e.name.endsWith(".part")) {
            const st = await fs.lstat(path.join(d, e.name)).catch(() => null);
            if (st) { files++; bytes += st.size; }
            if (++n % 200 === 0) await new Promise((r) => setTimeout(r, 5));
          }
        }
      };
      await go(root);
      Object.assign(c, { at: Date.now(), files, bytes });
    })().catch(() => {}).finally(() => { c.busy = false; });
  }
  return c.at ? { files: c.files, bytes: c.bytes } : null;
}

export type FilesView = Awaited<ReturnType<typeof filesView>>;
/** Everything the page shows (no keys: only their last 4 characters). */
export async function filesView(origin: string | null) {
  const s = await fileState(true);
  const d: StateData = s.data;
  const host = hostConnection();
  const [conn, groups, failed, failing, gone, there, needs, log] = await Promise.all([
    publicConnection(),
    db.storageObject.groupBy({ by: ["state"], _count: { _all: true }, _sum: { size: true } }),
    db.storageObject.findMany({ where: { state: { in: ["PENDING", "DELETING", "WRITING", "COPIED", "MISSING"] }, lastError: { not: null } }, orderBy: { updatedAt: "desc" }, take: 20, select: { key: true, lastError: true, attempts: true, nextTryAt: true, state: true, size: true } }),
    db.storageObject.count({ where: { state: { in: ["PENDING", "DELETING", "WRITING"] }, attempts: { gt: 0 } } }),
    db.storageObject.aggregate({ where: { localDeletedAt: { not: null }, onR2: true }, _count: { _all: true }, _sum: { size: true } }),
    db.storageObject.aggregate({ where: { onR2: true }, _count: { _all: true }, _sum: { size: true } }),
    s.stage === "R2" || s.stage === "RETURNING" ? returnNeeds() : null,
    db.storageLog.findMany({ where: { action: { in: ["MISMATCH", "ERROR"] } }, orderBy: { at: "desc" }, take: 10, select: { at: true, key: true, note: true } }),
  ]);
  const of = (st: string) => { const x = groups.find((y) => y.state === st); return { files: x?._count._all ?? 0, bytes: x?._sum.size ?? 0 }; };
  const copied = of("COPIED"), waiting = ["PENDING", "WRITING"].map(of).reduce((a, b) => ({ files: a.files + b.files, bytes: a.bytes + b.bytes }));
  const use = s.stage === "LOCAL" ? diskUse() : { files: copied.files + waiting.files, bytes: copied.bytes + waiting.bytes };
  const due = s.stage === "R2" ? cleanupDue(d) : null;
  const day = new Date().toISOString().slice(0, 10), det = shared().detours;
  return {
    stage: s.stage, since: d.since, paused: !!d.paused, hold: !!d.hold, startedAt: d.startedAt ?? null,
    otherDriver: (process.env.STORAGE_DRIVER || "local") !== "local" ? process.env.STORAGE_DRIVER! : null,
    conn, hostProblem: hostConnectionProblem(),
    // the files are in a bucket the settings (host or saved) no longer belong to
    wrongBucket: s.stage !== "LOCAL" && !(await connectionFor(d.target)) ? (d.target?.split("|")[1] ?? null) : null,
    test: d.test ? { at: d.test.at, ok: d.test.ok, browser: d.test.browser, steps: d.test.steps } : null,
    copied, waiting, failing, scanned: !!d.scan, total: { files: copied.files + waiting.files, bytes: copied.bytes + waiting.bytes },
    failed: failed.map((f) => ({ key: f.key, why: f.lastError!, tries: f.attempts, next: f.attempts ? f.nextTryAt.toISOString() : null, missing: f.state === "MISSING", size: f.size })),
    problem: d.problem ? { since: d.problem.since, text: d.problem.text } : null,
    nextTry: jobRest() ? new Date(jobRest()!).toISOString() : null,
    use, onR2: { files: there._count._all, bytes: there._sum.size ?? 0 },
    cleanup: { mode: d.cleanup ?? "WAIT", due: due === null ? null : new Date(Math.max(due, 0)).toISOString(), started: d.cleanupStartedAt ?? null, done: d.cleanedAt ?? null, files: gone._count._all, bytes: gone._sum.size ?? 0, lastError: d.lastError ?? null, lastErrorAt: d.lastErrorAt ?? null },
    back: needs, unknown: d.scan ? { n: d.scan.unknown, sample: d.scan.sample.slice(0, 20) } : null,
    log: log.map((l) => ({ at: l.at.toISOString(), key: l.key, note: l.note ?? "" })),
    detours: det.day === day ? det.n : 0,
    cors: corsJson([env.appUrl, origin]), fromHost: !!host,
  };
}

/** For the tests, and after a start: one full round now. */
export { runFileJob };
