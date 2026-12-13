# Site Survey API: PVERP → Evergreen Design Portal

> **বাংলায় সংক্ষেপে:** সাইট সার্ভে শেষ হলে PVERP-এর সার্ভার এই API-তে একটা কল করে সার্ভের সব তথ্য পাঠাবে: গ্রাহক, ছাদের মাপ, বাধা, ইলেকট্রিক্যাল, ছবি, ভিডিও, বিল, আর ফর্মের বাকি সব কিছু। ডিজাইন পোর্টাল সার্ভেটা ডিজাইনারের কাছে পাঠিয়ে দেবে। এরপর PVERP যেকোনো সময় স্ট্যাটাস জানতে পারবে। গ্রাহক ডিজাইন অ্যাপ্রুভ করলে ফাইনাল ফাইলগুলো PVERP-এ পৌঁছে যাবে।

This document is complete on its own: everything a developer needs to send a site survey from PVERP is here. For the other PVERP links (sign-in, sales team, inquiries), see [`../erp-api.md`](../erp-api.md).

**Files in this folder:**

| File | What it is |
| --- | --- |
| `SITE-SURVEY-API.md` | This document |
| `sample-survey.json` | A complete, valid survey body with every field filled in |
| `send-survey.php` | Working PHP example (PHP 7.4+, curl): sign, send, retry, read the status |
| `send-survey.mjs` | The same in Node.js 18+, with no packages |

Both examples were run against the portal and accepted.

---

## 1. How it works

```
PVERP                                          Design Portal
─────                                          ─────────────
Engineer finishes the survey
  │
  ├─ POST /surveys  (all details + file links) ──►  stores it, answers 202 + portalSurveyId
  │                                                 downloads the photos/videos in the background
  │                                                 puts the survey in the designer queue
  │
  ├─ GET /surveys/{id}/status  (any time)      ──►  status + who has it now
  │
  │  ◄── webhook  design.final_ready  ──────────    customer approved: PDF report, SLD, BOM, data
  │
  └─ POST /surveys/{id}/cancel  (if dropped)   ──►  stops it
```

**Base URL**

```
https://design.evergreensolar.co.in/api/erp/v1
```

Every call goes **server to server**. Never call it from a browser or the mobile app, because the API key and secret must stay on the PVERP server.

## 2. Getting the key and secret

1. A portal admin opens **Surveys → ERP connection** and creates a connection named "PVERP".
2. The portal shows two values **once**:
   - **API key**, which starts with `evg_live_`;
   - **Signing secret**, 64 hex characters.
3. Store both in PVERP's server configuration (environment variables or a secrets store). Never commit them to code.
4. On the same page the admin can also:
   - enter PVERP's **webhook URL**, for section 7;
   - rotate either value at any time.

## 3. Signing every request

Every request carries three headers:

```
Authorization: Bearer evg_live_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
X-Timestamp:   1765031400                      ← Unix time in seconds, now
X-Signature:   sha256=<hex>                    ← HMAC-SHA256(secret, X-Timestamp + "." + raw body)
```

- **Sign the exact bytes you send.** Build the JSON text once, sign that text, and send that same text. If you re-encode the JSON after signing, the signature will not match.
- For `GET` the body is empty, so you sign `"1765031400."`, ending in the dot.
- For a multipart upload, sign the raw multipart body.
- The timestamp must be within **5 minutes** of the portal's clock. Keep the server clock in sync with NTP.

**PHP**

```php
$ts  = (string) time();
$sig = 'sha256=' . hash_hmac('sha256', $ts . '.' . $body, $secret);
```

**Node.js**

```js
const ts = String(Math.floor(Date.now() / 1000));
const sig = "sha256=" + crypto.createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");
```

**Test vector.** Check your code against this before you call the portal:
- secret `secret`, timestamp `1700000000`, body `{}`
- result: `sha256=b8569b78799ff9e3cbff0fc2d63a33a2b57f3282abd07c37ae5e8e7d79a5f163`

**Rate limit:** 120 requests a minute per connection. Above that the answer is `429` with a `Retry-After` header, in seconds.

## 4. Send a survey: `POST /surveys`

- **Headers:** `Content-Type: application/json` plus the three headers above.
- **Body:** JSON, at most **1 MB**.
- **Files:** sent as download links, not inside the JSON (section 5).

### Rules for every field

- **Units:** lengths in **metres**, angles in **degrees**. Convert feet first: `metres = feet × 0.3048`. For example, 10 ft 6 in = 10.5 ft = 3.2 m.
- **Never send `0` as "not measured".** A required number must be the measured value. Where a thing does not exist or is not known, send `null` (only where the table says `null` is allowed) or leave the field out.
- **Times:** ISO 8601 with offset, for example `2026-12-12T12:40:00+05:30`.
- **Enums:** exactly as listed, in UPPER_SNAKE_CASE.
- **Mobile numbers:** 10-digit Indian numbers. `98XXXXXXXX`, `+9198XXXXXXXX` and `098XXXXXXXX` are all accepted.
- **Unknown fields are ignored.** Anything the tables below do not list must go in `additional` (section 4.8), or it is lost.

### 4.1 Top level

| Field | Type | Required | Rule |
| --- | --- | --- | --- |
| `erpSurveyId` | string | **Yes** | PVERP's survey id. 1–64 characters: letters, digits, `.` `-` `_` `:`. Unique, and makes resends safe (section 6) |
| `erpProjectId` | string | No | PVERP's project or inquiry id, up to 64 characters |
| `customer` | object | **Yes** | Section 4.2 |
| `system` | object | **Yes** | Section 4.3 |
| `roof` | object | **Yes** | Section 4.4 |
| `obstacles` | array | **Yes** | Section 4.5. Send `[]` when the roof is clear |
| `survey` | object | **Yes** | Section 4.6 |
| `electrical` | object | **Yes** | Section 4.7 |
| `notes` | string | No | The engineer's remarks, as written. Up to 4,000 characters |
| `additional` | object | No | Everything else in PVERP's survey form. Section 4.8 |
| `files` | array | **Yes** | Photos, sketch, bill, video. Section 5 |

### 4.2 `customer`

| Field | Type | Required | Rule |
| --- | --- | --- | --- |
| `name` | string | **Yes** | Up to 120 characters |
| `mobile` | string | **Yes** | 10-digit Indian mobile |
| `email` | string | No | A valid email, or `null` |
| `address` | string | **Yes** | Full site address with PIN, up to 500 characters |
| `lat`, `lng` | number | **Yes** | Site location in decimal degrees, for example `22.5958`, `88.2636`. Must not be 0 |

### 4.3 `system`

| Field | Type | Required | Values |
| --- | --- | --- | --- |
| `type` | enum | **Yes** | `ON_GRID`, `OFF_GRID`, `HYBRID` |
| `capacityKw` | number | **Yes** | Planned size in kW. More than 0 |
| `structureRequired` | enum | **Yes** | `STANDARD`, `ELEVATED`, `FLUSH`, `CUSTOM` |

### 4.4 `roof`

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

### 4.5 `obstacles[]`

Anything that casts shade or takes space: stair room, tank, neighbouring building, tree, and so on.

| Field | Type | Required | Rule |
| --- | --- | --- | --- |
| `kind` | enum | **Yes** | `STAIR`, `TANK`, `NEIGHBOUR`, `TREE`, `BOX`, `VENT`, `SKYLIGHT`, `PILLAR`, `WALKWAY`, `OTHER` |
| `name` | string | **Yes** | For example "Water tank 1000 L". Up to 120 characters |
| `widthM`, `depthM`, `heightM` | number | **Yes** | Each more than 0, in metres |
| `heightSource` | enum | **Yes** | `MEASURED`, `MARKER_PHOTO` (read from a photo with the 1 m marker), `ESTIMATED`, `UNKNOWN` |
| `distanceFromCornerM` | object | No | `{ "corner": "A", "alongEdgeM": 1.5, "inwardM": 0.6 }`. `corner` is one of A–H; both distances are 0 or more |
| `onRoof` | boolean | No | `false` for ground obstacles (neighbour, tree). Default `true` |

Each obstacle needs a photo in slot `OBSTACLE_<n>`, where n is its position in this list, starting at 1 (section 5).

### 4.6 `survey`

| Field | Type | Required | Rule |
| --- | --- | --- | --- |
| `scheduledAt` | time | No | When the visit was booked |
| `completedAt` | time | **Yes** | When the survey was finished |
| `engineer.erpUserId` | string | **Yes** | PVERP's id for the site engineer |
| `engineer.name` | string | **Yes** | |
| `engineer.mobile` | string | **Yes** | The portal texts this number if a photo is missing, and the engineer can add it from the phone |

### 4.7 `electrical`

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

### 4.8 `additional`: everything else in PVERP's form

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

## 5. Files: photos, sketch, bill, video

Every file is one entry in `files[]`:

| Field | Type | Rule |
| --- | --- | --- |
| `slot` | string | Which photo this is. See the table below |
| `type` | enum | `PHOTO`, `SKETCH`, `VIDEO`, `DOCUMENT`. Must match the slot |
| `url` | string or `null` | A signed **https** link the portal can download from the internet, valid for **at least 1 hour**. `null` = you will upload the file yourself (section 5.1) |
| `mimeType` | string | For example `image/jpeg`, `application/pdf`, `video/mp4` |
| `sizeBytes` | integer | File size |
| `sha256` | string | Recommended. 64 hex characters. The portal checks the downloaded bytes against it |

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
- **Failed downloads.** The portal downloads files in the background and retries. If a link has expired, the slot is marked failed and the engineer gets an SMS to add that photo from the phone.

### 5.1 Uploading a file instead of a link

When PVERP cannot give a download link:

1. Send `"url": null` for that slot in the survey.
2. After the `202`, upload the file:

```
POST /surveys/{erpSurveyId}/files
Content-Type: multipart/form-data
fields:  slot = ROOF_CORNER_1
         file = (the file)
```

- Sign the raw multipart body.
- Answer: `{ "slot": "ROOF_CORNER_1", "status": "STORED", "sizeBytes": 842113, "sha256": "…" }`.

## 6. Answers and errors

**`202 Accepted`:** stored. Save `portalSurveyId` against the survey in PVERP.

```json
{
  "portalSurveyId": "SV-2026-000123",
  "erpSurveyId": "81246CDC",
  "status": "RECEIVED",
  "route": "HUMAN",
  "routeReason": "RCC_SIMPLE",
  "routeNote": "RCC roof, simple shape. AI drafting is switched off, so it goes to the designer queue."
}
```

| Code | Meaning | What PVERP should do |
| --- | --- | --- |
| `202` | Stored, or the same survey was already stored (same answer again) | Save `portalSurveyId` |
| `400` | Validation failed: `{ "error", "errors": [{ "field": "roof.parapetHeightM", "message": "…" }] }` | Show the messages to the user and fix those fields. Do not retry unchanged |
| `401` | Wrong key, wrong signature, or clock more than 5 minutes off | Check the key, the secret, the signing and NTP |
| `409` | This `erpSurveyId` was already sent with **different** content: `{ "error", "portalSurveyId" }` | A corrected survey needs a new `erpSurveyId` (for example `81246CDC-2`), or ask the designer |
| `413` | Body over 1 MB, or a file over its limit: `{ "error", "slot", "maxBytes" }` | Send files as links; make the file smaller |
| `429` | Too many requests | Wait for `Retry-After` seconds |
| `5xx` or network error | Temporary | **Send the same body again**, with a new timestamp and signature, after 2 s, 4 s, 8 s, … |

**Resending is safe.** The same `erpSurveyId` with the same content never creates a second survey. File links are not compared, because signed links change on every resend; files are compared by slot, type, size and `sha256`.

## 7. After sending

**Status of one survey:** `GET /surveys/{erpSurveyId}/status`. Add `?include=history` for the full history.

```json
{
  "erpSurveyId": "81246CDC", "portalSurveyId": "SV-2026-000123", "status": "DESIGN_IN_PROGRESS", "route": "HUMAN",
  "currentOwner": { "role": "DESIGNER", "name": "Designer Name" },
  "openQuestions": 0, "customerStatus": "NOT_SENT", "designVersion": 1, "portalProjectCode": "EGS-2026-0042",
  "updatedAt": "2026-12-13T10:40:00+05:30"
}
```

| `status` | Meaning |
| --- | --- |
| `RECEIVED` | Stored |
| `ROUTED_TO_HUMAN` | In the designer queue |
| `DESIGN_IN_PROGRESS` | A designer is working on it |
| `SENT_TO_CUSTOMER` | The design is with the customer |
| `REVISION` | The customer's comments are being worked in |
| `APPROVED` | The customer approved |
| `FINAL_READY` | Final files are ready (webhook sent; links also at `/deliverables`) |
| `CANCELLED` | Stopped |

`AI_DRAFTING`, `WAITING_ENGINEER`, `AI_DRAFT_READY` and `DESIGN_HEAD_REVIEW` appear later, once AI drafting is switched on.

**Many surveys at once:**
- Call `GET /surveys?updatedSince=<ISO time>&status=<status>&limit=100`.
- The answer is `{ items: [ … ], hasMore, nextUpdatedSince }`.
- Poll with `updatedSince = nextUpdatedSince`, at most once a minute.

**Status by webhook instead of polling:**
- The admin can switch on `survey.status_changed` events.
- They go to PVERP's webhook URL with the status body plus `event`, `eventId` and `sentAt`.

**Cancel:**
- Call `POST /surveys/{erpSurveyId}/cancel` with the body `{ "reason": "Customer dropped" }`.
- An approved survey cannot be cancelled: the answer is `409`.

**Final files (webhook `design.final_ready`).** When the customer approves, the portal POSTs to PVERP's webhook URL. The webhook:

- **Is signed** with the same two headers. Check them.
- **Must answer `2xx` within 10 seconds,** then download the files.
- **Carries download links** for:
  - `CUSTOMER_REPORT_PDF`, the full design report;
  - `SLD`, the single-line diagram;
  - `BOM`, the bill of materials as CSV;
  - `ENGINEERING_JSON`, modules, inverter, strings and kWp.
- **Links work for 24 hours.** Fresh ones: `GET /surveys/{erpSurveyId}/deliverables`.
- **Can arrive twice.** Ignore a repeated `eventId`.
- **Is retried** after 1 min, 5 min, 30 min, 2 h, 12 h and 24 h when PVERP does not answer `2xx`.

The full webhook body is in [`../erp-api.md`](../erp-api.md#5-api-3-final-files-webhook-to-the-erp).

## 8. Checklist for the PVERP developer

- [ ] Key and secret kept on the server only; every call made from the server.
- [ ] Signature checked against the test vector; the exact signed text is sent; the server clock uses NTP.
- [ ] Feet converted to metres. `null` or nothing, **never `0`**, for things that do not exist or were not measured (no parapet → `"parapetHeightM": null`).
- [ ] All required photo slots sent, plus one `OBSTACLE_<n>` photo per obstacle, plus `SKETCH` unless 3 or more edges are given.
- [ ] File links are https, reachable from the internet, valid for 1 hour or more, with `sha256`.
- [ ] Every other answer from PVERP's survey form sent in `additional` (and `notes`).
- [ ] `portalSurveyId` saved; status shown in PVERP (poll or status webhook).
- [ ] On `5xx` or a timeout, the same body resent; on `400`, the listed fields shown to the user.
- [ ] Webhook: signature checked, repeated `eventId`s ignored, `2xx` within 10 s, files downloaded and `sha256` checked.

## 9. Trying it

1. Ask the portal admin for a key and secret.
2. Edit `sample-survey.json`:
   - a new `erpSurveyId`, such as `TEST-1`;
   - real file links from PVERP's storage.
3. Run either example:

```bash
EVG_API_KEY=evg_live_… EVG_SIGNING_SECRET=… php send-survey.php sample-survey.json
```

```bash
EVG_API_KEY=evg_live_… EVG_SIGNING_SECRET=… node send-survey.mjs sample-survey.json
```

4. The survey appears on the portal under **Surveys**, with all the details and the photos.
5. Ask the admin to cancel test surveys afterwards, or send `POST /surveys/TEST-1/cancel`.
