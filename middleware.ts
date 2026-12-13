import { NextResponse, type NextRequest } from "next/server";
import { ipOf, overLimit } from "@/lib/ratelimit";

// AI crawlers and AI assistants' fetchers: they may not read the portal (robots.txt says the same; this enforces it).
// Link previews (WhatsApp, Facebook, Telegram) and ordinary browsers are not on the list.
const AI_BOTS = /GPTBot|ChatGPT-User|OAI-SearchBot|ClaudeBot|Claude-Web|Claude-User|Claude-SearchBot|anthropic-ai|CCBot|PerplexityBot|Perplexity-User|Google-Extended|GoogleOther|Bytespider|Amazonbot|Applebot-Extended|meta-externalagent|meta-externalfetcher|FacebookBot|cohere-ai|cohere-training-data-crawler|Diffbot|YouBot|ImagesiftBot|Omgili|omgilibot|Timpibot|PetalBot|Kangaroo Bot|Webzio|AI2Bot|Ai2Bot-Dolma|DuckAssistBot|MistralAI-User|Scrapy|img2dataset|FirecrawlAgent|Crawl4AI|SemrushBot-OCOB|iaskspider|Brightbot|ICC-Crawler|VelenPublicWebCrawler|Novellum|PanguBot|Sidetrade|TikTokSpider|QualifiedBot/i;
// Script clients: no customer opens a quotation with these.
const SCRIPTS = /^(curl|Wget|python-requests|python-urllib|python-httpx|aiohttp|Go-http-client|okhttp|node-fetch|undici|axios|libwww-perl|Java\/|HTTPie|PostmanRuntime|insomnia)/i;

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

export function middleware(req: NextRequest) {
  const path = req.nextUrl.pathname;
  const ua = req.headers.get("user-agent") ?? "";
  if (AI_BOTS.test(ua)) return deny(403, "Automated access is not allowed.");
  const customer = /^\/(q|p)\/|^\/api\/q\/|^\/quote/.test(path);
  if (customer && (!ua || SCRIPTS.test(ua))) return deny(403, "Please open this link in a web browser.");
  const lim = LIMITS.find(([re]) => re.test(path));
  if (lim && overLimit(`mw:${lim[0].source}:${ipOf(req)}`, lim[1], 60_000)) return deny(429, "Too many requests. Please wait a minute.", 60);

  // Fast gate for internal pages. The session itself is verified on the server
  // (getTeamUser / requireTeamUser) because the signing secret lives in the runtime config.
  const team = path.startsWith("/team");
  const field = path.startsWith("/field");
  if (!team && !field) return NextResponse.next();
  if (field && path.startsWith("/field/login")) return NextResponse.next();
  if (req.cookies.get(field ? "evg_f" : "evg_t")?.value) {
    // ?embed=1: a team page shown inside the Design Studio (the site survey) — without the top menu
    const headers = new Headers(req.headers);
    headers.delete("x-evg-embed"); // never taken from the browser
    if (team && req.nextUrl.searchParams.get("embed") === "1") headers.set("x-evg-embed", "1");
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
  matcher: [
    "/((?!api/|_next/|favicon|cq-|draco/|samples/|robots.txt|sitemap).*)",
    "/api/q/:path*",
    "/api/cq/self-quote",
  ],
};
