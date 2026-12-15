import type { NextConfig } from "next";

// Sites that may show the customer's quotation pages inside a frame (the "get a quote" page on the main website).
// Only https origins; override at build time with EMBED_ORIGINS="https://a.example https://b.example".
const EMBED_ORIGINS = (process.env.EMBED_ORIGINS ?? "https://evergreensolar.co.in https://www.evergreensolar.co.in")
  .split(/[\s,]+/).filter((o) => /^https:\/\/[a-z0-9.-]+$/i.test(o));

const nextConfig: NextConfig = {
  devIndicators: false,
  // The embedded quotation tells only these sites (by postMessage) when it moves to the next step.
  env: { NEXT_PUBLIC_EMBED_ORIGINS: EMBED_ORIGINS.join(" ") },
  // Server-only packages that must not be bundled by webpack.
  serverExternalPackages: ["pdfkit", "playwright-core", "@prisma/client", "@aws-sdk/client-s3"],
  webpack(config) {
    // linkedom (XML parsing for COLLADA in the processing worker) optionally loads the native "canvas" package
    config.resolve.alias = { ...config.resolve.alias, canvas: false };
    return config;
  },
  experimental: {
    serverActions: { bodySizeLimit: "5mb" },
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          // camera/microphone are needed for Jitsi (phase 2) and video approval (phase 3)
          { key: "Permissions-Policy", value: "camera=(self \"https://meet.jit.si\" \"https://8x8.vc\"), microphone=(self \"https://meet.jit.si\" \"https://8x8.vc\"), display-capture=(self \"https://meet.jit.si\" \"https://8x8.vc\"), geolocation=()" },
        ],
      },
      // Site-survey phone app: the engineer's GPS pin needs geolocation on this page only; never in a frame
      {
        source: "/survey-app",
        headers: [
          { key: "Permissions-Policy", value: "camera=(self), microphone=(self), display-capture=(), geolocation=(self)" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
      // Team pages: inside a frame only on the portal itself (the site survey shown inside the Design Studio)
      { source: "/team/:path*", headers: [{ key: "Content-Security-Policy", value: "frame-ancestors 'self'" }, { key: "X-Frame-Options", value: "SAMEORIGIN" }] },
      // Customer quotation pages: inside a frame only on our own main website (the quotation page embedded there),
      // nowhere else; not indexed, not used for AI training.
      ...["/q/:path*", "/quote", "/quote/:path*"].map((source) => ({
        source,
        headers: [
          { key: "Content-Security-Policy", value: `frame-ancestors 'self' ${EMBED_ORIGINS.join(" ")}` },
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive, nosnippet, noimageindex, noai, noimageai" },
        ],
      })),
      {
        source: "/api/q/:path*",
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive, nosnippet, noimageindex, noai, noimageai" },
        ],
      },
    ];
  },
};

export default nextConfig;
