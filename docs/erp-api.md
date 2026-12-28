# Evergreen Design Portal: ERP API (v1)

This document is for the ERP vendor. It covers how the ERP sends a completed site survey to the design portal, how it follows the design, and how it receives the final files once the customer approves.

**For the PVERP developer:** PVERP asks for designs with **design requests**: it sends the survey id and gets a design id to track; the survey itself stays in PVERP and the portal reads it live from PVERP's site-survey endpoint. Everything for that (both directions, every field, working PHP and Node examples, samples) is in [`pverp/DESIGN-REQUEST-API.md`](pverp/DESIGN-REQUEST-API.md). The full-survey push below (API 1) still works for an ERP that wants the portal to keep a copy.

**Base URL:** `https://<portal domain>/api/erp/v1`. The admin sees the exact URL under **Design requests → ERP connection**.

| # | Direction | Purpose | Call |
| --- | --- | --- | --- |
| 0 | ERP → portal | Ask for a design against a survey (details stay in the ERP); track and cancel it by design id | `POST /design-requests` · `GET /design-requests/{designId}` · `POST /design-requests/{designId}/cancel` |
| 0 | portal → ERP | Read one site survey live (never stored) | `GET <your site-survey URL>/{erpSurveyId}` |
| 1 | ERP → portal | Push a completed survey (the portal keeps a copy) | `POST /surveys` |
| 2 | ERP → portal | Status and current owner | `GET /surveys/{erpSurveyId}/status` · `GET /surveys?updatedSince=…` |
| 3 | portal → ERP | Final files after approval | `POST <your webhook URL>`, event `design.final_ready` |
| — | ERP → portal | Fresh download links for the final files | `GET /surveys/{erpSurveyId}/deliverables` |
| — | ERP → portal | Upload a file when you cannot give URLs | `POST /surveys/{erpSurveyId}/files` (multipart) |
| — | ERP → portal | Stop a survey | `POST /surveys/{erpSurveyId}/cancel` |
| 8 | ERP → portal | Sign a PVERP user in (no password) | `POST /sso` → open the returned link |
| 9 | ERP → portal | The sales team (push) | `POST /users` |
| 9 | portal → ERP | The sales team (nightly read) | `GET <your sales-team URL>` |
| 10 | ERP → portal | CRM status / owner of an inquiry | `POST /inquiries/{erpInquiryId}` |
| 11 | portal → ERP | Website enquiry, reassignment | `POST <your webhook URL>`, events `inquiry.created`, `inquiry.reassigned` |

## 1. Authentication and signing (every call)

The portal admin creates the connection and gives you two values. Keep both secret. Either can be rotated at any time.

- **API key**, sent as `Authorization: Bearer evg_live_…`
- **Signing secret**, used for the HMAC below

Every request also carries:

```
X-Timestamp: 1765031400                 (Unix seconds, now)
X-Signature: sha256=<hex>               HMAC-SHA256(secret, X-Timestamp + "." + raw body)
```

- For `GET` requests the body is empty, so you sign `"1765031400."`.
- For multipart uploads you sign the exact raw bytes you send.
- The portal rejects a timestamp more than 5 minutes from its clock, and returns `401`.
- Test vector: secret `secret`, timestamp `1700000000`, body `{}` →
  `sha256=b8569b78799ff9e3cbff0fc2d63a33a2b57f3282abd07c37ae5e8e7d79a5f163`

The webhook calls the portal sends you (API 3) carry the same two headers, signed with the same secret. Check them on every call.

**Lock to the ERP:** the admin can lock a connection to the ERP's domain and server addresses (Design requests → ERP connection → Lock to PVERP). Then the portal calls only https addresses on that domain (and opens file links only there or on the extra file hosts listed), and answers `403` to calls from any other address. Every call in and out is written to the API log (Admin → Logs).

**Rate limit:** 120 requests a minute per connection. Above that the portal answers `429` with a `Retry-After` header.

## 2. Common rules

- **Units:** lengths in **metres** and angles in degrees. Convert feet before sending (1 ft = 0.3048 m).
- **Times:** ISO 8601 with offset, for example `2026-09-15T22:12:00+05:30`. The portal answers in IST (`+05:30`).
- **Enums:** UPPER_SNAKE_CASE. The full lists are in section 3.
- **No zero placeholders.** A required number must be the measured value.
  - Where a thing does not exist, send `null` where the field allows it. For example, `parapetHeightM: null` means "no parapet".
  - `0` is rejected for a required number. The old survey report wrote "0 ft" for things nobody measured, and that is exactly what this rule stops.
- **Mobile numbers:** 10-digit Indian numbers. `98XXXXXXXX`, `+9198XXXXXXXX` and `098…` are all accepted.
- **Idempotency:** `erpSurveyId` is unique.
  - Sending the same survey again returns the original answer and creates nothing new.
  - The same id with **different content** returns `409`.
  - File URLs are not compared, because signed links change on every resend. Files are compared by slot, type, size and `sha256`.
- **Retries:** on `5xx` or a network error, send the same body again. Idempotency makes this safe.

## 3. API 1: push a survey

`POST /surveys`, with a JSON body of at most 1 MB. Files go as URLs, not inline.

```json
{
  "erpSurveyId": "81246CDC",
  "erpProjectId": "PRJ-2026-0412",
  "customer": { "name": "Customer Name", "mobile": "98XXXXXXXX", "email": null, "address": "Full site address, PIN", "lat": 22.5958, "lng": 88.2636 },
  "system": { "type": "ON_GRID", "capacityKw": 3.1, "structureRequired": "STANDARD" },
  "roof": {
    "type": "RCC", "floors": 2, "floorHeightM": 3.05, "parapetHeightM": 0.9, "slopeDeg": 0, "northBearingDeg": 12, "multiLevel": false,
    "edges": [{ "label": "A", "lengthM": 10.2 }, { "label": "B", "lengthM": 4.7 }],
    "diagonals": [{ "from": "A-B", "to": "C-D", "lengthM": 11.2 }]
  },
  "obstacles": [
    { "kind": "STAIR", "name": "Staircase room", "widthM": 3.7, "depthM": 2.6, "heightM": 2.4, "heightSource": "MEASURED",
      "distanceFromCornerM": { "corner": "A", "alongEdgeM": 0.0, "inwardM": 0.0 }, "onRoof": true }
  ],
  "survey": {
    "scheduledAt": "2026-09-12T05:30:00+05:30", "completedAt": "2026-09-15T22:12:00+05:30",
    "engineer": { "erpUserId": "E-117", "name": "Engineer Name", "mobile": "97XXXXXXXX" }
  },
  "electrical": { "earthingSurface": "SOIL", "lightningArrester": "STANDARD", "dbToRoofDistanceM": 14 },
  "files": [
    { "slot": "ROOF_CORNER_1", "type": "PHOTO", "url": "https://erp.example/f/abc?sig=…", "mimeType": "image/jpeg", "sizeBytes": 842113, "sha256": "…64 hex…" },
    { "slot": "WALKAROUND", "type": "VIDEO", "url": "https://…", "mimeType": "video/mp4", "sizeBytes": 52428800, "sha256": "…" }
  ]
}
```

### Fields

| Field | Rule |
| --- | --- |
| `erpSurveyId` | Required. 1–64 characters: letters, digits, `. - _ :` |
| `customer.lat`, `lng` | Required, not 0 |
| `system.type` | `ON_GRID`, `OFF_GRID`, `HYBRID` |
| `system.capacityKw` | Greater than 0 |
| `system.structureRequired` | `STANDARD`, `ELEVATED`, `FLUSH`, `CUSTOM` |
| `roof.type` | `RCC`, `TIN_SHED`, `ASBESTOS`, `TILED`, `OTHER` |
| `roof.floors` | 1 or more |
| `roof.floorHeightM` | Greater than 0 |
| `roof.parapetHeightM` | Greater than 0, or `null` when there is no parapet |
| `roof.slopeDeg` | 0–60 |
| `roof.northBearingDeg` | 0–359.9. The clockwise angle from the sketch's "up" to true north, from the compass photo |
| `roof.multiLevel` | Optional. `true` when the roof has more than one level |
| `roof.edges[]` | `{ label, lengthM > 0 }`. With 3 or more edges the sketch becomes optional |
| `obstacles[].kind` | `STAIR`, `TANK`, `NEIGHBOUR`, `TREE`, `BOX`, `VENT`, `SKYLIGHT`, `PILLAR`, `WALKWAY`, `OTHER` |
| `obstacles[].widthM`, `depthM`, `heightM` | Each greater than 0 |
| `obstacles[].heightSource` | `MEASURED`, `MARKER_PHOTO` (taken from a photo with the 1 m marker), `ESTIMATED`, `UNKNOWN` |
| `obstacles[].distanceFromCornerM` | Optional. `corner` is one of A–H; `alongEdgeM` and `inwardM` are 0 or more |
| `survey.completedAt` | Required |
| `survey.engineer` | Required. The portal gives this engineer mobile access to the survey |
| `electrical.earthingSurface` | `SOIL`, `ROCK`, `CONCRETE`, `OTHER` |
| `electrical.lightningArrester` | `STANDARD`, `ESE`, `NONE` |
| `electrical.dbToRoofDistanceM` | Greater than 0 |
| `electrical.discom`, `consumerNumber`, `meterType`, `inverterLocation` | Optional text |
| `electrical.sanctionedLoadKw`, `averageMonthlyUnitsKwh`, `acCableRunM` | Optional. Greater than 0, or `null` |
| `electrical.connectionPhase` | Optional. `SINGLE`, `THREE` |
| `backup` | Optional. Power cuts and backup needs, for a `HYBRID` / `OFF_GRID` system or any site with power cuts. Leave it out (or send `null`) when not asked. Every field inside is optional and may be `null`; see the next table |
| `notes` | Optional. The engineer's remarks, up to 4,000 characters |
| `additional` | Optional. Every other answer in the ERP's survey form: `{ "<label>": text, number, true/false, null, a list of those, or one level of grouping }`. At most 200 entries and 64 KB. Shown to the designer as a table; fields not in this list are otherwise dropped |
| `files[].type` | `PHOTO`, `SKETCH`, `VIDEO`, `DOCUMENT` |
| `files[].url` | A short-lived signed **https** link. The portal downloads the file and keeps its own copy. `null` means you will upload the file with the multipart call |
| `files[].sha256` | Recommended. The portal checks the downloaded bytes against it |

### `backup` (optional)

Added in December 2026. An ERP that does not send it needs no change. The designer uses it as the starting backup need of a hybrid design (battery size, backup hours, power-cut times) and for the battery cable length.

```json
"backup": {
  "cutsPerDay": 2, "cutHoursPerDay": 1.5, "cutTimes": ["EVENING"], "backupHoursWanted": 4, "criticalLoadW": null,
  "criticalLoads": [{ "what": "Fan", "watts": 75, "qty": 4, "hours": 4 }, { "what": "Fridge", "watts": 200, "qty": 1, "hours": 4 }],
  "existingInverterBattery": true, "existingDg": false, "batteryLocation": "Under the ground-floor stairs", "batteryToInverterM": 2
}
```

| Field | Rule |
| --- | --- |
| `backup.cutsPerDay` | 0–24. How many power cuts on a usual day. `0` = no cuts |
| `backup.cutHoursPerDay` | 0–24. Total hours without power on a usual day |
| `backup.cutTimes` | List of `MORNING` (06–10), `DAY` (10–16), `EVENING` (17–22), `NIGHT` (22–06). A value listed twice counts once |
| `backup.backupHoursWanted` | 0–72. How long the customer wants the backup to last |
| `backup.criticalLoadW` | Greater than 0, at most 500,000, or `null`. Total watts to keep running in a cut, when the loads are not listed one by one |
| `backup.criticalLoads[]` | Up to 40 of `{ what (1–60 characters), watts > 0 (at most 50,000), qty (whole number 1–100), hours 0–24 }`. When given, the design adds these up instead of `criticalLoadW` |
| `backup.existingInverterBattery`, `existingDg` | `true` / `false`. An inverter with a battery, or a diesel generator, is already at the site |
| `backup.batteryLocation` | Text, up to 300 characters. Where the battery can go |
| `backup.batteryToInverterM` | Greater than 0, at most 500, or `null`. Battery-to-inverter cable run, in metres |

A photo of the existing inverter or battery can go in the slot `EXTRA_INVERTER_BATTERY`.

### File slots

| Slot | Type | Required |
| --- | --- | --- |
| `ROOF_CORNER_1` … `ROOF_CORNER_4` | PHOTO | Yes |
| `HORIZON_NORTH`, `HORIZON_EAST`, `HORIZON_SOUTH`, `HORIZON_WEST` | PHOTO | Yes |
| `COMPASS` | PHOTO | Yes |
| `DB_METER` | PHOTO | Yes |
| `ELECTRICITY_BILL` | DOCUMENT | Yes |
| `SKETCH` | SKETCH | Yes, unless `roof.edges` has 3 or more edges |
| `OBSTACLE_<n>` (n = position in `obstacles`, from 1); extra photos `OBSTACLE_<n>_B`, `_C` … | PHOTO | Yes, one per obstacle |
| `WALKAROUND` | VIDEO | Recommended |
| `EXTRA_<NAME>` | any | No |

**Size limits:** 25 MB for a photo, sketch or document; 300 MB for a video. Photos of about 1600 px on the long side are enough.

### Answers

`202 Accepted`. A resend of the same survey also returns 202, with the original values.

```json
{ "portalSurveyId": "SV-2026-000123", "erpSurveyId": "81246CDC", "status": "RECEIVED", "route": "HUMAN", "routeReason": "RCC_SIMPLE",
  "routeNote": "RCC roof, simple shape. AI drafting is switched off, so it goes to the designer queue." }
```

**Routing:**

| `routeReason` | Meaning |
| --- | --- |
| `TIN_SHED` | Tin shed. Always goes to a designer |
| `ROOF_NOT_SUPPORTED` | Asbestos, tiled or other roof. Goes to a designer |
| `RCC_SIMPLE` | Plain RCC roof. Can go to AI drafting |
| `RCC_COMPLEX` | RCC roof with a neighbour or tree, or more than one level. AI draft plus a mandatory designer review |

`route` becomes `AI` for RCC roofs once AI drafting is switched on. Until then every survey goes to the designer queue (`route: "HUMAN"`).

| Code | Body |
| --- | --- |
| 400 | `{ error, errors: [{ field, message }] }`. `field` is a path such as `roof.edges[1].lengthM` or `files` |
| 401 | `{ error }`: bad key, signature or timestamp |
| 403 | `{ error }`: the call came from an address that is not the ERP's (the admin turned on the address lock) |
| 409 | `{ error, portalSurveyId }`: same id, different content |
| 413 | `{ error, slot, maxBytes }` |
| 429 | `Retry-After` header |
| 5xx | Retry with the same body |

The portal downloads the files in the background, retrying a few times.

- If a link has expired or a file cannot be read, the slot is marked failed and the site engineer gets a WhatsApp message asking for that photo.
- The engineer can then add the photo from the phone. **Make signed links valid for at least 1 hour.**

### Upload instead of a URL

`POST /surveys/{erpSurveyId}/files` as `multipart/form-data`, with fields `slot` and `file`. Sign the raw multipart body.

The answer is `{ slot, status: "STORED", sizeBytes, sha256 }`.

## 4. API 2: status and current owner

`GET /surveys/{erpSurveyId}/status`. Add `?include=history` to get the status history.

```json
{
  "erpSurveyId": "81246CDC", "portalSurveyId": "SV-2026-000123", "status": "DESIGN_IN_PROGRESS", "route": "HUMAN",
  "currentOwner": { "role": "DESIGNER", "name": "Designer Name" },
  "openQuestions": 0, "customerStatus": "NOT_SENT", "designVersion": 1, "portalProjectCode": "EGS-2026-0042", "customerLink": null,
  "updatedAt": "2026-09-16T10:40:00+05:30",
  "history": [{ "at": "2026-09-16T09:00:00+05:30", "status": "RECEIVED", "by": "erp" }]
}

`customerLink` is the link the customer opens (it asks for an OTP on their mobile); null until the design has been sent to the customer.
```

**Many surveys at once:** `GET /surveys?updatedSince=<ISO time>&status=<status>&limit=100`.

- The answer is `{ items: [ …same objects… ], hasMore, nextUpdatedSince }`.
- To keep a list in sync, poll this with `updatedSince = nextUpdatedSince`.
- Poll a single survey at most once a minute.

| `status` | Meaning | `currentOwner.role` |
| --- | --- | --- |
| `RECEIVED` | Stored | SYSTEM |
| `ROUTED_TO_HUMAN` | In the designer queue | DESIGN_HEAD |
| `AI_DRAFTING` | AI is building a draft (later) | AI |
| `WAITING_ENGINEER` | Waiting for the site engineer's answers (later) | SITE_ENGINEER |
| `AI_DRAFT_READY` | Draft ready for review (later) | DESIGNER |
| `DESIGN_IN_PROGRESS` | A designer is working on it | DESIGNER |
| `DESIGN_HEAD_REVIEW` | Final check (later) | DESIGN_HEAD |
| `SENT_TO_CUSTOMER` | With the customer | CUSTOMER |
| `REVISION` | Customer comments being worked in | DESIGNER |
| `APPROVED` | Approved on video call and OTP | — |
| `FINAL_READY` | Final files ready (API 3 sent, or fetch them from `/deliverables`) | SYSTEM |
| `CANCELLED` | Stopped | — |

`customerStatus` is one of `NOT_SENT`, `SENT`, `COMMENTS_PENDING`, `MEETING_BOOKED`, `APPROVED`. An unknown survey returns `404`.

## 5. API 3: final files (webhook to the ERP)

The admin enters your webhook URL in the portal. When the customer approves, the portal sends:

```json
{
  "event": "design.final_ready", "eventId": "evt_…", "sentAt": "2026-09-20T18:05:00+05:30",
  "erpSurveyId": "81246CDC", "portalSurveyId": "SV-2026-000123", "designVersion": 3,
  "approval": { "approvedAt": "2026-09-20T17:40:00+05:30", "recordHash": "sha256:…" },
  "summary": { "capacityKwp": 3.24, "panelCount": 6, "annualGenerationKwh": 4300, "structure": "…",
               "annualGenerationP90Kwh": 3920, "performanceRatio": 0.762, "specificYield": 1327,
               "annualGenerationP75Kwh": 4100, "annualGenerationP95Kwh": 3811,
               "performanceRatioP75": 0.726, "performanceRatioP90": 0.695, "performanceRatioP95": 0.675 },
  "files": [
    { "kind": "CUSTOMER_REPORT_PDF", "fileName": "EGS-2026-0042-design-v3.pdf", "mimeType": "application/pdf", "sizeBytes": 1234567, "sha256": "…", "downloadUrl": "https://…" },
    { "kind": "SLD", "fileName": "…-sld-v3.svg", "mimeType": "image/svg+xml", "…": "…" },
    { "kind": "BOM", "fileName": "…-bom-v3.csv", "mimeType": "text/csv", "…": "…" },
    { "kind": "ENGINEERING_JSON", "fileName": "…-engineering-v3.json", "mimeType": "application/json", "…": "…" }
  ]
}
```

**The summary:** `capacityKwp` and `panelCount` are the whole system: the module's Wp × all its panels, the size the customer sees. If a few panels are not in the strings, the package PDF and the design's page say so, `capacityInStringsKwp` gives the kWp in the strings (absent otherwise), and the units and `specificYield` are for that kWp. `annualGenerationKwh` is P50, the expected units of an average year (panels cleaned every 1–2 weeks) for the kWp connected in the design's strings. Optional, absent in older payloads: `annualGenerationP90Kwh` (P90, a poor year that comes about 1 year in 10), `performanceRatio` (PVsyst's PR: units at the meter ÷ sunlight on the panel plane × kWp) and `specificYield` (P50 kWh per kWp a year). Also optional, absent in payloads of designs approved before December 2026: `annualGenerationP75Kwh` and `annualGenerationP95Kwh` (units a year reached in 3 years of 4 and in 19 years of 20), and `performanceRatioP75`, `performanceRatioP90`, `performanceRatioP95`: the units of that year ÷ (an average year's sunlight on the panel plane × kWp). They are lower than `performanceRatio` because a poor year has less sun, not because the panels work worse. All of these count shade with its electrical effect on the strings, so designs in shade (a tower, a tree, a neighbour) give lower figures than designs processed before December 2026; designs without shade are the same. `structure` is how the panels stand, measured in the 3D model ("Elevated structure", "Low-rise structure", "Flush mount (on the roof / tin shed)"); designs processed before January 2027 could call panels lying on a thin tin sheet "Elevated structure". No field was added or removed for this: in the package PDF and on the design's page, panels that face more than one way are now written direction by direction ("10° facing E (101°): 120 panels · 10° facing W (281°): 60 panels").

**The files:**
- `CUSTOMER_REPORT_PDF`: the full design report, including the electrical pages (string plan, SLD, earthing and BOM).
- `SLD`: the single-line diagram on its own, as SVG.
- `BOM`: the indicative bill of materials, as CSV.
- `ENGINEERING_JSON`: the module, inverter, strings, kWp and BOM as data.

**What your webhook must do:**
- Check `X-Timestamp` and `X-Signature`.
- Answer `2xx` within **10 seconds**, then download the files.
- Check each file's `sha256`.
- **Ignore a repeated `eventId`.** The same event can arrive twice.

**Links and retries:**
- Download links work for **24 hours**. Get fresh ones with `GET /surveys/{erpSurveyId}/deliverables`, which returns the same body without `event`.
- If you do not answer `2xx`, the portal retries after 1 min, 5 min, 30 min, 2 h, 12 h and 24 h.
- After the last retry the delivery is marked failed and shown to the admin, who can resend it.

**Optional status events:** the admin can switch on `survey.status_changed`. It is sent on every status change, with the API 2 body plus `event`, `eventId` and `sentAt`. With it switched on, you do not need to poll.

## 6. Cancel

`POST /surveys/{erpSurveyId}/cancel` with an optional body `{ "reason": "Customer dropped" }`.

- The answer is the API 2 body with `status: "CANCELLED"`.
- An approved survey cannot be cancelled. It returns `409`.

## 7. Checklist for the ERP vendor

- [ ] Convert feet to metres. Send `null`, never `0`, for things that do not exist.
- [ ] Sign every request. Keep the server clock in sync (NTP).
- [ ] Give https download links that stay valid for at least 1 hour, with `sha256`.
- [ ] Store `portalSurveyId` against each survey.
- [ ] Show status and owner using API 2 (or status events).
- [ ] Webhook: check the signature, ignore repeated `eventId`s, answer 2xx within 10 s, download the files and verify each `sha256`.

## 8. Sign-in from PVERP (no password)

Sales and design staff never type a password on the portal: they click a quotation (or "Open Design Portal") in
PVERP and land on that page already signed in. Only the portal's admins keep a password (the admin switches this on
under **Design requests → ERP connection → Password sign-in for admins only**).

1. When the user clicks, **your server** (never the browser) calls:

```
POST /api/erp/v1/sso          (signed like every call)
{
  "user":   { "erpUserId": "U-102", "name": "Rahul Das", "email": "rahul@evergreen.in", "phone": "9830012345", "role": "SALES" },
  "target": { "erpInquiryId": "INQ-2026-0042" }
}
```

   - `user.erpUserId` is required. `name` and `email` are needed the first time a user comes (the portal creates them);
     later the id is enough. `role`: `SALES` (default), `DESIGNER`, `DESIGN_HEAD` or `CHANNEL_PARTNER` (a channel partner: sees only their own quotations, never in the round robin). The ERP can never sign anyone in as a
     portal admin, nor make anyone an admin.
   - `target` (optional, one of): `quoteId` (the portal's quote id), `erpInquiryId` (opens that inquiry's newest quotation,
     or the "new quotation" form for it), `erpSurveyId` (design team: opens that survey), or `path` (a portal page under
     `/team`). Default: salespeople → their quotations, design team → their dashboard.
   - Salespeople see only their own leads and quotations. Their portal is kept simple: **My leads** (their own customer
     link, what is waiting for them, every lead with where it came from) and **Quotes** — no design pages in the menu.
     Default landing: My leads (channel partners: their quotations).
   - Answer `201`: `{ "url": "https://<portal>/sso/Xk3…", "expiresInSec": 60 }`.
   - `403` the user is inactive on the portal (or is a site engineer); `404` unknown user without name/email; `409` the email is linked to another ERP user.

2. Send the browser to `url` (redirect or `window.open`). The link works **once, within 60 seconds**; it carries no
   customer data. Ask for a new one on every click. An expired link shows "go back to PVERP and click again".

## 9. The sales team

PVERP is the master of who is an active salesperson. Two ways — use either or both:

**Push** whenever it changes (and/or nightly): `POST /api/erp/v1/users`

```
{ "complete": true,
  "users": [ { "erpUserId": "U-102", "name": "Rahul Das", "email": "rahul@evergreen.in", "phone": "9830012345",
               "role": "SALES", "active": true, "inRotation": true }, … ] }
```

**Nightly read:** give the admin a URL; every night at 02:00 IST the portal calls `GET <that URL>` with the usual
`X-Timestamp` / `X-Signature` headers (empty body, signed with the same secret — check them) and expects the same JSON
(`complete` is taken as `true`).

- `active: false` switches the user off on the portal at once (they cannot sign in).
- The list can hold the design team too (`role: "DESIGNER"` / `"DESIGN_HEAD"`): they then sign in from PVERP the same way.
- Channel partners: `role: "CHANNEL_PARTNER"`. They reach only the quotation pages, see their own quotations and their CP earnings,
  and are never in the round robin. A complete list switches off only the kinds it contains (a list of salespeople never switches off channel partners).
- `complete: true` means "this is the whole team": a user linked to the ERP who is missing from the list is switched off —
  only for the roles the list contains (a list of salespeople never switches off designers). A complete list with no active salesperson is refused (protects against an empty export).
- `inRotation: false` keeps an active user (e.g. a sales manager) out of the round robin.
- Portal admins and site engineers are never changed by this list.
- Answer: `{ "created": 1, "updated": 7, "deactivated": 1, "reassigned": 4, "skipped": [] }`.

**Read the team back:** `GET /api/erp/v1/users` (signed like every call, empty body) — the sales team as the portal
sees it, so you can check who is active without keeping a second list:

```
{ "summary": { "ids": 12, "active": 10, "inactive": 2, "inRotation": 9, "channelPartners": 1, "signedInLast7Days": 7, "fromPverp": 12 },
  "users": [ { "erpUserId": "U-102", "name": "Rahul Das", "email": "rahul@evergreen.in", "phone": "+919830012345", "role": "SALES",
               "active": true, "inRotation": true, "fromPverp": true, "firstSeenAt": "…", "lastSignInAt": "…", "lastInPverpListAt": "…",
               "openLeads": 4, "leadsThisMonth": 6, "fromOwnLinkThisMonth": 2, "approvedThisMonth": 1 }, … ] }
```

Nobody creates salesperson IDs by hand: the first **Connect** click (section 8) makes the account.

**Each salesperson's own customer link.** Every salesperson has a personal quotation link (`https://<portal>/quote/<code>`,
shown on their home page with Copy / WhatsApp / QR). A customer who starts a quotation from it becomes **that
salesperson's lead** — no round robin — and `inquiry.created` carries `"leadSource": "LINK"` with that salesperson. An unknown,
renewed or switched-off link still works for the customer but the lead goes round robin. A customer who already has an
open quotation keeps it (and its salesperson).

**Round robin.** Every enquiry made on the website (and every quotation the ERP creates without a salesperson) goes to
the next active salesperson in turn. When a salesperson is switched off, their open leads go round robin to the others
(each one is sent to you as `inquiry.reassigned`) — except leads your CRM has marked `LOST`, `WON`, `CLOSED`, `DEAD`,
`CONVERTED`, `CANCELLED` or `DUPLICATE` (section 10), which stay as they are.

## 10. CRM status and owner of an inquiry

`POST /api/erp/v1/inquiries/{erpInquiryId}` — `{ "status": "LOST", "salesperson": { "erpUserId": "U-105" }, "note": "Went with another vendor" }`

- Both fields are optional. `status` is your CRM status in UPPER_SNAKE_CASE (any value; the ones listed above close the lead).
- `salesperson` moves the inquiry's quotations to that user (PVERP decides; the portal follows).
- `404` when no quotation has this inquiry id, or the salesperson is not an active portal user (push the team first).

## 11. Website enquiries into your inquiry dashboard

Sent to the same webhook URL, signed the same way, retried like API 3.

- **`inquiry.created`** — a customer started a quotation on the website. Body:
  `{ event, eventId, sentAt, source: "WEBSITE", portalQuoteId, quoteCode, customer: { name, salutation, mobile, email, address, language },
  requestedKw, totalInclGst, salesperson: { name, email, phone, erpUserId }, leadSource, assignedAt, createdAt, staffUrl }`.
  `leadSource`: `LINK` (the salesperson's own link), `ROUND_ROBIN`, `WEBSITE` (nobody in the rotation), `ERP` or `STAFF`.
  **Answer `2xx` with `{ "erpInquiryId": "<your id>" }`** — the portal stores it, and every later event (and your section 10 calls)
  use it.
- **`inquiry.reassigned`** — the same body with the new `salesperson`, `previousSalesperson` and your `erpInquiryId`.
- `quote.finalized`, `quote.converted`, `quote.cancelled` (docs/3d-quotation) follow as before.

Checklist: create the inquiry in your CRM under `salesperson.erpUserId`, ignore repeated `eventId`s, answer within 10 s.
