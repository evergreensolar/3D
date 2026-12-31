// The IP shield. Suspicious requests give the address "strikes"; enough strikes within 10 minutes block it for a
// while (1 hour the first time, then 24 hours, then 7 days). An admin can also block or unblock an address by hand,
// and keep a list of addresses that are never blocked (the office, PVERP's servers).
//
// The block list lives in the database and in memory (re-read every 30 seconds), so a check costs nothing per
// request. Everything fails open: if the database cannot be reached, nobody is blocked.
//
// Addresses are counted per internet line (netOf): an IPv4 address, or the /64 of an IPv6 one.
//
// Where the team works (two or more people signed in from the address in the last 30 days) one internet line carries the
// whole office, so many requests and mistyped codes add up quickly there: those two count a tenth, and such a block is
// not kept. Everything else (probes, bots, scripts) counts as anywhere. The limits per account, link and code stay.
//
// Why blocks are temporary: in India many mobile users share one public address (Jio, Airtel …), so an address that
// misbehaved today may be a customer tomorrow.
import net from "node:net";
import { db } from "@/lib/db";
import { ipInList, isCloudflare, isPrivate, netOf } from "@/lib/erp/guard";

export { isPrivate };

export type StrikeKind = "RATE_LIMIT" | "AI_BOT" | "SCRIPT" | "PROBE" | "LOGIN_FAIL";
/** How much each kind of suspicious request counts. 10 within 10 minutes blocks the address. */
export const WEIGHTS: Record<StrikeKind, number> = { RATE_LIMIT: 3, AI_BOT: 4, SCRIPT: 2, PROBE: 10, LOGIN_FAIL: 1 };
export const THRESHOLD = 10;
/** Ordinary use from a shared line can look like these two; at an office they count this much less. */
const SOFT: StrikeKind[] = ["RATE_LIMIT", "LOGIN_FAIL"];
export const OFFICE_FACTOR = 10;
export const OFFICE_PEOPLE = 2;
const OFFICE_DAYS = 30, OFFICE_REFRESH_MS = 5 * 60_000;
const OFFICE_MARK = "office line · ";
const WINDOW_MS = 10 * 60_000;
/** Automatic block lengths: first time, second time, third time onwards (within 30 days). */
export const AUTO_HOURS = [1, 24, 24 * 7];
const REFRESH_MS = 30_000;

interface Block { ip: string; until: number | null; reason: string; source: string; range: boolean }
interface State {
  blocks: Map<string, Block>;
  ranges: Block[];
  allow: string[];
  /** internet line → the team members who signed in from it lately, from the sign-in log */
  team: Map<string, Set<string>>;
  teamAt: number;
  /** the same from sessions in use since the server started: somebody signed in for days writes no new log line */
  seen: Map<string, Set<string>>;
  loadedAt: number;
  loading: Promise<void> | null;
  strikes: Map<string, { score: number; start: number }>;
  logged: Map<string, number>;
  hits: Map<string, number>;
  prunedAt: number;
}
const g = globalThis as unknown as { __evgShield?: State };
const st = (): State => (g.__evgShield ??= {
  blocks: new Map(), ranges: [], allow: [], team: new Map(), teamAt: 0, seen: new Map(), loadedAt: 0, loading: null, strikes: new Map(), logged: new Map(), hits: new Map(), prunedAt: 0,
});

/** A single address or a CIDR range (IPv4 /8–/32, IPv6 /16–/128); returns it tidied, or null. */
export function cleanIpEntry(input: string): string | null {
  const v = input.trim().replace(/^\[|\]$/g, "");
  const [a, bits, extra] = v.split("/");
  if (extra !== undefined) return null;
  const t = net.isIP(a);
  if (!t) return null;
  if (bits === undefined) return a.toLowerCase();
  if (!/^\d+$/.test(bits)) return null;
  const n = Number(bits);
  if (n < (t === 4 ? 8 : 16) || n > (t === 4 ? 32 : 128)) return null;
  return `${a.toLowerCase()}/${n}`;
}

/** Most addresses whose refused requests are written per refresh, and how many writes run at once. */
const HITS_PER_REFRESH = 100;
const HIT_WRITES_AT_ONCE = 2;

async function load(): Promise<void> {
  const s = st();
  try {
    // refused requests since the last read: added to the block's count
    // The busiest addresses first, a few writes at a time, so a flood from many addresses cannot tie up the
    // database every 30 s. The rest stay counted in memory and are written with a later refresh.
    const all = [...s.hits].sort((a, b) => b[1] - a[1]); s.hits.clear();
    const hits = all.slice(0, HITS_PER_REFRESH);
    for (const [ip, n] of all.slice(HITS_PER_REFRESH)) s.hits.set(ip, (s.hits.get(ip) ?? 0) + n);
    const at = new Date();
    for (let i = 0; i < hits.length; i += HIT_WRITES_AT_ONCE) {
      await Promise.all(hits.slice(i, i + HIT_WRITES_AT_ONCE).map(([ip, n]) => db.ipBlock.updateMany({ where: { ip }, data: { hits: { increment: n }, lastHitAt: at } }).catch(() => {})));
    }
    const now = new Date();
    const [blocks, allow, erp] = await Promise.all([
      db.ipBlock.findMany({ where: { OR: [{ until: null }, { until: { gt: now } }] } }),
      db.ipAllow.findMany({ select: { ip: true } }),
      db.erpClient.findMany({ select: { allowedIps: true } }).catch(() => [] as { allowedIps: string | null }[]),
    ]);
    s.blocks = new Map(); s.ranges = [];
    for (const b of blocks) {
      const e: Block = { ip: b.ip, until: b.until ? b.until.getTime() : null, reason: b.reason, source: b.source, range: b.ip.includes("/") };
      if (e.range) s.ranges.push(e); else s.blocks.set(b.ip, e);
    }
    s.allow = [...allow.map((a) => a.ip), ...erp.flatMap((c) => (c.allowedIps ?? "").split(/[\s,;]+/).map((x) => cleanIpEntry(x)).filter((x): x is string => !!x))];
    if (Date.now() - s.teamAt > OFFICE_REFRESH_MS) {
      try { s.team = await teamLines(); s.teamAt = Date.now(); } catch { /* tried again at the next refresh */ }
    }
    s.loadedAt = Date.now();
    if (Date.now() - s.prunedAt > 6 * 3600_000) {
      s.prunedAt = Date.now();
      // the log is kept 90 days; blocks that ran out are kept a month (their history stays in the log)
      await db.securityEvent.deleteMany({ where: { at: { lt: new Date(Date.now() - 90 * 86400_000) } } }).catch(() => {});
      await db.ipBlock.deleteMany({ where: { until: { lt: new Date(Date.now() - 30 * 86400_000) } } }).catch(() => {});
    }
  } catch {
    s.loadedAt = Date.now(); // no database yet (first-run setup) or it is down: block nobody, try again later
  }
}

/** Where the team signed in from (password or PVERP) in the last 30 days: internet line → who. */
async function teamLines(): Promise<Map<string, Set<string>>> {
  const rows = await db.loginLog.groupBy({
    by: ["ip", "userId"],
    where: { ok: true, kind: { in: ["STAFF_PASSWORD", "PVERP_SSO"] }, at: { gt: new Date(Date.now() - OFFICE_DAYS * 86400_000) }, ip: { not: null }, userId: { not: null } },
  });
  const m = new Map<string, Set<string>>();
  for (const r of rows) add(m, r.ip!, r.userId!);
  return m;
}
const add = (m: Map<string, Set<string>>, ip: string, userId: string) => {
  if (isPrivate(ip) || isCloudflare(ip)) return; // a server in between, not a place
  const key = netOf(ip), who = m.get(key);
  if (who) who.add(userId); else m.set(key, new Set([userId]));
};

/** A signed-in team member used the portal from here (the caller has checked the session). */
export function noteTeam(ip: string | null | undefined, userId: string | undefined) {
  if (!ip || !userId) return;
  const s = st();
  if (s.seen.size > 5000) s.seen.clear();
  add(s.seen, ip, userId);
}

const people = (key: string) => {
  const a = st().team.get(key), b = st().seen.get(key);
  return a && b ? new Set([...a, ...b]).size : (a ?? b)?.size ?? 0;
};
/** Two or more of the team are at this address: an office. */
export const isOffice = (ip: string | null | undefined) => !!ip && people(netOf(ip)) >= OFFICE_PEOPLE;
/** The offices found, with how many of the team are there. */
export const offices = () => [...new Set([...st().team.keys(), ...st().seen.keys()])].map((ip) => ({ ip, people: people(ip) })).filter((x) => x.people >= OFFICE_PEOPLE).sort((a, b) => b.people - a.people);

/** An automatic block for ordinary use, put on an address that turned out to be an office: not kept. */
const softBlock = (b: Pick<Block, "source" | "reason">) => b.source === "AUTO" && /^(rate limit|login fail)\b/.test(b.reason);
export const liftedForOffice = (b: { ip: string; source: string; reason: string }) => isOffice(b.ip) && softBlock(b);

/** Makes sure the lists are loaded: waits the first time, refreshes in the background afterwards. */
export async function ready(): Promise<void> {
  const s = st();
  if (Date.now() - s.loadedAt < REFRESH_MS) return;
  if (!s.loading) s.loading = load().finally(() => { st().loading = null; });
  if (!s.loadedAt) await s.loading;
}

/** Never blocked: private addresses, the trusted list and PVERP's listed addresses. */
export function trusted(ip: string): boolean {
  const s = st();
  return isPrivate(ip) || (s.allow.length > 0 && ipInList(ip, s.allow));
}

/** The block that applies to this address now, if any. */
export function blockOf(ip: string | null | undefined): Block | null {
  if (!ip || trusted(ip)) return null;
  const s = st(), now = Date.now();
  const live = (b: Block | undefined) => (b && (b.until == null || b.until > now) ? b : null);
  const exact = live(s.blocks.get(ip));
  if (exact && !liftedForOffice(exact)) return exact;
  for (const r of s.ranges) if (live(r) && ipInList(ip, [r.ip]) && !liftedForOffice(r)) return r;
  return null;
}

/** A request was refused by the block on `ip` (the block's own address or range); written with the next refresh. */
export function refused(ip: string) {
  const s = st();
  s.hits.set(ip, (s.hits.get(ip) ?? 0) + 1);
}

function logEvent(ip: string, kind: string, info: { path?: string | null; ua?: string | null; detail?: string | null } = {}, throttle = true) {
  const s = st(), key = `${ip}|${kind}`, now = Date.now();
  if (throttle && now - (s.logged.get(key) ?? 0) < 60_000) return; // one line a minute per address and kind
  s.logged.set(key, now);
  if (s.logged.size > 20_000) s.logged.clear();
  void db.securityEvent.create({
    data: { ip: ip.slice(0, 64), kind, path: info.path?.slice(0, 500) ?? null, userAgent: info.ua?.slice(0, 500) ?? null, detail: info.detail?.slice(0, 1000) ?? null },
  }).catch(() => {});
}

/**
 * Something suspicious came from this address. Logged; when its strikes reach the limit it is blocked.
 * Returns true when this strike blocked it.
 */
export async function strike(ip: string | null | undefined, kind: StrikeKind, info: { path?: string | null; ua?: string | null; detail?: string | null } = {}): Promise<boolean> {
  if (!ip) return false;
  await ready();
  const s = st(), now = Date.now();
  if (trusted(ip)) return false; // the office, PVERP, the server itself: never counted
  logEvent(ip, kind, info);
  const line = netOf(ip);
  let k = s.strikes.get(line);
  if (!k || now - k.start > WINDOW_MS) { k = { score: 0, start: now }; s.strikes.set(line, k); }
  const office = isOffice(ip) && SOFT.includes(kind);
  k.score += WEIGHTS[kind] / (office ? OFFICE_FACTOR : 1);
  if (s.strikes.size > 50_000) s.strikes.clear();
  if (k.score < THRESHOLD - 1e-9 || blockOf(ip)) return false;
  s.strikes.delete(line);
  await autoBlock(line, `${office ? OFFICE_MARK : ""}${kind.replace("_", " ").toLowerCase()}${info.detail ? ` · ${info.detail}` : ""}${info.path ? ` · ${info.path}` : ""}`.slice(0, 500));
  return true;
}

async function autoBlock(ip: string, why: string) {
  const s = st();
  let before = 0;
  try { before = await db.securityEvent.count({ where: { ip, kind: "AUTO_BLOCK", at: { gt: new Date(Date.now() - 30 * 86400_000) } } }); } catch { /* fail open on the count */ }
  const hours = AUTO_HOURS[Math.min(before, AUTO_HOURS.length - 1)];
  const until = new Date(Date.now() + hours * 3600_000);
  const b: Block = { ip, until: until.getTime(), reason: why, source: "AUTO", range: ip.includes("/") };
  if (b.range) s.ranges = [...s.ranges.filter((r) => r.ip !== ip), b]; else s.blocks.set(ip, b);
  try {
    const cur = await db.ipBlock.findUnique({ where: { ip } });
    if (cur?.source === "MANUAL" && (!cur.until || cur.until > new Date())) return; // a block by hand stays as it is
    await db.ipBlock.upsert({ where: { ip }, create: { ip, reason: why, source: "AUTO", until }, update: { reason: why, source: "AUTO", until, hits: 0, createdAt: new Date(), createdBy: null } });
  } catch { /* the in-memory block still holds for this process */ }
  logEvent(ip, "AUTO_BLOCK", { detail: `${hours < 24 ? `${hours} hour` : `${hours / 24} day`}${hours === 1 || hours === 24 ? "" : "s"} · ${why}` }, false);
}

// ---------------------------------------------------------------- admin actions (checked by the caller)

export async function blockByHand(ip: string, reason: string, hours: number | null, by: string) {
  const until = hours ? new Date(Date.now() + hours * 3600_000) : null;
  await db.ipBlock.upsert({ where: { ip }, create: { ip, reason, source: "MANUAL", until, createdBy: by }, update: { reason, source: "MANUAL", until, createdBy: by, hits: 0, createdAt: new Date() } });
  logEvent(ip, "MANUAL_BLOCK", { detail: `${hours ? `${hours} h` : "until unblocked"} · ${reason} · by ${by}` }, false);
  st().loadedAt = 0; await ready();
}

export async function unblock(ip: string, by: string) {
  await db.ipBlock.deleteMany({ where: { ip } });
  st().blocks.delete(ip); st().strikes.delete(netOf(ip));
  logEvent(ip, "UNBLOCK", { detail: `by ${by}` }, false);
  st().loadedAt = 0; await ready();
}

export async function allowIp(ip: string, note: string | null, by: string) {
  await db.ipAllow.upsert({ where: { ip }, create: { ip, note, createdBy: by }, update: { note, createdBy: by } });
  logEvent(ip, "ALLOW", { detail: `${note ?? ""} · by ${by}` }, false);
  st().loadedAt = 0; await ready();
}

export async function unallowIp(ip: string, by: string) {
  await db.ipAllow.deleteMany({ where: { ip } });
  logEvent(ip, "UNALLOW", { detail: `by ${by}` }, false);
  st().loadedAt = 0; await ready();
}

/** For tests: forget everything in memory. */
export function resetShieldMemory() { g.__evgShield = undefined; }
