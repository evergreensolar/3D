# 3D quotation — API

All bodies are JSON, validated with zod; unknown fields are ignored. **No endpoint accepts a price**: the
server prices the `selection` itself. Errors are `{ "error": "…", "code"?: "…" }` with a matching HTTP status.

## Selection (the only thing a client sends)

```jsonc
{
  "requestedKw": 3,                 // required; the system is sized from this
  "panelCount": 6,                  // optional; default = auto from kW and the chosen panel
  "floors": 1,                      // floors above ground (1 = G+1); default = the package's included floors
  "extraCableM": 0,                 // optional extra cable run
  "roofType": "RCC",                // RCC | TIN_SHED | ASBESTOS | OTHER
  "phase": 1,                       // 1 | 3 (supply)
  "roofAreaM2": 40,                 // optional, for the roof-area warning
  "choices": { "panels": "premier620", "structure": "highrise" },   // slotKey → optionKey
  "structureTiers": null,           // optional: prefer the single-tier (1) or two-tier (2) design of the band
  "inverterMode": "AUTO",           // AUTO (sized from DC kWp) | MANUAL (keep choices.inverter)
  "packageKey": null,               // a FIXED_KIT package key, or null for the configurable tiers
  "answers": { "roofType": "RCC" }, // guided-assistant answers (optional); rq_panels/rq_inverter/rq_structure = required questions answered
  "laExtensionM": null,             // STAFF ONLY: total LA mast extension for the site, m (rounded up to whole extenders)
  "laNote": null                    // STAFF ONLY: where the mast goes / site detail (≤ 300 chars)
}
```

Unknown option keys, locked slots and incompatible options are reset to the package default with a warning
(`OPTION_RESET`, `KIT_LOCKED`) — never priced lower.

The **priced result** (`result`) returned by price/save contains: `packageKey`, `kwTier`, `dcKwp`,
`panelCount`, `panelWp`, `floors`, `cableM`, `choices`, `inverter` (pick, DC/AC ratio, auto?), `basePrice`,
`lines[]` (slotKey, optionKey, baselineOptionKey, amount, `parts[]` = quantity × rate breakdown),
`extraPanels`, `discount`, `total`, `tax` (gstPct, inclusive, exclusive, gst), `optionStatus`
(slot → option → AVAILABLE | RECOMMENDED | NOT_NEEDED | INCOMPATIBLE | HIDDEN), `warnings[]`, `valid`,
and `structure` (null for structures priced per panel): `{ designKey, optionKey, minPanels, maxPanels, tiers,
cost, spare, nextBandFrom, alternatives[] }` — the design used for the panel count; and `offers[]`:
`{ key, gift, note, emoji, minTotal, unlocked, shortBy, missing[], erpCode }`; and `la`:
`{ neededM, units, unitM, metres, rate, amount, mandatory, override, note }` (LA extender).
`laExtensionM` / `laNote` sent through the customer link are ignored: the server keeps the staff's values.
`finance` adds subsidy, net, monthly units/savings, payback and EMI.

**Battery** (only when the catalogue has the `battery` slot and a real battery is chosen; an on-grid result keeps
its shape): `choices.battery` is a battery option key, or `"none"` (the default of every package). A battery
needs an inverter that can charge it, so the server moves the inverter to a hybrid one of the same brand when it
has one (warning `BATTERY_NEEDS_HYBRID`, info); with no such inverter the battery goes back to `"none"` (warning
`NO_HYBRID_INVERTER`). Options waiting for an admin's price (`spec.awaitingPrice`) are `HIDDEN` in `optionStatus`
and can never be chosen. The result then carries
`battery`: `{ optionKey, kwh, usableKwh, chem, backupHrsAt1kW, warrantyYears?, replaceYear, amount }` (amount = the
battery's price line, as the catalogue stores prices), and `finance.battery`:
`{ kwh, usableKwh, backupHrsAt1kW, cost, pvNet, replaceYear, replaceYears[], replaceCost, outageHoursPerDay,
backupUnitsYear, backupValueYear }` — the payback is worked out on the solar part (`pvNet` = net − battery cost),
the replacement comes off the running total in the year it is due, and `backupValueYear` is null unless an admin
set `savings.backupValuePerKwh` (Settings). `outageHoursPerDay` comes from `savings.outageHoursPerDay` (default 1.5).

## Staff API (session cookie, same-origin)

Requires a signed-in team user whose role is in `enabledRoles`; quote endpoints also require access to the
quote (owner, or ADMIN / DESIGN_HEAD). `POST` requests must come from the portal's own origin (CSRF).

| Method & path | Body | Response |
|---|---|---|
| `POST /api/cq/quotes` | `customerName`, `customerMobile`, optional `customerSalutation`, `customerEmail`, `address`, `erpInquiryId`, `erpCustomerId`, `language` (`bn`/`en`), `requestedKw` **or** `answers`, `packageKey` | `{ id, code }` |
| `POST /api/cq/quotes/:id/price` | `{ selection, discount? }` | `{ result, finance, selection }` (nothing stored) |
| `POST /api/cq/quotes/:id/save` | `{ selection, discount?: { amount, reason }, note? }` — a staff save always sets the discount (omit/null = none) | `{ ok, versionNo, unchanged, priced }` |
| `POST /api/cq/quotes/:id/finalize` | — | `{ ok, versionNo }` · 409 `LOCKED` if already final |
| `POST /api/cq/quotes/:id/share` | `{ regenerate?: bool, send?: ["WHATSAPP","SMS","EMAIL"] }` | `{ link, qr (PNG data URL), whatsappText, whatsappUrl }` |
| `POST /api/cq/quotes/:id/revoke` | — | `{ ok }` |
| `POST /api/cq/quotes/:id/access-code` | — (only if `accessCodeEnabled`) | `{ code }` shown once |
| `POST /api/cq/quotes/:id/cancel` | `{ reason }` | `{ ok }` |
| `POST /api/cq/quotes/:id/site-info` | `{ floors, roofAreaM2, shadowFreeAreaM2, inverterLocation, notes }` | `{ ok }` |
| `POST /api/cq/quotes/:id/convert` | `{ address, latitude, longitude }` (FINALIZED only) | `{ projectId, projectCode }` |
| `GET /api/cq/quotes/:id/pdf[?v=N]` | — | `application/pdf` (current or version N) |

Discounts above the role's `discountLimitPct` return 403 `DISCOUNT_LIMIT`.

### Admin (roles in `priceEditorRoles`)

| Method & path | Notes |
|---|---|
| `GET /api/cq/admin/{packages\|slots\|options\|rules\|brands}` | `{ items }`. Structure designs are rules of type `STRUCTURE_DESIGN` (`data`: optionKey, minPanels, maxPanels, tiers, cost, name, layout, files) |
| `POST /api/cq/admin/{entity}` | Upsert one row (by key). Returns `{ ok, warning? }` — the warning appears if a package no longer prices |
| `DELETE /api/cq/admin/{entity}?key=…[&slotKey=…\|&type=…]` | Deactivates (never deletes) |
| `GET/POST /api/cq/admin/settings` | Whole settings object (validated) |
| `POST /api/cq/admin/library-sync` | Editor only. Replaces the panel and inverter options with the Design Portal Library (kit items kept, prices kept, new ones flagged `pricePlaceholder`). Returns `{ ok, panels, inverters, removed, placeholders, newBrands }` |
| `GET /api/cq/admin/{packages\|options}?format=csv` | CSV export (UTF-8 with BOM, opens in Excel) |
| `POST /api/cq/admin/{packages\|options}?format=csv` | CSV import, body = the CSV text. `{ ok, saved, errors[] }` |
| `POST /api/cq/structure-files?design=…&name=…` | Attach a file to a structure design; raw body (`application/octet-stream`), ≤ 25 MB |
| `DELETE /api/cq/structure-files?design=…&key=…` | Remove a file |
| `GET /api/cq/structure-files?design=…&key=…` | Download (any staff member with the module; not customers) |

## Customer API (link token + OTP cookie)

`:token` is the opaque link token. Unknown, revoked and expired tokens return 404.

| Method & path | Body | Notes |
|---|---|---|
| `POST /api/q/:token/otp` | `{ mobile, channel: "SMS"\|"WHATSAPP" }` | Mobile must match the quote. The code goes on WhatsApp (and email), never by SMS, whichever `channel` is sent. 45 s cooldown, 6 per hour. `COOLDOWN` / `RATE` / `LOCKED` → 429 |
| `POST /api/q/:token/verify` | `{ mobile, code }` | Sets an HttpOnly cookie for this quote (30 days). 5 tries per code; 3 failed codes lock the quote for 30 min |
| `POST /api/q/:token/access-code` | `{ mobile, code }` | Optional alternative to OTP |
| `POST /api/q/:token/price` | `{ selection }` | Any staff discount already on the quote is kept |
| `POST /api/q/:token/save` | `{ selection }` | New version, status `CUSTOMER_EDITED` |
| `POST /api/q/:token/finalize` | — | Server recompute → immutable final version → `FINALIZED`; notifies customer, salesperson, ERP |
| `GET /api/q/:token/pdf` | — | Needs the cookie |

## ERP API

Same authentication as the survey API ([../erp-api.md](../erp-api.md)): `Authorization: Bearer <api key>`
plus `X-Timestamp` and `X-Signature: sha256=<hex HMAC-SHA256(signingSecret, timestamp + "." + rawBody)>`.

### `POST /api/erp/v1/quotes` — create a 3D quotation for an inquiry

```json
{
  "erpInquiryId": "INQ-2026-0412",
  "erpCustomerId": "CUST-991",
  "customer": { "salutation": "MR", "name": "Sourav Mondal", "mobile": "9830000001", "email": null, "address": "…" },
  "salesperson": { "erpUserId": "E-117" },
  "requestedKw": 3,
  "packageKey": null,
  "language": "bn",
  "subsidyScheme": "PM_SURYA_GHAR",
  "share": { "send": ["WHATSAPP"] },
  "forceNew": false
}
```

Idempotent per ERP client + `erpInquiryId`: an open (not cancelled/expired) quote for the inquiry is
returned with **200** (no new link is sent; `customerLink` is null — share it from the staff page); a new
one gives **201**. `forceNew: true` always creates. `subsidyScheme` is optional: `"PM_SURYA_GHAR"` (price after
the PM Surya Ghar subsidy) or `"NONE"` (no subsidy); left out, the quote follows the subsidy setting. The owner is the portal
user with that `erpUserId`, else that `email`, else the first admin.

```json
{ "portalQuoteId": "cm…", "quoteCode": "EQ-2026-0012", "status": "SHARED", "erpInquiryId": "INQ-2026-0412",
  "version": { "number": 1, "dcKwp": 3.3, "totalInclGst": 175000 }, "validUntil": "…", "finalizedAt": null,
  "createdAt": "…", "staffUrl": "/team/quotes/cm…", "customerLink": "https://…/q/…", "whatsappText": "…" }
```

### `GET /api/erp/v1/quotes?erpInquiryId=…`

`{ "quotes": [ …same shape, newest first… ] }` — only quotes created by the calling ERP client.

### Webhooks: `quote.finalized`, `quote.converted`, `quote.cancelled`

`POST` to the ERP client's `webhookUrl`, signed with its signing secret (`X-Timestamp`, `X-Signature`).
Answer 2xx to acknowledge; anything else is retried with backoff. `eventId` is unique per delivery (dedupe on it).

Example (numbers illustrative, seeded prices):

```jsonc
{
  "event": "quote.finalized", "eventId": "uuid", "sentAt": "2026-12-07T10:00:00+05:30",
  "erpInquiryId": "INQ-2026-0412", "erpCustomerId": "CUST-991", "portalQuoteId": "cm…", "quoteCode": "EQ-2026-0012",
  "status": "FINALIZED",
  "salesperson": { "name": "…", "erpUserId": "E-117" },
  "customer": { "name": "…", "mobile": "+919830000001", "email": null, "address": "…" },
  "siteInfo": { "floors": 2, "roofAreaM2": 60, "notes": "…" },
  "version": {
    "number": 3, "finalizedAt": "…", "packageKey": "std-3kw", "packageType": "CONFIGURABLE",
    "dcKwp": 3.1, "kwTier": 3, "panelCount": 5, "panelWp": 620, "floors": 1, "cableM": 30,
    "structure": { "designKey": "lowrise-6p-1t", "optionKey": "lowrise", "name": "Low-rise structure for up to 6 panels (single tier)",
                   "panelsFrom": 1, "panelsUpTo": 6, "tiers": 1, "cost": 18000,
                   "files": [ { "name": "lowrise-6-panel.ben", "url": "https://…/api/cq/structure-files?design=…&key=…" } ] },
    "components": [ { "slotKey": "panels", "optionKey": "premier620", "name": "Premier Energies 620 Wp (DCR)", "amount": 11500, "erpProductId": "PV-1042" } ],
    "price": { "basePrice": 175000, "extraPanels": -1500, "discount": 0, "discountReason": null,
               "totalInclGst": 182000, "totalExclGst": 167126, "gst": 14874, "gstPct": 8.9,
               "subsidy": 78000, "netAfterSubsidy": 104000 }
  },
  "bom": [ { "code": "PNL-PREMIER-620", "name": "…", "qty": 5, "uom": "nos", "source": "panels:premier620" } ],
  "projectId": null,
  "staffUrl": "https://…/team/quotes/cm…"
}
```

The BOM comes from the finalized version's own catalogue snapshot, so later price or material edits do not
change an order already sent. Material codes are configured per option (`erpMaterials`).
Each component also carries `erpProductId` (the PVERP inventory product ID typed in the admin's
"Panels & inverters", answer or kit screens; null when not set). Setting it also makes it the option's
first BOM `code`, so the BOM lines match PVERP inventory. `structure` is the
design used (null when the structure is priced per panel); its file URLs need a staff login.

### LA extender in the ERP payload

Each version carries `laExtension: { pieces, pieceLengthM, ratePerPiece, mandatory, metres, neededByStructureM,
enteredByStaff, note, amount } | null`, and the BOM has `LA-EXTENDER` (pcs). Brass LA is the `la` option
`brass` (material `LA-BRASS`).

### Free gifts in the ERP payload

Each version carries `freeGifts: [{ key, gift, erpCode }]` (unlocked only); the BOM lists them at zero price.
