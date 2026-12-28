# Design Request API: PVERP → Evergreen Design Portal

> **বাংলায় সংক্ষেপে:**
> - PVERP কোনো সাইট সার্ভের জন্য ডিজাইন চাইলে পোর্টালে একটা **Design Request** পাঠাবে। পোর্টাল সঙ্গে সঙ্গে একটা **Design ID** (যেমন `DR-2026-000123`) ফেরত দেবে।
> - ওই Design ID দিয়ে PVERP যেকোনো সময় দেখতে পারবে ডিজাইন কতদূর এগোল আর এখন কার কাছে আছে।
> - সার্ভের ডিটেলস (মাপ, বাধা, ইলেকট্রিক্যাল, ছবি, ভিডিও, পুরো JSON) পোর্টালে **জমা থাকে না**। ডিজাইনার রিকোয়েস্টটা খুললে পোর্টাল তখনই PVERP থেকে সেটা পড়ে নেয়।
> - তাই PVERP-কে একটা ছোট API বানাতে হবে, যেটা একটা সার্ভের পুরো JSON ফেরত দেয় (Part B)।
> - গ্রাহক ডিজাইন অ্যাপ্রুভ করলে ফাইনাল ফাইলগুলো PVERP-এ পৌঁছে যাবে।

This document is complete on its own. It has two parts:

- **Part A** is what PVERP calls on the portal: ask for a design, track it, cancel it, reopen it or replace it with a new one, get the final files.
- **Part B** is the one endpoint PVERP provides: the portal reads a site survey from it when a designer opens a request.

For the other PVERP links (sign-in, sales team, inquiries), see [`../erp-api.md`](../erp-api.md).

**Files in this folder:**

| File | What it is |
| --- | --- |
| `DESIGN-REQUEST-API.md` | This document |
| `sample-design-request.json` | A full design request body (Part A) |
| `sample-site-survey.json` | A full site survey, as PVERP's endpoint should answer it (Part B) |
| `send-design-request.php`, `send-design-request.mjs` | Working PHP and Node examples: sign, send, retry, track |
| `pverp-site-survey-endpoint.php` | Working example of PVERP's endpoint: checks the portal's signature and answers the survey JSON |

All of them were run against the portal and accepted.

---

## 1. How it works

```
PVERP                                                  Design Portal
─────                                                  ─────────────
Survey done, design wanted
  │
  ├─ POST /design-requests  (survey id + customer, roof, kW) ──►  answers 202 { "designId": "DR-2026-000123" }
  │                                                               puts it in the designer queue
  │
  │  ◄── GET <PVERP site-survey URL>/81246CDC  (signed) ─────────  a designer opens the request
  ├─ answers the full survey JSON + fresh photo/video links ──►   shows it; nothing is stored
  │
  ├─ GET /design-requests/DR-2026-000123  (any time) ─────────►   status + who has it now
  │
  │  ◄── webhook  design.final_ready  ──────────────────────────  customer approved: PDF report, SLD, BOM, data
  │
  └─ POST /design-requests/DR-2026-000123/cancel  (if dropped) ►  stops it
```

**What the portal keeps** for a design request: the ids, the customer's name, mobile, address and location, the roof type, the kW, the note, and the design's own status and history. The customer details are needed to make the design project and to show the customer their design.

**What it does not keep:** the survey itself, meaning measurements, obstacles, electrical details, notes, photos, videos and documents. These are read from PVERP each time.

**Base URL of the portal**

```
https://design.evergreensolar.co.in/api/erp/v1
```

Every call goes **server to server**, in both directions. The API key and the signing secret must stay on PVERP's server.

## 2. Setting up

1. A portal admin opens **Design requests → ERP connection** and creates a connection named "PVERP".
2. The portal shows two values **once**:
   - **API key**, which starts with `evg_live_`;
   - **Signing secret**, 64 hex characters.
3. Store both in PVERP's server configuration (environment variables or a secrets store). Never commit them to code.
4. The PVERP developer gives the admin, and the admin enters on the same page:
   - **PVERP base URL**, for example `https://pverp.example.com` (during development an ngrok address). Only this changes when PVERP moves to its live server.
   - **PVERP API token** (`pverp_evg_…`), which the portal sends as `Authorization: Bearer …` on every call to PVERP. Kept encrypted; enter it on the page, never send it by chat or e-mail.
   - The **site survey** is read from `{base URL}/api/external/evergreen-design/requests/{designId}` (Part B). A different address can be entered as the Site-survey URL: a full URL, or a path starting with `/` under the base URL. `{designId}` and `{erpSurveyId}` are filled in; with neither, the survey id is added at the end.
   - **Webhook URL**, for the final files (section A.6): a full URL or a path under the base URL.
5. **Lock to PVERP.** The admin enters PVERP's domain (for example `pverp.com`) and, best, the public IP address(es) of the PVERP server that makes the calls. Then:
   - the portal calls only addresses on that domain or its subdomains (https only), and opens photo/file links only there or on hosts the admin adds (for example PVERP's S3 bucket);
   - with "Accept calls only from PVERP's addresses" on, a call from any other address gets `403` even with the right key. Tell the admin the IP address(es) your server sends from; the portal also accepts the addresses PVERP's own host names point to.
6. Every call both ways is written to the portal's **API log** (Admin → Logs) with its answer, so problems can be traced from either side.
7. **Test mode** (while PVERP is being built). The admin can open a connection for 1, 7 or 30 days. Until then:
   - calls to the portal need only `Authorization: Bearer <API key>`: no `X-Timestamp` / `X-Signature`, from any address, so Postman or curl work as they are;
   - the portal may call PVERP on any host (for example an ngrok tunnel), even with the lock on.
   It switches itself off at the time shown. The portal still signs its own calls to PVERP; the log marks calls made in test mode.

## 3. Signing

The same scheme is used in both directions.

**When PVERP calls the portal,** every request carries:

```
Authorization: Bearer evg_live_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
X-Timestamp:   1765031400                      ← Unix time in seconds, now
X-Signature:   sha256=<hex>                    ← HMAC-SHA256(secret, X-Timestamp + "." + raw body)
```

**When the portal calls PVERP** (Part B and the webhook), it sends `X-Timestamp` and `X-Signature` made the same way. PVERP must check them and refuse anything else with `401`.

- **Sign the exact bytes you send.** Build the JSON text once, sign it, and send that same text.
- A `GET` has an empty body, so the signed text is `"1765031400."`, ending in the dot.
- The timestamp must be within **5 minutes** of the other side's clock. Keep the server clock in sync with NTP.

**PHP**

```php
$sig = 'sha256=' . hash_hmac('sha256', $ts . '.' . $body, $secret);
```

**Node.js**

```js
const sig = "sha256=" + crypto.createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");
```

**Test vector:** secret `secret`, timestamp `1700000000`, body `{}` → `sha256=b8569b78799ff9e3cbff0fc2d63a33a2b57f3282abd07c37ae5e8e7d79a5f163`

**Rate limit:** 120 requests a minute per connection. Above that the answer is `429` with a `Retry-After` header, in seconds.

---

# Part A: PVERP calls the portal

## A.1 Ask for a design: `POST /design-requests`

- **Headers:** `Content-Type: application/json` plus the three headers from section 3.
- **Body:** JSON, at most 64 KB. Only what the design list needs; the survey itself stays in PVERP.

```json
{
  "erpSurveyId": "81246CDC",
  "erpProjectId": "PRJ-2026-0412",
  "customer": { "name": "Customer Name", "mobile": "9830012345", "email": "customer@example.com",
                "address": "12 Lake Road, Howrah, West Bengal 711101", "lat": 22.5958, "lng": 88.2636 },
  "system": { "type": "ON_GRID", "capacityKw": 3.3 },
  "roof": { "type": "RCC", "floors": 2, "multiLevel": false, "shadeFromNeighbourOrTree": false },
  "note": "Customer wants the design this week.",
  "requestedBy": { "erpUserId": "U-102", "name": "Sales Person" }
}
```

| Field | Type | Required | Rule |
| --- | --- | --- | --- |
| `erpSurveyId` | string | **Yes** | PVERP's site survey id. 1–64 characters: letters, digits, `.` `-` `_` `:`. Sending the same survey again returns its request (A.2); a new request for the same survey needs `replaces` (A.10). Never add a suffix such as `-R1` (A.12) |
| `erpProjectId` | string | No | PVERP's project or inquiry id |
| `customer.name` | string | **Yes** | Up to 120 characters |
| `customer.mobile` | string | **Yes** | 10-digit Indian mobile. `98XXXXXXXX`, `+9198XXXXXXXX` and `098…` are all accepted |
| `customer.email` | string | No | Not stored with the request. The portal reads the email from the survey (Part B) when the design project is made |
| `customer.address` | string | **Yes** | Full site address with PIN |
| `customer.lat`, `customer.lng` | number | **Yes** | Site location in decimal degrees. Must not be 0 |
| `system.capacityKw` | number | **Yes** | More than 0 |
| `system.type` | enum | No | `ON_GRID`, `OFF_GRID`, `HYBRID` |
| `roof.type` | enum | **Yes** | `RCC`, `TIN_SHED`, `ASBESTOS`, `TILED`, `OTHER`. Decides the route (A.2) |
| `roof.floors` | integer | No | 1 or more (G = 1, G+1 = 2, …) |
| `roof.multiLevel` | boolean | No | `true` when the roof has more than one level |
| `roof.shadeFromNeighbourOrTree` | boolean | No | `true` when a neighbouring building or a tree shades the roof |
| `backup` | object | No | Power cuts and backup needs, when PVERP's inquiry has them. Same fields as the survey's `backup` (B.9a). Shown to the designer with the request note |
| `note` | string | No | Anything the designer should know. Up to 2,000 characters |
| `requestedBy` | object | No | `{ "erpUserId", "name" }` of the person asking. Shown to the designer |
| `replaces` | string | No | A **new** design request for the same survey, in place of this earlier design id (A.10). Leave it out for a normal request |

**Header (optional):** `Idempotency-Key: <a new UUID per request>` (A.11). Works on this call, on `/reopen` and on `/cancel`.

## A.2 The answer

**`202 Accepted`:** a new design request. **Save `designId` against the survey in PVERP.**

```json
{
  "designId": "DR-2026-000123",
  "erpSurveyId": "81246CDC",
  "status": "RECEIVED",
  "route": "HUMAN",
  "routeReason": "RCC_SIMPLE",
  "routeNote": "RCC roof, simple shape. AI drafting is switched off, so it goes to the designer queue.",
  "current": { "designId": "DR-2026-000123", "status": "RECEIVED", "customerStatus": "NOT_SENT", "designVersion": null },
  "superseded": false
}
```

`current` and `superseded` are in every answer about a design request (A.13). For a new request, `current.designId` is its own `designId`.

**`200 OK`:** this survey already has a design request, and the answer carries the same `designId`. Sending again is always safe:

| The request was | Sending it again |
| --- | --- |
| Open | Updates the customer, roof, kW and note shown in the list |
| Cancelled | Opens it again, with the same `designId` |
| Approved by the customer | Refused with `409`, see below |

Sending again never makes a second request. For more work on the same design use **reopen** (A.9); for a **new** design id for the same survey, send `replaces` (A.10).

**Routing.** Until AI drafting is switched on, every request goes to the designer queue (`route: "HUMAN"`).

| `routeReason` | Meaning |
| --- | --- |
| `TIN_SHED` | Tin shed: always a designer |
| `ROOF_NOT_SUPPORTED` | Asbestos, tiled or other roof: a designer |
| `RCC_SIMPLE` | Plain RCC roof |
| `RCC_COMPLEX` | RCC with more than one level, or shade from a neighbour or tree: designer review is mandatory |

**Errors**

| Code | Meaning | What PVERP should do |
| --- | --- | --- |
| `400` | `{ "error", "errors": [{ "field": "customer.lat", "message": "…" }] }` | Show the messages and fix those fields |
| `401` | Wrong key, wrong signature, or clock more than 5 minutes off | Check the key, the secret, the signing and NTP |
| `403` | The call came from an address that is not PVERP's (the lock is on) | Send from PVERP's server, or ask the admin to add its IP address |
| `409` | The customer has already approved this design (`{ "error", "designId", "status", "next" }`), or this survey was sent earlier as a full survey, or (with `replaces`) the request was already replaced with other details (`{ "error", "designId", "replacedBy" }`) | Track it with `designId`; for more work use reopen (A.9) or `replaces` (A.10) |
| `422` | `replaces` names a design id of another survey, or one this connection does not have (`errors: [{ "field": "replaces" }]`); or an `Idempotency-Key` sent again with a different body | Fix the design id; use a new key for a new request |
| `413` | Body over 64 KB | Send only the fields above; the survey stays in PVERP |
| `429` | Too many requests | Wait for `Retry-After` seconds |
| `5xx` or network error | Temporary | **Send the same body again** after 2 s, 4 s, 8 s, … with a new timestamp and signature |

## A.3 Track a design: `GET /design-requests/{designId}`

Add `?include=history` for the full history. The `erpSurveyId` works in place of the design id.

```json
{
  "designId": "DR-2026-000123", "erpSurveyId": "81246CDC", "status": "DESIGN_IN_PROGRESS", "route": "HUMAN",
  "currentOwner": { "role": "DESIGNER", "name": "Designer Name" },
  "openQuestions": 0, "customerStatus": "NOT_SENT", "designVersion": 1, "portalProjectCode": "EGS-2026-0042",
  "replaces": null, "replacedBy": null,
  "current": { "designId": "DR-2026-000123", "status": "DESIGN_IN_PROGRESS", "customerStatus": "NOT_SENT", "designVersion": 1 },
  "superseded": false,
  "updatedAt": "2026-12-13T10:40:00+05:30",
  "history": [{ "at": "2026-12-13T09:00:00+05:30", "status": "RECEIVED", "by": "erp" }]
}
```

The answer also carries `portalSurveyId`, which has the same value as `designId`.

| `status` | Meaning | `currentOwner.role` |
| --- | --- | --- |
| `RECEIVED` | Stored | SYSTEM |
| `ROUTED_TO_HUMAN` | In the designer queue | DESIGN_HEAD |
| `DESIGN_IN_PROGRESS` | A designer is working on it | DESIGNER |
| `SENT_TO_CUSTOMER` | The design is with the customer | CUSTOMER |
| `REVISION` | The customer's comments are being worked in | DESIGNER |
| `APPROVED` | The customer approved | — |
| `FINAL_READY` | Final files are ready (A.6) | SYSTEM |
| `CANCELLED` | Stopped | — |

`AI_DRAFTING`, `AI_DRAFT_READY`, `WAITING_ENGINEER` and `DESIGN_HEAD_REVIEW` appear later, once AI drafting is switched on.

- `customerStatus` is one of `NOT_SENT`, `SENT`, `COMMENTS_PENDING`, `MEETING_BOOKED`, `APPROVED`.
- `replaces` / `replacedBy`: the design id this request replaced, and the newer design id that replaced it (A.10); `null` when none.
- `current`: **the request that counts for this survey**: the newest one in its chain of `replaces` (A.13). Fields: `designId`, `status`, `customerStatus`, `designVersion`, the same as that request's own `GET` gives. For the current request itself, `current.designId` is its own `designId`.
- `superseded`: `true` when a newer request replaced this one (this one is not `current`), else `false`.
- With the `erpSurveyId` in place of the design id, the answer is the survey's **newest** request. An older, replaced request is always reached by its own design id.
- An unknown id answers `404`.

## A.4 Many designs at once: `GET /design-requests?updatedSince=<ISO time>&status=<status>&limit=100`

- The answer is `{ "items": [ …same objects as A.3… ], "hasMore", "nextUpdatedSince" }`. Each item has `current` and `superseded` (A.13).
- To keep PVERP in sync, poll with `updatedSince = nextUpdatedSince`, at most once a minute.
- Or ask the admin to switch on **status events**: every status change is then POSTed to PVERP's webhook URL as `survey.status_changed`, with the A.3 body plus `event`, `eventId` and `sentAt` (`current` and `superseded` as they are when it is sent).

## A.5 Cancel: `POST /design-requests/{designId}/cancel`

- Body (optional): `{ "reason": "Customer dropped" }`.
- The answer is the A.3 body with `status: "CANCELLED"` (with `current` and `superseded`).
- An approved design cannot be cancelled: the answer is `409`.
- To open it again later, call reopen (A.9) or send the design request again (A.2).
- `Idempotency-Key` works here too (A.11).

## A.6 Final files

When the customer approves, the portal POSTs `design.final_ready` to PVERP's webhook URL. The webhook:

- **Is signed** like every call (section 3). Check it.
- **Must answer `2xx` within 10 seconds,** then download the files.
- **Carries `designId`, `erpSurveyId`, the design version, the approval, a summary, and download links** for:
  - `CUSTOMER_REPORT_PDF`, the full design report;
  - `SLD`, the single-line diagram;
  - `BOM`, the bill of materials as CSV;
  - `ENGINEERING_JSON`, modules, inverter, strings and kWp.
- **Links work for 24 hours.** Fresh ones: `GET /design-requests/{designId}/deliverables`.
- **Can arrive twice.** Ignore a repeated `eventId`.
- **Is retried** after 1 min, 5 min, 30 min, 2 h, 12 h and 24 h when PVERP does not answer `2xx`.
- **Carries `current` and `superseded`** (A.13), worked out when it is sent.

The full webhook body is in [`../erp-api.md`](../erp-api.md#5-api-3-final-files-webhook-to-the-erp).

## A.7 The approved design, sent to PVERP (PVERP's API 3): `POST {base URL}/api/external/evergreen-design/requests/{designId}/design`

When the connection has PVERP's API token, the portal sends the approved design and its files to PVERP, at the same base URL as B.1. It does this right after the customer approves and the final files are made. It needs no webhook URL.

```
POST {base URL}/api/external/evergreen-design/requests/DR-2026-000002/design
Authorization: Bearer pverp_evg_…
Idempotency-Key: evt_…                       (same as data.eventId)
Content-Type: multipart/form-data
  data = {"eventId":"evt_…","designVersion":2,
          "designTitle":"3.3 kW rooftop design (EGS-2026-0412 v2)",
          "designLink":"https://design.evergreensolar.co.in/d/<token>",
          "proposalPdfUrl":"https://design.evergreensolar.co.in/api/d/<token>/package",
          "approvalVideoUrl":"https://design.evergreensolar.co.in/d/<token>#approval",
          "summary":{"capacityKw":3.3,"panelCount":6,"module":"Waaree … · 550 Wp · Mono PERC","inverter":"Growatt … · 3 kW · single phase",
                     "structure":"Elevated structure","structureTables":["2-tier portrait table: 2 × 3 (6 panels of 550 Wp), 15° tilt facing S, 2.1 m clear height"],
                     "annualGenerationKwh":4380,"annualGenerationP90Kwh":3990,"performanceRatio":0.762,"specificYield":1327,
                     "annualGenerationP75Kwh":4176,"annualGenerationP95Kwh":3882,"performanceRatioP75":0.726,"performanceRatioP90":0.695,"performanceRatioP95":0.675,
                     "approvedAt":"…","approvedBy":"…","approvalRecord":"sha256:…",
                     "generation":{"cleanedKwhPerYear":4380,"notCleanedKwhPerYear":3960,"kwhPerKwp":1327,"p90KwhPerYear":3990,
                                   "performanceRatio":0.762,"estimate":"P50 (expected, average year), not guaranteed"},
                     "losses":[{"label":"Shade on the panels (3D model, panel by panel)","pct":0.5,"inTotal":true},
                               {"label":"Reflection at the glass (incidence angle)","pct":3,"inTotal":true},
                               {"label":"Dust with regular cleaning","pct":3.1,"inTotal":true},
                               {"label":"Low light (weak sun)","pct":1.3,"inTotal":true},
                               {"label":"Panel temperature","pct":7.8,"inTotal":true},
                               {"label":"String effect of shade (series wiring)","pct":0.8,"inTotal":true},
                               {"label":"First-year settling of the panels (LID)","pct":2,"inTotal":true},
                               {"label":"Module mismatch","pct":2,"inTotal":true},
                               {"label":"DC cables (over the year)","pct":0.4,"inTotal":true},
                               {"label":"Inverter conversion","pct":2.4,"inTotal":true},
                               {"label":"Inverter clipping (output above its rating)","pct":0,"inTotal":true},
                               {"label":"AC cable (over the year)","pct":0.6,"inTotal":true},
                               {"label":"Grid outages and downtime","pct":2,"inTotal":true}],
                     "totalLossPct":23.8,
                     "electrical":[{"label":"DC/AC ratio","value":"1.10"},{"label":"MPPT 1","value":"1 string × up to 9 panels · …"}, …],
                     "caveats":["These are engineering estimates, not final or guaranteed figures. …", …]},
          "bom":[{"name":"Solar module (Waaree 550 Wp)","quantity":6,"unit":"nos"}, …],
          "remarks":"Approved by the customer (…) on …, on video with an OTP · design version 2 · 6 × … · inverter … · 2-tier … . Final files attached: …"}
  designFiles = approved-design package PDF (approval, panels, inverter, structure tables with tiers, BOM, the site survey's
                written details), design report PDF, single-line diagram (SVG), BOM (CSV)
```

- **`designLink` is the approved-design page.** It opens with the link alone, with no sign-in and no OTP. It shows the 3D design, the customer's approval video and record, what was designed, the BOM and the site survey's details. The link is a long random token made at approval, is not indexed, and stops working if the request is cancelled. Anyone holding the link can open it, so share it only within your team.
- **Generation and losses.** `annualGenerationKwh` is **P50**: the expected units of an average year with the panels cleaned every 1–2 weeks, for the kWp actually connected in the design's strings (a PVsyst-style loss chain; there is no hidden margin any more). New optional fields, absent in packages made before this change:
  - `annualGenerationP90Kwh` (also `generation.p90KwhPerYear`): **P90**, a poor year that comes about 1 year in 10; it is about 9 % below P50.
  - `performanceRatio` (also `generation.performanceRatio`): units at the meter ÷ (sunlight on the panel plane before any shade × kWp), PVsyst's definition, usually 0.72–0.80.
  - `specificYield`: P50 kWh per kWp a year.
  - `annualGenerationP75Kwh`, `annualGenerationP95Kwh`: units a year reached in 3 years of 4 and in 19 years of 20. `performanceRatioP75`, `performanceRatioP90`, `performanceRatioP95`: the units of that year ÷ (an average year's sunlight on the panel plane × kWp); lower than `performanceRatio` because a poor year has less sun. In `summary` only; absent for designs approved before this change.
  - `generation.shadeLossPctPerYear` and `generation.shadeLossWorstMonth` (`{ "month": "Dec", "pct": 11.1 }`): units lost to shade, % of what the system would make without it. For information: `annualGenerationKwh` already counts it, and in `losses` it is the two rows "Shade on the panels" and "String effect of shade".

  `generation.notCleanedKwhPerYear` is the same system never cleaned (dust takes 15–24 % in the dry months). `losses` lists every step from the sunlight on the panel plane to units at the meter, **each once**, in PVsyst's order: shade on the panels (listed once), reflection at the glass, dust, low light, panel temperature, string effect of shade, module quality, first-year settling of the panels (LID), module mismatch, mismatch between strings, DC cables, inverter conversion, clipping, string voltage, AC cable, grid outages and downtime. Steps that are zero for a design (far shading, spectral, power threshold, night use, bifacial on a monofacial module) are left out. A gain (bifacial rear side, a positive-sorted module) has a negative `pct`. The labels changed with this release: the "Other losses" row and the "Safety margin for a weak year" row are gone, and "Shading (year average)" no longer appears next to the panel-by-panel shade. All rows are `inTotal: true`; `totalLossPct` is all of them combined (1 − performance ratio). These figures are estimates, not a guarantee: show the `caveats` with them (one of them explains P50 and P90; a design whose figures were converted from the older model carries a "re-process the design for final figures" caveat). The package PDF and the approved-design page carry the same tables, the electrical parameters (strings, MPPT voltages, cables, protection, earthing) and a month-by-month table.
- **Files.** At most 10, at most 25 MB each. The package PDF is always first. Each file is sent with its own name and content type: SVG as `image/svg+xml` with a `.svg` name (the single-line diagram), PDF `application/pdf`, PNG `image/png`, JPG `image/jpeg`; the BOM goes as `text/csv` and the engineering summary as `application/json`. HTML, XML and script files are never sent. A file over 25 MB, or past the 10th, is left out and named in `remarks` ("Not attached: …"); it is never dropped silently.
- **PVERP's answer.**
  - `200` with `"status": "COMPLETED"`: the design was accepted. The portal also reads `"filesFailed"` (file names, or objects with `fileName` / `name` and `reason`): any file listed there was **not** stored. The delivery counts as delivered (PVERP has the rest), but it gets a warning ("PVERP did not store: a.svg (reason)") that shows in red on the design request page and in Admin → ERP link → "Webhook calls to the ERP", goes into the request's history and the project's activity, and rings the bell of admins and the design head. A `2xx` without `"status": "COMPLETED"` is treated the same way.
  - `422`: nothing in the delivery was stored. Not retried (sending it unchanged will not help); the team is alerted the same way.
  - `503`: a temporary storage problem. Retried, as below.
  - The whole answer is kept on the delivery (up to 8,000 characters) and in the API log (Admin → Logs, up to 16 KB).
- **Retries.** A `2xx` answer ends it. `400`, `404` and `422` are not retried; anything else (`503`, and no answer within 2 minutes) is retried after 1 min, 5 min, 30 min, 2 h, 12 h and 24 h, with the **same `eventId`**. When the tries are used up, the team is alerted.
- **What was sent.** Each attempt records the files it sent (name, content type, size) and any left out, on the delivery. Admins see them in the "Webhook calls to the ERP" table (open "files sent") and under "Sent to the ERP" on the request page, so PVERP can be told exactly what went.
- **Sending it again.**
  - **Send now** (Admin → ERP link, on a delivery that was not delivered) sends it again at once with the **same `eventId`**, and shows the HTTP status, PVERP's whole answer and the files sent in a dialog that can be copied.
  - **Send the final design again** (admins, on a FINAL_READY request page) does the same for the newest design push if it was never delivered (failed or waiting: same `eventId`, PVERP never completed it). If PVERP already accepted the newest one (`200`), it sends a **correction**: a **new `eventId`** with **all** the final files, which replaces PVERP's earlier delivery. The confirm dialog says which of the two will happen. No new design request or design id is made either way.
- **Signature.** By default only the token is sent. With "Also send our X-Signature" ticked, the multipart upload is signed over `"<X-Timestamp>."` (an empty body), as PVERP's guide asks.
- **Making it again.** An admin or design head can press **Make final package and send to PVERP** on the design request page (for an approved request, also one stuck before its files were made). The request page shows the approved-design link, any part that could not be made, and every attempt under "Sent to the ERP".
- **`current` and `superseded`** (A.13) are also in `data`. An approved design is normally the current request (`"superseded": false`).
- **The survey's written details** (not its photos or videos) are kept with the approved design, so the package and the page still show them if PVERP is down later.

## A.8 Each step, told to PVERP (PVERP's API 2): `POST {base URL}/api/external/evergreen-design/webhook`

With the token set and "Tell PVERP each step" ticked (on by default), the portal POSTs one JSON event per step, in order, one request at a time:

| Portal status | `event` |
|---|---|
| RECEIVED, ROUTED_TO_HUMAN, WAITING_ENGINEER | `design.received` |
| AI_DRAFTING, AI_DRAFT_READY, DESIGN_IN_PROGRESS, DESIGN_HEAD_REVIEW | `design.in_progress` |
| SENT_TO_CUSTOMER | `design.sent_to_customer` (with `customerLink`; sent again for each new design version) |
| REVISION | `design.customer_rejected` (with `reason`: the customer's open comments) |
| APPROVED | `design.customer_approved` |
| FINAL_READY | no event: the design itself goes by A.7 |
| CANCELLED | `design.cancelled` (with `reason`) |

```json
{ "eventId": "evt_…", "event": "design.sent_to_customer", "designId": "DR-2026-000002", "erpSurveyId": "74FF99AC",
  "designVersion": 2, "status": "SENT_TO_CUSTOMER", "customerStatus": "SENT",
  "customerLink": "https://design.evergreensolar.co.in/p/<token>", "occurredAt": "2026-12-13T09:00:00.000Z",
  "current": { "designId": "DR-2026-000002", "status": "SENT_TO_CUSTOMER", "customerStatus": "SENT", "designVersion": 2 },
  "superseded": false }
```

| Field | In every event | Meaning |
|---|---|---|
| `designId`, `erpSurveyId` | Yes | The request this event is about |
| `status`, `customerStatus`, `designVersion` | Yes | That request's own status at the step |
| `current` | Yes | The request that counts for the survey **when the event is sent** (A.13): `{ designId, status, customerStatus, designVersion }` |
| `superseded` | Yes | `true` when this event's request was replaced by a newer one |
| `replaces` / `replacedBy` | When set | The chain (A.10) |
| `reopened`, `reason`, `customerLink` | Some events | As below |
| `resent` | When sent again by our admin | `true`: the same step sent again with a new `eventId` (A.13) |

- **Reopen (A.9):** the event of the new status also carries `"reopened": true` and the `reason` PVERP gave.
- **A new request in place of an earlier one (A.10):** the earlier one's `design.cancelled` carries `"replacedBy"`; the new one's events carry `"replaces"`. Every event carries `current` and `superseded` (A.13).

`Idempotency-Key` carries the `eventId`. Retries are the same as in A.7. A later step of the same request waits until the earlier one has gone through, so PVERP never sees the steps out of order.

**The customer link** asks the customer for an OTP on their own mobile before it shows anything, and it keeps working until the design team issues a new one. `GET /design-requests/{designId}` also returns it as `customerLink` once the design has been sent.

## A.8a WhatsApp messages sent by PVERP: `POST {base URL}/api/external/evergreen-design/messages/whatsapp`

When the portal admin switches on **Send WhatsApp messages through PVERP** (Design requests → ERP connection; it sets
`WHATSAPP_PROVIDER=pverp`), every WhatsApp message of the portal goes to PVERP, which sends it: one-time codes for
customers, site engineers and the team, design links, reminders. Same base URL and token as A.7 / A.8
(`Authorization: Bearer <PVERP API token>`), `Content-Type: application/json`, 15-second timeout:

```json
{ "to": "+919800000000", "template": "otp", "text": "123456 is your verification code", "params": ["Mr. Example", "123456", "10"] }
```

| Field | Meaning |
|---|---|
| `to` | The mobile in E.164 (`+91` and 10 digits for Indian numbers) |
| `template` | `otp` for every one-time code; any other message carries its own template key (`report_ready`, `meeting_reminder`, `test` …) |
| `text` | The full message, ready to send as it is |
| `params` | For `otp`: `[name, code, minutes valid]` (name = salutation + name, or `Customer`). For others: the message's own values, in order |

- Any `2xx` answer counts as sent (a `messageId` or `id` in the JSON answer is kept). Anything else, or no answer within 15 s, is a failed message: PVERP's answer is kept with it, and the person can ask for a new code.
- The portal's API log keeps the call with the code replaced by `••••••` (in `text`, `params` and PVERP's answer).
- The admin's **Send test WhatsApp** button sends `"template": "test"` with a plain test text (no code) and shows PVERP's HTTP status and answer.

## A.9 Reopen for more work: `POST /design-requests/{designId}/reopen`

More design work on the **same design id**: the designer keeps the request, the survey, the project and the history.

```json
{ "reason": "Customer wants two more panels on the stair room", "note": "Same site, same customer" }
```

| Field | Required | Rule |
| --- | --- | --- |
| `reason` | **Yes** | Up to 500 characters. Shown to the designer and sent back in the webhook |
| `note` | No | Up to 2,000 characters, for the designer |

| The request was | After reopen (`status`) |
| --- | --- |
| `CANCELLED` | Back where it stood: `ROUTED_TO_HUMAN` (the designer queue), or the step of its design (for example `DESIGN_IN_PROGRESS`) if a designer had started it |
| `SENT_TO_CUSTOMER` | `REVISION`: the designer makes a new design version |
| `APPROVED` or `FINAL_READY` | `REVISION`: a new design version is made and sent to the customer again. **The approved version stays locked and its approval record (video, OTP, record hash) is not changed.** The final files already sent stay valid for that version; `GET …/deliverables` keeps giving them until the customer approves the new version |
| Any open status | Nothing changes; the answer is `200` with `"reopened": false` |

- The designer who had the request gets it back while they are still active; otherwise the next designer in turn.
- **Answer:** `200`, the A.3 body plus `"reopened": true` (or `false` when it was open already).

```json
{
  "designId": "DR-2026-000123", "erpSurveyId": "81246CDC", "portalSurveyId": "DR-2026-000123",
  "status": "REVISION", "route": "HUMAN",
  "currentOwner": { "role": "DESIGNER", "name": "Designer Name" },
  "openQuestions": 0, "customerStatus": "COMMENTS_PENDING", "designVersion": 2, "portalProjectCode": "EGS-2026-0042",
  "customerLink": "https://design.evergreensolar.co.in/p/<token>", "replaces": null, "replacedBy": null,
  "current": { "designId": "DR-2026-000123", "status": "REVISION", "customerStatus": "COMMENTS_PENDING", "designVersion": 2 },
  "superseded": false,
  "updatedAt": "2026-12-23T11:05:00+05:30", "reopened": true
}
```

- **Webhook (A.8):** the event of the new status (`design.customer_rejected` for `REVISION`, `design.received` or `design.in_progress` for a cancelled one), with `"reopened": true` and `"reason"`.
- **Errors:** `400` no `reason`; `404` unknown design id; `409` this request was replaced by a newer one (`{ "replacedBy": "DR-…", "current": {…}, "superseded": true }`): reopen `current.designId`.

## A.10 A new design request for the same survey: `POST /design-requests` with `"replaces"`

When the site really needs a **fresh** design under a **new design id** (the old one should be closed), send the normal A.1 body with the earlier design id in `replaces`:

```json
{
  "erpSurveyId": "81246CDC",
  "replaces": "DR-2026-000123",
  "customer": { "name": "Customer Name", "mobile": "9830012345", "address": "12 Lake Road, Howrah, West Bengal 711101", "lat": 22.5958, "lng": 88.2636 },
  "system": { "type": "HYBRID", "capacityKw": 5 },
  "roof": { "type": "RCC", "floors": 2 },
  "note": "Customer now wants a 5 kW hybrid system."
}
```

**`202 Accepted`:**

```json
{
  "designId": "DR-2026-000140",
  "erpSurveyId": "81246CDC",
  "status": "RECEIVED",
  "route": "HUMAN", "routeReason": "RCC_SIMPLE", "routeNote": "RCC roof, simple shape. …",
  "replaces": "DR-2026-000123",
  "current": { "designId": "DR-2026-000140", "status": "RECEIVED", "customerStatus": "NOT_SENT", "designVersion": null },
  "superseded": false
}
```

- **The new request** gets its own design id and goes to the next designer in turn. It is for the same survey: the designer reads it from Part B with the **new design id** (see B.1).
- **The earlier request** is closed: `status: "CANCELLED"`, `cancelledReason: "Replaced by DR-2026-000140"`, and PVERP gets `design.cancelled` for it with `"reason": "Replaced by DR-2026-000140"` and `"replacedBy": "DR-2026-000140"`. An earlier request the customer had **approved** keeps its status (`APPROVED` / `FINAL_READY`): its approval stays on record, only `replacedBy` is set.
- **Linked both ways:** `GET /design-requests/DR-2026-000123` shows `"replacedBy": "DR-2026-000140"`; the new one shows `"replaces": "DR-2026-000123"`. The new one's `design.received` event carries `"replaces"`.
- **After this,** a plain `POST /design-requests` for `81246CDC` (no `replaces`) goes to the newest request, `DR-2026-000140`, exactly as A.2 describes.
- **A retry is safe,** with or without an `Idempotency-Key`: sending the same body with the same `replaces` again answers `200` with the request already made (`DR-2026-000140`), never a second one.
- **Refused:**
  - `422`: `replaces` is a design id of **another survey**, or one this connection does not have.
  - `409`: that request was already replaced with **other details** (`{ "replacedBy": "DR-…", "current": {…} }`). To change the new one, send it without `replaces`; for yet another design, send `"replaces": "<the newest design id>"`.

## A.11 `Idempotency-Key` (optional)

On `POST /design-requests`, `POST /design-requests/{designId}/reopen` and `POST /design-requests/{designId}/cancel`, PVERP may send:

```
Idempotency-Key: 6f1c2a9e-3b4d-4c5e-8f70-112233445566
```

- Use a **new key for each new request** (a UUID), and the **same key for each retry** of it.
- Same key and same body (same call) within **24 hours**: the first answer again, with the same status code and body, and the header `Idempotent-Replayed: true`. Nothing is done twice.
- Same key with a different body or another call: `422 { "error": "Idempotency-Key reused with a different body" }`.
- While the first call with that key is still running: `409` with `Retry-After: 2`. If our server stopped in the middle of that call (a restart), the key is free again after 2 minutes and the retry runs normally.
- An answer of `5xx` is not kept, so the retry with the same key runs again.
- Keys are per ERP connection, 1–200 visible ASCII characters, and are forgotten after 24 hours.
- **Without the header nothing changes:** the protection of A.2 (the same `erpSurveyId` answers its request) and of A.10 stays in place.

## A.12 Survey ids with a suffix (`81246CDC-R1`): do not use

The portal does not treat `81246CDC-R1` as a version of `81246CDC`. It would be a **different survey** with its own request, and the portal would also send `81246CDC-R1` to PVERP wherever the site-survey URL uses `{erpSurveyId}`. Use `replaces` (A.10) for a new design id, or reopen (A.9) for more work on the same one.

## A.13 Which request counts: `current` and `superseded`

A survey can have several design requests over time (the original and each `replaces`, A.10). **Only one of them counts: the newest.** Every answer and every webhook about a design request says which one it is:

- `current`: `{ "designId", "status", "customerStatus", "designVersion" }` of the request that counts for this survey on this connection: follow `replacedBy` to the end (the same as `GET /design-requests/{erpSurveyId}`). For the current request itself, `current.designId` is its own `designId`.
- `superseded`: `true` when this request was replaced (it is not the current one), else `false`.

They are in: `GET /design-requests/{designId}` (A.3), the lists `GET /design-requests` and `GET /surveys?updatedSince=` (A.4), the answers of `POST /design-requests` (A.2, A.10; also its `409` "already approved" and "already replaced"), `/cancel` (A.5, also its `409`), `/reopen` (A.9, also its `409`) and `GET …/deliverables` (also its `409` "not ready": asked on a superseded id, it points at `current.designId`), and every webhook: PVERP's progress events (A.8), the approved design's `data` (A.7), `survey.status_changed` and `design.final_ready` (A.4, A.6). In webhooks they are worked out **when the event is sent**, so a retry hours later is still right. In the answers of `POST /design-requests`, `current.status` uses the same words as `status` there (`RECEIVED` until a designer or the AI has it).

> **Rule for PVERP.** For one survey / enquiry, use the request whose `superseded` is `false` (that is `current.designId`). **Ignore superseded requests; never create a project from them.** Create the project when the current request is approved (`current.status` `APPROVED` or `FINAL_READY`, `current.customerStatus` `APPROVED`).

The older requests are **not** marked approved: each keeps its own status (normally `CANCELLED`, "Replaced by DR-…"), and their approval, if any, is not copied. A design is approved only where the customer approved it.

**Example: one survey, five requests** (the original, then four re-applies; the customer approved version 1 of the newest):

| `designId` | own `status` | `replacedBy` | `superseded` | `current` |
|---|---|---|---|---|
| DR-2026-000101 | `CANCELLED` ("Replaced by DR-2026-000102"; its version 2 was with the customer) | DR-2026-000102 | `true` | DR-2026-000105, `APPROVED` |
| DR-2026-000102 | `CANCELLED` | DR-2026-000103 | `true` | DR-2026-000105, `APPROVED` |
| DR-2026-000103 | `CANCELLED` | DR-2026-000104 | `true` | DR-2026-000105, `APPROVED` |
| DR-2026-000104 | `CANCELLED` | DR-2026-000105 | `true` | DR-2026-000105, `APPROVED` |
| DR-2026-000105 | `APPROVED` | `null` | `false` | DR-2026-000105, `APPROVED` |

`GET /design-requests/DR-2026-000102`:

```json
{
  "designId": "DR-2026-000102", "erpSurveyId": "81246CDC", "status": "CANCELLED",
  "replaces": "DR-2026-000101", "replacedBy": "DR-2026-000103",
  "current": { "designId": "DR-2026-000105", "status": "APPROVED", "customerStatus": "APPROVED", "designVersion": 1 },
  "superseded": true,
  "updatedAt": "2026-12-24T15:20:00+05:30"
}
```

The `design.cancelled` events PVERP got for DR-2026-000101…104 carry the same `current` (as it was when each was sent; one sent before the newest was approved names its status then). The newest request's `design.customer_approved` carries `"superseded": false` and `"replaces": "DR-2026-000104"`. No extra events are sent for the older requests when the newest is approved.

**An event that went missing.** If PVERP missed the current request's last event, our admin can press **Send the current status to the ERP again** on any request of the survey. It sends the current request's event for its status once more (`design.customer_approved` for an approved one; also `survey.status_changed` / `design.final_ready` when those are set up), built as before, with a **new `eventId`** and `"resent": true`. Or call `GET /design-requests/{erpSurveyId}` at any time.

---

# Part B: PVERP's site-survey endpoint

## B.1 What PVERP provides: `GET {base URL}/api/external/evergreen-design/requests/{designId}`

The portal calls this whenever a designer opens a design request. It also calls it when the design project is made (for the customer's email) and, later, when an AI draft runs. Nothing from the answer is stored on the portal while the design is being made (a copy is kept in memory for 2 minutes so that reloading a page does not call PVERP again). When the customer approves, the survey's written details (no photos or videos) are kept with the approved design (A.7).

**The request from the portal**

```
GET https://pverp.example.com/api/external/evergreen-design/requests/DR-2026-000001
Authorization: Bearer pverp_evg_…          ← PVERP's own token, entered on the portal's ERP connection page
X-Timestamp: 1765031400
X-Signature: sha256=<HMAC-SHA256(secret, "1765031400.")>
Accept: application/json
```

`DR-2026-000001` is the design id the portal answered to `POST /design-requests`. **A new request for the same survey (A.10) has a new design id** (for example `DR-2026-000140` in place of `DR-2026-000123`): PVERP's endpoint must answer the survey for that new id as well. Save every design id the portal answers against the survey. If PVERP would rather look surveys up by its own id, give the admin a Site-survey URL with `{erpSurveyId}` in it (for example `/api/external/evergreen-design/surveys/{erpSurveyId}`): every request of the survey then reads the same address. When PVERP's token is set, the portal sends only the token by default. It adds `X-Timestamp` / `X-Signature` only when the admin ticks "Also send our X-Signature"; PVERP must then check it with this connection's signing secret (a different secret gives `401 Invalid signature`). The admin can press **Test connection to PVERP** to see PVERP's answer.

**What PVERP must do**

1. Check `X-Signature` and `X-Timestamp` (section 3). Answer `401` if they are wrong. See `pverp-site-survey-endpoint.php`.
2. Answer `200` with the whole site survey as JSON (`sample-site-survey.json`), within **20 seconds**, at most **2 MB**. The survey may be the whole answer or sit under `data`, `survey` or `siteSurvey`. If it is in another layout, the designer still sees all of it (sections, photos, links) and the differences from this format are listed for PVERP's developer, but checks and AI drafting work only with this format.
3. Give **fresh signed https links** for every photo, video and document, valid for **at least 1 hour** (a designer often keeps the page open; 15-minute links break while they work). The designer's browser opens them directly from PVERP.
4. Answer `404` for an unknown survey.

**If PVERP cannot be reached,** the designer sees "Could not read the survey" with a **Read again** button. The design request itself is not affected.

**Required fields.** Send everything the survey has. When a required field below is missing or wrong, the portal still shows everything else, and lists what is missing to the designer.

## B.2 Rules for every field

- **Units:** lengths in **metres**, angles in **degrees**. Convert feet first: `metres = feet × 0.3048`. For example, 10 ft 6 in = 10.5 ft = 3.2 m.
- **Never send `0` as "not measured".** A required number must be the measured value. Where a thing does not exist or is not known, send `null` (only where the table says `null` is allowed) or leave the field out.
- **Times:** ISO 8601 with offset, for example `2026-12-12T12:40:00+05:30`.
- **Enums:** exactly as listed, in UPPER_SNAKE_CASE.
- **Mobile numbers:** 10-digit Indian numbers. `98XXXXXXXX`, `+9198XXXXXXXX` and `098XXXXXXXX` are all accepted.
- **Extra fields.** The designer can always open the full JSON you send, but only the fields below are laid out neatly. Put other answers from the survey form in `additional` (B.10) to have them shown as a table.

## B.3 Top level

| Field | Type | Required | Rule |
| --- | --- | --- | --- |
| `erpSurveyId` | string | **Yes** | The same id as in the design request |
| `erpProjectId` | string | No | PVERP's project or inquiry id, up to 64 characters |
| `customer` | object | **Yes** | B.4 |
| `system` | object | **Yes** | B.5 |
| `roof` | object | **Yes** | B.6 |
| `obstacles` | array | **Yes** | B.7. Send `[]` when the roof is clear |
| `survey` | object | **Yes** | B.8 |
| `electrical` | object | **Yes** | B.9 |
| `backup` | object | No | Power cuts and backup needs. B.9a |
| `notes` | string | No | The engineer's remarks, as written. Up to 4,000 characters |
| `additional` | object | No | Everything else in PVERP's survey form. B.10 |
| `files` | array | **Yes** | Photos, sketch, bill, video. B.11 |

## B.4 `customer`

| Field | Type | Required | Rule |
| --- | --- | --- | --- |
| `name` | string | **Yes** | Up to 120 characters |
| `mobile` | string | **Yes** | 10-digit Indian mobile |
| `email` | string | No | A valid email, or `null` |
| `address` | string | **Yes** | Full site address with PIN, up to 500 characters |
| `lat`, `lng` | number | **Yes** | Site location in decimal degrees, for example `22.5958`, `88.2636`. Must not be 0 |

## B.5 `system`

| Field | Type | Required | Values |
| --- | --- | --- | --- |
| `type` | enum | **Yes** | `ON_GRID`, `OFF_GRID`, `HYBRID` |
| `capacityKw` | number | **Yes** | Planned size in kW. More than 0 |
| `structureRequired` | enum | **Yes** | `STANDARD`, `ELEVATED`, `FLUSH`, `CUSTOM` |

## B.6 `roof`

| Field | Type | Required | Rule |
| --- | --- | --- | --- |
| `type` | enum | **Yes** | `RCC`, `TIN_SHED`, `ASBESTOS`, `TILED`, `OTHER` |
| `floors` | integer | **Yes** | Number of storeys, 1 or more (G = 1, G+1 = 2, …) |
| `floorHeightM` | number | **Yes** | Height of one floor, in metres. More than 0 |
| `parapetHeightM` | number or `null` | **Yes** | Parapet height in metres. **`null` = no parapet.** `0` is rejected |
| `slopeDeg` | number | **Yes** | 0 for a flat roof, up to 60 |
| `northBearingDeg` | number | **Yes** | 0 to under 360. The clockwise angle from the sketch's "up" to true north, read from the compass photo |
| `multiLevel` | boolean | No | `true` when the roof has more than one level |
| `edges` | array | No | `[{ "label": "A", "lengthM": 10.2 }, …]`. Each edge of the roof in order, going round. With **3 or more edges** the sketch becomes optional |
| `diagonals` | array | No | `[{ "from": "A-B", "to": "C-D", "lengthM": 11.23 }]`. Corner-to-corner checks. `from` and `to` are up to 16 characters |

## B.7 `obstacles[]`

Anything that casts shade or takes space: stair room, tank, neighbouring building, tree, and so on.

| Field | Type | Required | Rule |
| --- | --- | --- | --- |
| `kind` | enum | **Yes** | `STAIR`, `TANK`, `NEIGHBOUR`, `TREE`, `BOX`, `VENT`, `SKYLIGHT`, `PILLAR`, `WALKWAY`, `OTHER` |
| `name` | string | **Yes** | For example "Water tank 1000 L". Up to 120 characters |
| `widthM`, `depthM`, `heightM` | number | **Yes** | Each more than 0, in metres |
| `heightSource` | enum | **Yes** | `MEASURED`, `MARKER_PHOTO` (read from a photo with the 1 m marker), `ESTIMATED`, `UNKNOWN` |
| `distanceFromCornerM` | object | No | `{ "corner": "A", "alongEdgeM": 1.5, "inwardM": 0.6 }`. `corner` is one of A–H; both distances are 0 or more |
| `onRoof` | boolean | No | `false` for ground obstacles (neighbour, tree). Default `true` |

Each obstacle needs a photo in slot `OBSTACLE_<n>`, where n is its position in this list, starting at 1 (B.11).

## B.8 `survey`

| Field | Type | Required | Rule |
| --- | --- | --- | --- |
| `scheduledAt` | time | No | When the visit was booked |
| `completedAt` | time | **Yes** | When the survey was finished |
| `engineer.erpUserId` | string | **Yes** | PVERP's id for the site engineer |
| `engineer.name` | string | **Yes** | |
| `engineer.mobile` | string | **Yes** | |

## B.9 `electrical`

| Field | Type | Required | Rule |
| --- | --- | --- | --- |
| `earthingSurface` | enum | **Yes** | `SOIL`, `ROCK`, `CONCRETE`, `OTHER` |
| `lightningArrester` | enum | **Yes** | `STANDARD`, `ESE`, `NONE` |
| `dbToRoofDistanceM` | number | **Yes** | Cable distance from the distribution board to the roof, in metres. More than 0 |
| `discom` | string | No | For example "WBSEDCL", "CESC" |
| `consumerNumber` | string | No | Up to 60 characters |
| `sanctionedLoadKw` | number | No | More than 0, or `null` |
| `connectionPhase` | enum | No | `SINGLE`, `THREE` |
| `meterType` | string | No | For example "Electronic, single phase" |
| `averageMonthlyUnitsKwh` | number | No | From the bill. More than 0, or `null` |
| `inverterLocation` | string | No | Where the inverter will hang |
| `acCableRunM` | number | No | Inverter to DB, in metres. More than 0, or `null` |

## B.9a `backup`: power cuts and backup (optional)

Send it for a `HYBRID` or `OFF_GRID` system, or whenever the site has power cuts. Leave it out (or send `null`) when the survey did not ask. Every field is optional and may be `null` (not known). A survey without it works exactly as before.

```json
"backup": {
  "cutsPerDay": 2, "cutHoursPerDay": 1.5, "cutTimes": ["EVENING"], "backupHoursWanted": 4, "criticalLoadW": null,
  "criticalLoads": [{ "what": "Fan", "watts": 75, "qty": 4, "hours": 4 }, { "what": "Fridge", "watts": 200, "qty": 1, "hours": 4 }],
  "existingInverterBattery": true, "existingDg": false, "batteryLocation": "Under the ground-floor stairs", "batteryToInverterM": 2
}
```

| Field | Type | Required | Rule |
| --- | --- | --- | --- |
| `cutsPerDay` | number | No | 0–24. Power cuts on a usual day. `0` = none |
| `cutHoursPerDay` | number | No | 0–24. Total hours without power on a usual day |
| `cutTimes` | array | No | Any of `MORNING` (06–10), `DAY` (10–16), `EVENING` (17–22), `NIGHT` (22–06) |
| `backupHoursWanted` | number | No | 0–72. How long the backup should last |
| `criticalLoadW` | number | No | Total watts to keep running in a cut. More than 0, or `null`. Used when `criticalLoads` is empty |
| `criticalLoads` | array | No | Up to 40 of `{ "what": "Fan", "watts": 75, "qty": 4, "hours": 4 }`: `what` 1–60 characters, `watts` more than 0, `qty` a whole number 1–100, `hours` 0–24 |
| `existingInverterBattery` | boolean | No | An inverter with a battery is already there |
| `existingDg` | boolean | No | A diesel generator is already there |
| `batteryLocation` | string | No | Where the battery can go, up to 300 characters |
| `batteryToInverterM` | number | No | Battery-to-inverter cable run in metres. More than 0, or `null` |

A photo of the existing inverter or battery goes in `EXTRA_INVERTER_BATTERY` (B.11).

## B.10 `additional`: everything else in PVERP's form

Send every other answer from the survey form here, so nothing the engineer wrote is lost. The designer sees it as a table.

```json
"additional": {
  "Roof access": "Through the staircase",
  "Shadow seen at 3 pm": true,
  "Brands the customer asked about": ["Waaree", "Premier"],
  "Load details": { "AC units": 2, "Pump (HP)": 1.5, "Geyser": true },
  "Lead source": "Facebook ad"
}
```

- **Keys** are PVERP's own question labels, 1–80 characters.
- **Values** can be:
  - text (up to 2,000 characters), a number, `true`/`false` or `null`;
  - a list of those (up to 100 items);
  - **one level** of grouping: an object whose values are of the kinds above.
- At most 200 entries, and 64 KB in total.
- **PHP:** an empty PHP array encodes as `[]`, not `{}`. Leave `additional` out when it is empty, or send `(object)[]`.

## B.11 Files: photos, sketch, bill, video

Every file is one entry in `files[]`:

| Field | Type | Rule |
| --- | --- | --- |
| `slot` | string | Which photo this is. See the table below |
| `type` | enum | `PHOTO`, `SKETCH`, `VIDEO`, `DOCUMENT`. Must match the slot |
| `url` | string or `null` | A signed **https** link the designer's browser can open, made fresh on every call and valid for **at least 1 hour**. `null` = the file is not available yet |
| `mimeType` | string | For example `image/jpeg`, `application/pdf`, `video/mp4` |
| `sizeBytes` | integer | File size |
| `sha256` | string | Optional. 64 hex characters |

### Slots

| Slot | Type | Required |
| --- | --- | --- |
| `ROOF_CORNER_1` … `ROOF_CORNER_4` | PHOTO | **Yes** |
| `HORIZON_NORTH`, `HORIZON_EAST`, `HORIZON_SOUTH`, `HORIZON_WEST` | PHOTO | **Yes** |
| `COMPASS` | PHOTO | **Yes** |
| `DB_METER` | PHOTO | **Yes** |
| `ELECTRICITY_BILL` | DOCUMENT | **Yes** |
| `SKETCH` | SKETCH | **Yes**, unless `roof.edges` has 3 or more edges |
| `OBSTACLE_1`, `OBSTACLE_2`, … (one per obstacle) | PHOTO | **Yes** |
| `OBSTACLE_1_B`, `OBSTACLE_1_C`, … (more photos of an obstacle) | PHOTO | No |
| `WALKAROUND` | VIDEO | Recommended |
| `EXTRA_<NAME>`, for example `EXTRA_METER_CLOSEUP` (`<NAME>` = A–Z, 0–9, `_`, up to 24 characters) | any | No. Any other photo or document |

- **Size limits:** 25 MB for a photo, sketch or document; 300 MB for a video. Photos of about 1600 px on the long side are enough.
- **Each slot once.** A second photo of the same thing goes in an `_B` slot or an `EXTRA_` slot.
- **Not copied.** The designer's browser opens each link straight from PVERP; the portal only downloads photos into memory for a moment when an AI draft runs (later), and never keeps them.

---

# Checklist for the PVERP developer

**Part A: calls to the portal**
- [ ] Key and secret kept on the server only; every call made from the server.
- [ ] Signature checked against the test vector; the exact signed text is sent; the server clock uses NTP.
- [ ] `designId` saved against the survey; the status shown in PVERP (A.3, A.4 or status events).
- [ ] For more work on a design: `POST …/reopen` (A.9). For a new design id for the same survey: `"replaces"` (A.10), and the new design id saved too. No `-R1` suffixes on survey ids (A.12).
- [ ] One survey, one project: the project is made only from the request whose `superseded` is `false` (`current.designId`), once `current.status` is `APPROVED` or `FINAL_READY`. Superseded requests are ignored (A.13).
- [ ] Optional: a new `Idempotency-Key` (UUID) for each new create / reopen / cancel, the same key on its retries (A.11).
- [ ] On `5xx` or a timeout, the same body resent; on `400`, the listed fields shown to the user.
- [ ] Webhook: signature checked, repeated `eventId`s ignored, `2xx` within 10 s, files downloaded.
- [ ] WhatsApp (A.8a): `2xx` only once the message is accepted for sending, within 15 s; codes never written to PVERP's own logs.

**Part B: PVERP's site-survey endpoint**
- [ ] Every call checked for a valid signature; anything else refused with `401`.
- [ ] All URLs (site-survey, webhook, sales-team) and file links on PVERP's domain, https; other file hosts given to the admin.
- [ ] The server's outgoing IP address(es) given to the admin for the lock.
- [ ] The whole survey answered within 20 s: metres, not feet; `null` or nothing, **never `0`**, for things that do not exist (no parapet → `"parapetHeightM": null`).
- [ ] Fresh https links for every photo, video and document, valid for at least 1 hour.
- [ ] Every other answer from the survey form included in `additional`.
- [ ] The URL given to the portal admin, with `{erpSurveyId}` where the id goes.
- [ ] The site-survey endpoint answers every design id of a survey, including a new one made with `replaces` (B.1).

# Trying it

1. Ask the portal admin for a key and secret.
2. Build the site-survey endpoint (Part B) and give its URL to the admin.
3. Edit `sample-design-request.json` with a real `erpSurveyId`, and run either example:

```bash
EVG_API_KEY=evg_live_… EVG_SIGNING_SECRET=… php send-design-request.php sample-design-request.json
```

```bash
EVG_API_KEY=evg_live_… EVG_SIGNING_SECRET=… node send-design-request.mjs sample-design-request.json
```

4. The request appears on the portal under **Design requests**. Open it: the survey, measurements, photos and video come straight from PVERP.
5. Cancel test requests afterwards with `POST /design-requests/{designId}/cancel`.

# The older full-survey call

`POST /surveys` (described in [`../erp-api.md`](../erp-api.md)) still works. It sends the whole survey with its files, and the portal keeps a copy of everything. PVERP should use design requests instead.
