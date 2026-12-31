import { NextResponse, type NextRequest } from "next/server";
import { ipOf, overLimit } from "@/lib/ratelimit";
import { callerIp, netOf } from "@/lib/erp/guard";
import { blockOf, isOffice, isPrivate, noteTeam, ready, refused, strike } from "@/lib/security/shield";
import { TEAM_COOKIE, verifyJwt } from "@/lib/auth/jwt";
import { applyConfig } from "@/lib/config";

// AI crawlers and AI assistants' fetchers: they may not read the portal (robots.txt says the same; this enforces it).
// Link previews (WhatsApp, Facebook, Telegram) and ordinary browsers are not on the list.
const AI_BOTS = /GPTBot|ChatGPT-User|OAI-SearchBot|ClaudeBot|Claude-Web|Claude-User|Claude-SearchBot|anthropic-ai|CCBot|PerplexityBot|Perplexity-User|Google-Extended|GoogleOther|Bytespider|Amazonbot|Applebot-Extended|meta-externalagent|meta-externalfetcher|FacebookBot|cohere-ai|cohere-training-data-crawler|Diffbot|YouBot|ImagesiftBot|Omgili|omgilibot|Timpibot|PetalBot|Kangaroo Bot|Webzio|AI2Bot|Ai2Bot-Dolma|DuckAssistBot|MistralAI-User|Scrapy|img2dataset|FirecrawlAgent|Crawl4AI|SemrushBot-OCOB|iaskspider|Brightbot|ICC-Crawler|VelenPublicWebCrawler|Novellum|PanguBot|Sidetrade|TikTokSpider|QualifiedBot/i;
// Script clients: no customer opens a quotation with these.
const SCRIPTS = /^(curl|Wget|python-requests|python-urllib|python-httpx|aiohttp|Go-http-client|okhttp|node-fetch|undici|axios|libwww-perl|Java\/|HTTPie|PostmanRuntime|insomnia)/i;

// Scanners looking for other software's weak spots (this portal has none of these): one such request blocks.
const PROBE = /^\/(wp-admin|wp-login|wp-content|wp-includes|wp-json|xmlrpc|\.env|\.git|\.svn|\.hg|\.aws|\.ssh|\.vscode|\.idea|\.ds_store|phpmyadmin|pma|myadmin|mysql|adminer|cgi-bin|vendor\/phpunit|server-status|actuator|boaform|hnap1|owa\/|autodiscover|solr|jenkins|manager\/html|telescope|_ignition|debug\/default|console\/|containers\/json|\.well-known\/security\.txt\.php)|\.(php\d?|asp|aspx|jsp|cgi|env|sql|ini|bak|old|swp)$/i;
// A browser run by a program (Playwright, Puppeteer, Selenium …) copying the customer pages.
const HEADLESS = /HeadlessChrome|PhantomJS|Puppeteer|Playwright|Selenium|webdriver/i;

// Requests per address per minute on the public, customer-facing paths.
const LIMITS: [RegExp, number][] = [
  [/^\/api\/q\//, 300],
  [/^\/api\/cq\/self-quote/, 20],
  [/^\/(q|p|d)\//, 60],
  [/^\/quote/, 60],
];

function deny(status: number, text: string, retry?: number) {
  return new NextResponse(text, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...(retry ? { "retry-after": String(retry) } : {}) } });
}

const BLOCKED = "Access from your network has been blocked for a while because of unusual activity.\n"
  + "If you are a customer, please try again later or call Evergreen Solar.\n"
  + "আপনার নেটওয়ার্ক থেকে অস্বাভাবিক কার্যকলাপের জন্য কিছুক্ষণের জন্য প্রবেশ বন্ধ রাখা হয়েছে। পরে আবার চেষ্টা করুন বা Evergreen Solar-কে ফোন করুন।";

/** A signed-in team member (the session is signed, so it cannot be faked): never locked out by a block. */
async function teamMember(req: NextRequest) {
  const c = await verifyJwt<{ typ?: string; sub?: string }>(req.cookies.get(TEAM_COOKIE)?.value);
  return c?.typ === "team" ? c.sub ?? "team" : null;
}

export async function middleware(req: NextRequest) {
  applyConfig();
  const path = req.nextUrl.pathname;
  const ua = req.headers.get("user-agent") ?? "";
  // the address a caller cannot fake (the proxy's own entry); the same one the sign-in log and the PVERP lock use
  const ip = callerIp(req).ip;
  await ready();
  const block = blockOf(ip);
  const team = await teamMember(req);
  if (team) noteTeam(ip, team);
  if (block && !team) { refused(block.ip); return deny(403, `${BLOCKED}\n\nAddress: ${ip}`); }
  const info = { path: `${req.method} ${path}`.slice(0, 300), ua };
  if (!path.startsWith("/api/") && PROBE.test(path)) { await strike(ip, "PROBE", info); return deny(404, "Not found."); }
  if (AI_BOTS.test(ua)) { await strike(ip, "AI_BOT", info); return deny(403, "Automated access is not allowed."); }
  const customer = /^\/(q|p)\/|^\/api\/q\/|^\/quote|^\/api\/cq\//.test(path);
  if (customer && (!ua || SCRIPTS.test(ua))) { await strike(ip, "SCRIPT", info); return deny(403, "Please open this link in a web browser."); }
  // a program-driven browser copying customer pages (the portal's own PDF / render browser runs on the server itself)
  if (customer && HEADLESS.test(ua) && ip && !isPrivate(ip)) { await strike(ip, "SCRIPT", { ...info, detail: "headless browser" }); return deny(403, "Please open this link in a web browser."); }
  const lim = LIMITS.find(([re]) => re.test(path));
  // an office is many people on one line; a signed-in team member has a count apart from the visitors'
  const max = lim ? lim[1] * (team || isOffice(ip) ? 5 : 1) : 0;
  if (lim && overLimit(`mw:${team ? "team:" : ""}${lim[0].source}:${netOf(ipOf(req))}`, max, 60_000)) {
    if (!team) await strike(ip, "RATE_LIMIT", { ...info, detail: `over ${max} a minute` });
    return deny(429, "Too many requests. Please wait a minute.", 60);
  }
  if (path.startsWith("/api/")) return NextResponse.next(); // the customer APIs and file links: checked above, nothing more here

  // Fast gate for internal pages. The session itself is verified on the server
  // (getTeamUser / requireTeamUser) because the signing secret lives in the runtime config.
  const teamPage = path.startsWith("/team");
  const field = path.startsWith("/field");
  if (!teamPage && !field) return NextResponse.next();
  if (field && path.startsWith("/field/login")) return NextResponse.next();
  if (req.cookies.get(field ? "evg_f" : "evg_t")?.value) {
    // ?embed=1: a team page shown inside the Design Studio (the site survey) — without the top menu
    const headers = new Headers(req.headers);
    headers.delete("x-evg-embed"); // never taken from the browser
    if (teamPage && req.nextUrl.searchParams.get("embed") === "1") headers.set("x-evg-embed", "1");
    return NextResponse.next({ request: { headers } });
  }
  const url = req.nextUrl.clone();
  url.pathname = field ? "/field/login" : "/login";
  url.search = `?next=${encodeURIComponent(path)}`;
  return NextResponse.redirect(url);
}

// Pages, plus the small customer APIs. Other APIs check the session themselves — and must NOT pass through
// middleware, because Next.js buffers at most 10 MB of a request body there, which breaks large model uploads.
// (The customer APIs take small JSON bodies; the customer's file uploads under /api/p are not matched.)
export const config = {
  // Node.js (not the edge): the shield reads its block list from the database
  runtime: "nodejs",
  matcher: [
    "/((?!api/|_next/|favicon|cq-|draco/|samples/|robots.txt|sitemap).*)",
    "/api/q/:path*",
    "/api/cq/self-quote",
    // small requests only (no uploads): sign-in codes, file downloads
    "/api/p/:token/otp/:path*",
    "/api/field/otp",
    "/api/files/:path*",
  ],
};
