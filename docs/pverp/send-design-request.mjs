// PVERP -> Evergreen Design Portal: ask for a design against a site survey, then track it by its design id.
// Node 18+ (built-in fetch), no packages. Usage: node send-design-request.mjs sample-design-request.json
// EVG_API_KEY and EVG_SIGNING_SECRET come from Design requests -> ERP connection in the portal (server side only).
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";

const BASE_URL = process.env.EVG_PORTAL_URL || "https://design.evergreensolar.co.in/api/erp/v1";
const API_KEY = process.env.EVG_API_KEY;
const SECRET = process.env.EVG_SIGNING_SECRET;

/** Signed call to the portal. `body` is the exact JSON text that is sent ("" for GET). */
async function portalCall(method, path, body = "") {
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = "sha256=" + createHmac("sha256", SECRET).update(`${ts}.${body}`).digest("hex");
  const res = await fetch(BASE_URL + path, {
    method,
    headers: { Authorization: `Bearer ${API_KEY}`, "X-Timestamp": ts, "X-Signature": sig, Accept: "application/json", ...(method === "POST" ? { "Content-Type": "application/json" } : {}) },
    body: method === "POST" ? body : undefined, // send exactly the text that was signed
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

const request = JSON.parse(readFileSync(process.argv[2] || "sample-design-request.json", "utf8"));
const body = JSON.stringify(request);

// 1. Ask for the design. On a network error or 5xx, send the same body again (safe: one design per erpSurveyId).
let r;
for (let attempt = 1; attempt <= 4; attempt++) {
  r = await portalCall("POST", "/design-requests", body).catch((e) => ({ status: 0, body: { error: String(e) } }));
  if (r.status !== 0 && r.status < 500) break;
  await new Promise((ok) => setTimeout(ok, 2 ** attempt * 1000));
}
console.log(`POST /design-requests -> HTTP ${r.status}\n${JSON.stringify(r.body, null, 2)}`);
if (r.status !== 202 && r.status !== 200) process.exit(1); // 400: fix body.errors; 401: key, secret or clock

const designId = r.body.designId; // store this against the survey in PVERP

// 2. Track it.
const s = await portalCall("GET", `/design-requests/${encodeURIComponent(designId)}`);
console.log(`GET /design-requests/${designId} -> HTTP ${s.status}: ${s.body?.status} (with ${s.body?.currentOwner?.role})`);
