import type { MetadataRoute } from "next";

// The portal is not for search engines or AI: quotations and designs are private. AI crawlers are also refused
// by the middleware (robots.txt is only a request).
const AI = [
  "GPTBot", "ChatGPT-User", "OAI-SearchBot", "ClaudeBot", "Claude-Web", "Claude-User", "Claude-SearchBot", "anthropic-ai", "CCBot",
  "PerplexityBot", "Perplexity-User", "Google-Extended", "GoogleOther", "Bytespider", "Amazonbot", "Applebot-Extended",
  "meta-externalagent", "meta-externalfetcher", "FacebookBot", "cohere-ai", "Diffbot", "YouBot", "AI2Bot", "DuckAssistBot", "MistralAI-User",
];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: AI, disallow: "/" },
      { userAgent: "*", disallow: ["/api/", "/q/", "/p/", "/quote", "/team/", "/field/", "/render/", "/sso/", "/setup"] },
    ],
  };
}
