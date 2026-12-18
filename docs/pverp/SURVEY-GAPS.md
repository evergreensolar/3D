# Site survey: what PVERP's own report has, and how to send it to the portal

For PVERP's developer. PVERP's downloaded "Site survey report" PDF has everything in the right place. The JSON that PVERP's
site-survey endpoint sends the portal (`GET …/api/external/evergreen-design/requests/{designId}`, see
`DESIGN-REQUEST-API.md` Part B) is close to the agreed format, but it does not pass the portal's checks yet. Some values
also arrive changed, and some fields are missing. Until it passes, the portal shows the survey in a "lenient" layout:
the designer can read it, but the portal's checks, the 3D roof model and AI drafting cannot use it.

This note goes through PVERP's report section by section and says where each item belongs in the agreed JSON. The
numbers below are examples, not a real customer's data.

## 0. What PVERP's live answer sends today (checked December 2026), and what is left

An anonymised copy of a real answer (same keys and numbers, invented names and links) is kept in the portal's tests as
`tests/fixtures/pverp-survey-shape.json`. The portal now shows all of it, in PVERP's report order: survey and people,
customer and request, system, roof, measurements, earthing, electrical, cabling, PVERP's quotation (items, warranty and
"Panels: 6 × 620 Wp = 3.72 kWp · Inverter: 3.6 kW" worked out from the item lines), then photos, drawing, videos and the bill.
Nothing is hidden: anything the portal does not place is listed under "Other fields from PVERP".

### Three fields stop it passing the agreed format

Only these fail the portal's check (`lib/erp/schema.ts`), so the checks, 3D roof model and AI drafting stay off:

| Field | Rule in the portal | What to send |
| --- | --- | --- |
| `roof.slopeDeg` | A number from 0 to 60. **Required; `null` is not accepted.** | `0` for a flat RCC roof (this survey: "RCC (with roof thickness)"), otherwise the measured angle in degrees |
| `roof.northBearingDeg` | A number from 0 up to (not including) 360. **Required; `null` is not accepted.** | The compass reading in degrees (read from the compass photo). If the surveyor has not measured it, the field has to be added to PVERP's form: there is no "unknown" value |
| `electrical.dbToRoofDistanceM` | A number in metres, more than 0. Required. | The cable distance from the distribution board to the roof. Not in PVERP's form today |

### Values in the wrong unit (sent as metres from a feet box)

**Parapet: PVERP's parapet boxes take millimetres but are labelled "ft".** The surveyor types 800 (mm) and 150 (mm);
PVERP reads them as feet and sends 243.84 and 45.72 m. Please change the label to **mm** and send metres
(mm ÷ 1000): `0.8` and `0.15`. Until then the portal reads these two parapet values back as mm and shows
"800 mm (0.8 m)" and "150 mm thick (0.15 m)", with a small note saying what PVERP sent. Nothing else is read this way.

| Sent | Is | Means | Send |
| --- | --- | --- | --- |
| `roof.parapetHeightM`: `243.84` | 800 ft | 800 mm (the box is in mm, labelled ft) | `0.8` |
| `additional["Parapet wall width (m)"]`: `45.72` | 150 ft | the parapet wall's **thickness**, 150 mm (same box) | `additional["Parapet thickness (m)"]`: `0.15` |
| `additional["Staircase room"]["Height (m)"]`: `0.76` | 2.5 ft | a stair room is at least head height: 2.5 m was probably meant | check with the surveyor |

Floor height (8 ft → `2.44`) and the four cable lengths (20, 38, 34 and 19 ft → `6.1`, `11.58`, `10.36`, `5.79` m) are
converted correctly. The water tank (1.5 × 1.25 ft → `0.46` × `0.38`) is converted correctly from feet; whether feet
was meant is the question in section 4. The cable lengths now carry the unit in the key
("AC cable length (m)"), so the portal no longer says they came without one. `electrical.acCableRunM` and
`additional["AC cable length (m)"]` carry the same number: sending it once in `electrical.acCableRunM` is enough.

### Water tank and staircase: send them as obstacles

They come as `additional["Water tank"]` and `additional["Staircase room"]` (height and width only). The 3D model, shade
check and AI read only `obstacles[]` (today `[]`): send each as an obstacle with width, depth and height in metres (section 4).

### Still missing compared with PVERP's own PDF

- **Preferred date** (`additional["Preferred date"]`) — not sent.
- **Site incharge**, **survey team**, **report submitted by** and the **survey contacts** line (section 3) — not sent.
  Only `survey.engineer` is.
- **Survey location text and plus code** (`additional["Survey location"]`) — not sent; only `customer.lat` / `lng`.
- **Sales person's mobile.** `request.requestedBy` already carries the sales person's **name** and
  `request.requested.requestedBy.erpUserId` their PVERP id; the portal joins them into one person ("Sales person
  (requested by)") and takes the mobile from its synced sales team. Please also send the mobile:
  `"requestedBy": { "erpUserId": "…", "name": "…", "mobile": "…" }`.

### Photo and video links

The files are on `pverp.s3.ap-south-1.amazonaws.com` and on a Cloudflare R2 host (`<bucket>.<account>.r2.cloudflarestorage.com`).
With the PVERP lock on (a domain set under Design requests → ERP connection), the portal opens files only on PVERP's
domain and the listed extra hosts, so these links show "not opened" until an admin adds **exactly**
`pverp.s3.ap-south-1.amazonaws.com` and `<account>.r2.cloudflarestorage.com` to "Other hosts PVERP keeps photos / files
on". The design-request page names the host to add. Wide entries such as `amazonaws.com` or `r2.cloudflarestorage.com`
are refused, because they would let in anybody's files.

## 1. Units: metres, never feet (the parapet example)

Every length in the agreed format is in **metres**, and the key name says so (`…M`). Convert from what the surveyor typed
**using the unit they meant**, not the unit the form field happens to show.

Example: the surveyor typed parapet wall **"800 × 150"** in PVERP's parapet boxes, which take **mm** but are labelled
feet (confirmed by Evergreen): **800 mm high and 150 mm thick**. PVERP's API took the label literally and sent:

```json
"parapetHeightM": 243.84
```

That is 800 ft converted to metres. The right value is:

```json
"parapetHeightM": 0.8
```

Please check both of these:

- **Form side:** the parapet, water tank and staircase fields should ask for a unit (mm / ft / m), or check the range
  (a parapet is normally 0.1 to 1.5 m; anything over 3 m is almost certainly a unit mistake).
- **API side:** before sending, reject or flag values outside sensible ranges: parapet over 3 m, floor height under 2 m or
  over 6 m, a tank or staircase room over 10 m in any direction.

For the parapet only, the portal now shows the value as mm ("800 mm (0.8 m)", with the note "PVERP sent 243.84 m (800
read as feet); PVERP's parapet box is in mm"). The stored answer is not changed, and the checks, 3D model and AI still
need the right number: PVERP has to send `0.8`. Other boxes (tank, staircase) still show a warning when a value looks wrong.

Floor height was converted correctly (8 ft → `"floorHeightM": 2.44`).

## 2. Section by section

| PVERP's report | Where it goes in the agreed JSON | Notes |
| --- | --- | --- |
| Customer name, address, mobile, email | `customer.name`, `customer.address`, `customer.mobile`, `customer.email` | Already sent |
| Survey location on map (place text, plus code, lat/lng) | `customer.lat`, `customer.lng`; the text and plus code in `additional["Survey location"]` | lat/lng are required and must not be 0 |
| Ref. (survey reference) | `erpSurveyId` | Already sent |
| Status (Completed) | `additional["Survey status"]` | |
| **Requested on** | `additional["Requested on"]` | ISO date, e.g. `"2026-12-01"` |
| **Preferred date** | `additional["Preferred date"]` | ISO date |
| Scheduled for | `survey.scheduledAt` | Already sent. ISO with offset |
| Completed on | `survey.completedAt` | Already sent. ISO with offset |
| Site engineer | `survey.engineer` `{ erpUserId, name, mobile }` | Already sent |
| **Site incharge** | `additional["People"]["Site incharge"]` | See section 3 |
| **Survey team** | `additional["People"]["Survey team"]` | A list of names |
| **Report submitted by** | `additional["People"]["Report submitted by"]` | |
| **Sales person** | `additional["Sales person"]` | See section 3 |
| **Survey contacts** (name, roles, mobile) | `additional["People"]` | See section 3 |
| System type | `system.type` | `ON_GRID`, `OFF_GRID` or `HYBRID` |
| Required capacity | `system.capacityKw` | Already sent |
| **Capacity in enquiry** | `additional["Capacity in enquiry (kW)"]` | A number |
| Structure required ("Man height") | `system.structureRequired` | `STANDARD`, `ELEVATED`, `FLUSH` or `CUSTOM`. "Man height" was sent as `ELEVATED`; also send PVERP's own words in `additional["Structure (as in PVERP)"]` so the designer sees exactly what was asked |
| Roof type, e.g. "RCC (with roof thickness)" | `roof.type` = `RCC`; the full text in `additional["Roof type (as in PVERP)"]` | |
| **Roof slope** | `roof.slopeDeg` | Required. `0` for a flat roof. PVERP's PDF prints "null°": send `0` if the roof is flat, otherwise the measured angle |
| Number of floors | `roof.floors` | Already sent |
| Floor height | `roof.floorHeightM` | Metres. Already right |
| (not in PVERP's report) | `roof.northBearingDeg` | **Required.** 0 to 359, read from the compass photo |
| **Shadow notes** | `additional["Shadow notes"]` | e.g. "no shadow". If a neighbour or tree shades the roof, also add it as an obstacle (`NEIGHBOUR` / `TREE`) |
| **Parapet wall** (height × thickness) | `roof.parapetHeightM`; thickness in `additional["Parapet thickness (m)"]` | Metres. `null` only when there is no parapet, never `0`. See section 1 |
| **Water tank** (height × width) | `obstacles[]` with `"kind": "TANK"` | See section 4. It is not sent today, so the 3D model and shade check do not see it |
| **Staircase** (height × width) | `obstacles[]` with `"kind": "STAIR"` | See section 4 |
| Earthing surface | `electrical.earthingSurface` | `SOIL`, `ROCK`, `CONCRETE` or `OTHER`. Already sent |
| **Earthing type** ("Cable") | `additional["Earthing type"]` | |
| Lightning arrester | `electrical.lightningArrester` | `STANDARD`, `ESE` or `NONE`. Already sent |
| (not in PVERP's report) | `electrical.dbToRoofDistanceM` | **Required.** Cable distance from the distribution board to the roof, metres, more than 0 |
| **AC cable length** | `electrical.acCableRunM` | Metres. Please confirm the unit: PVERP's report prints these four lengths without one |
| **DC cable length** | `additional["Cabling"]["DC cable length (m)"]` | Metres |
| **AC/DC earthing cable** | `additional["Cabling"]["AC/DC earthing cable (m)"]` | Metres |
| **Lightning arrester earthing cable** | `additional["Cabling"]["Lightning arrester earthing cable (m)"]` | Metres |
| Site photos (panel installation area, inverter position, main switch area, earthing installation, LA position, additional photos) | `files[]` | See section 5 |
| Drawings ("Back view") | `files[]`, slot `SKETCH` | Type `SKETCH` |
| Videos | `files[]`, slot `WALKAROUND` (and `EXTRA_VIDEO_2` …) | Type `VIDEO` |
| Voice remarks | `files[]`, slots `EXTRA_VOICE_1`, `EXTRA_VOICE_2` … | Type `DOCUMENT`, `mimeType` such as `audio/mp4` |
| Documents (electricity bill) | `files[]`, slot `ELECTRICITY_BILL` | Type `DOCUMENT` (a photo of the bill is fine: `mimeType` `image/jpeg`) |

`additional` (DESIGN-REQUEST-API.md B.10) takes PVERP's own labels as keys (1 to 80 characters). Values can be text, a
number, true/false, null, a list of those, or **one** level of grouping (an object whose values are of those kinds). So
`"People": { "Site incharge": "…", "Survey team": ["…", "…"] }` is fine. A person as an object *inside* a group
(`"People": { "Sales person": { "name": … } }`) is two levels and is refused. That is why the sales person below is its
own top-level `additional` entry.

## 3. People: site incharge, team, report submitted by, sales person

The user who looks at a design request needs to know who to call. PVERP's report shows these people, and the JSON should
carry all of them:

```json
"additional": {
  "Sales person": { "erpUserId": "S-0042", "name": "Sample Seller", "mobile": "9800000003" },
  "People": {
    "Site incharge": "Sample Engineer",
    "Survey team": ["Sample Engineer", "Sample Helper"],
    "Report submitted by": "Sample Engineer",
    "Sample Engineer": "Site incharge, Site engineer, Report submitted by · 9800000002",
    "Sample Helper": "Survey team · 9800000004"
  }
}
```

- **Sales person:** the salesperson who owns the lead, as `{ erpUserId, name, mobile }`. `erpUserId` is the same id PVERP
  uses in the sales-team sync, so the portal can match it to the salesperson's account.
- **Contacts:** one entry per person, with their roles and mobile, like PVERP's "Survey contacts" line.
- The site engineer stays in `survey.engineer` (required).

### The sales person on the design request itself (`requestedBy`)

PVERP's design request (`POST /design-requests`) today sends only the id of the user who asked:

```json
"requestedBy": { "erpUserId": "00000000-0000-4000-8000-000000000042" }
```

Please send the name and mobile too, so the designer sees who to call even before the portal knows that user:

```json
"requestedBy": { "erpUserId": "00000000-0000-4000-8000-000000000042", "name": "Sample Seller", "mobile": "9800000003" }
```

- `erpUserId` is the same id PVERP uses for that person in the sales-team list (pushed to `POST /api/erp/v1/users`
  or read by the portal every night).
- `name` is already in the request format (up to 120 characters). `mobile` is accepted (it is not an error to send it);
  the portal shows the mobile of its synced account for now.
- What the portal does now: it keeps the id with the request ("Requested by Sample Seller (PVERP user …)") and
  matches it to its synced sales team, so the design-request page shows a **Sales person** line with the name, a
  tap-to-call mobile, Sales / Channel partner and an "inactive" mark. Requests that came before this change are
  matched from the API log when the id there is readable. An id that is not in the synced team yet shows as
  "PVERP user … not in the synced sales team yet" until the next nightly sync (Admin → Sales team).
- People in the survey JSON sent with only an `erpUserId` (no name) are named the same way.

## 4. Measurements → obstacles

Every thing on the roof that takes space or casts shade is one entry in `obstacles[]`. The kinds are exactly:
`STAIR`, `TANK`, `NEIGHBOUR`, `TREE`, `BOX`, `VENT`, `SKYLIGHT`, `PILLAR`, `WALKWAY`, `OTHER`.
Width, depth and height are all in metres and required, each more than 0. If the form only has height × width, send
width as depth too and say so in `heightSource` / the name. Then add the obstacle's depth to the form.

The surveyor's "1.5 × 1.25" water tank and "2.5 × 2.9" staircase have no units. They were probably entered as metres;
PVERP's report prints "ft", but a 1.5 ft tank or a 2.5 ft staircase room is not possible. Please check with the surveyor.

```json
"obstacles": [
  { "kind": "TANK",  "name": "Water tank",     "widthM": 1.25, "depthM": 1.25, "heightM": 1.5, "heightSource": "MEASURED" },
  { "kind": "STAIR", "name": "Staircase room", "widthM": 2.9,  "depthM": 2.9,  "heightM": 2.5, "heightSource": "MEASURED",
    "distanceFromCornerM": { "corner": "A", "alongEdgeM": 0, "inwardM": 0 } }
]
```

Each obstacle needs a photo in slot `OBSTACLE_<n>` (n = its place in the list, from 1).

## 5. Photo slot names

PVERP's report labels map to slots like this (DESIGN-REQUEST-API.md B.11). The slot name is checked against a fixed
list: any other name (for example `PANEL_INSTALLATION_AREA`) is refused, so use `EXTRA_<NAME>` for PVERP's own photos
(`<NAME>`: capital letters, digits and `_`, at most 24 characters). The portal shows PVERP's slots under PVERP's own
labels: `EXTRA_PANEL_AREA` (or `EXTRA_PANEL_INSTALLATION_AREA`) "Panel installation area", `EXTRA_INVERTER_POSITION`
"Inverter position", `DB_METER` "Main switch area / DB & meter", `EXTRA_EARTHING` "Earthing installation",
`EXTRA_LA_POSITION` "Lightning arrester position", `EXTRA_SITE_<n>` "Additional photo n", `SKETCH` "Drawing",
`WALKAROUND` "Walk-around video", `EXTRA_VIDEO_<n>` "Video n", `ELECTRICITY_BILL` "Electricity bill". Any other
`EXTRA_<NAME>` shows as "Extra: name". The slots PVERP sends today (`EXTRA_PANEL_AREA`, `EXTRA_EARTHING`,
`EXTRA_SITE_1` …, `EXTRA_VIDEO_2` …) are fine as they are.

| PVERP's label | `slot` | `type` |
| --- | --- | --- |
| Panel installation area | `EXTRA_PANEL_AREA` (sent today) or `EXTRA_PANEL_INSTALLATION_AREA` (and the four `ROOF_CORNER_1` … `_4` photos, required) | `PHOTO` |
| Inverter position | `EXTRA_INVERTER_POSITION` | `PHOTO` |
| Main switch area | `DB_METER` (required) | `PHOTO` |
| Earthing installation | `EXTRA_EARTHING` (sent today) or `EXTRA_EARTHING_INSTALLATION` | `PHOTO` |
| Lightning arrester position | `EXTRA_LA_POSITION` | `PHOTO` |
| Compass photo | `COMPASS` (required) | `PHOTO` |
| Horizon photos north / east / south / west | `HORIZON_NORTH` … `HORIZON_WEST` (required) | `PHOTO` |
| Additional photo 1, 2, … | `EXTRA_SITE_1`, `EXTRA_SITE_2`, … (sent today; `EXTRA_ADDITIONAL_<n>` also reads) | `PHOTO` |
| Water tank / staircase | `OBSTACLE_1`, `OBSTACLE_2`, … (same order as `obstacles[]`) | `PHOTO` |
| Drawing ("Back view") | `SKETCH` (more: `EXTRA_SKETCH_2` …) | `SKETCH` |
| Electricity bill | `ELECTRICITY_BILL` (required) | `DOCUMENT` |
| Walk-around video | `WALKAROUND` | `VIDEO` |
| Voice remark | `EXTRA_VOICE_1`, … | `DOCUMENT` (`audio/…` mimeType) |

Every file also needs `mimeType` and `sizeBytes`, and a fresh https `url` valid for at least an hour. Each slot is used
once. If a required photo was not taken, leave it out: the designer sees it listed as missing.

## 6. Example: the whole answer (corrected)

This is PVERP's real answer shape (December 2026) with every point above fixed. Names, numbers and links are invented.
Changed from what PVERP sends today:

- `roof.slopeDeg` `0`, `roof.northBearingDeg` `12` and `electrical.dbToRoofDistanceM` `9` added.
- `roof.parapetHeightM` `0.8` (was `243.84`); `"Parapet thickness (m)"` `0.15` (was `"Parapet wall width (m)"` `45.72`).
- Water tank and staircase room moved from `additional` into `obstacles[]` with width, depth and height in metres, each
  with an `OBSTACLE_<n>` photo. (The sizes here are examples: send what the surveyor measured, in metres.)
- `"AC cable length (m)"` left out of `additional`: `electrical.acCableRunM` already carries it.
- `request.requestedBy` is the sales person `{ erpUserId, name, mobile }` (today only the name), and the same in
  `request.requested.requestedBy`.
- Preferred date, survey location / plus code and the people (site incharge, survey team, report submitted by) added.
- The required photos (four roof corners, four horizon photos, compass) included.

The portal's tests check this example: it passes `surveySchema` and `crossCheck` in `lib/erp/schema.ts` with no errors.
`designId`, `request` and `quotation` are not part of the agreed format; the portal shows them as sent. The quotation
`items` list is shortened to two lines.

```json
{
  "designId": "DR-2026-000004",
  "erpSurveyId": "SV-TEST-04",
  "customer": {
    "name": "SAMPLE CUSTOMER",
    "mobile": "9800000001",
    "email": "sample@example.com",
    "address": "SAMPLETOWN, 700001, Sample District",
    "lat": 22.51,
    "lng": 88.01
  },
  "system": {
    "type": "ON_GRID",
    "capacityKw": 3.72,
    "structureRequired": "ELEVATED"
  },
  "roof": {
    "type": "RCC",
    "floors": 2,
    "floorHeightM": 2.44,
    "parapetHeightM": 0.8,
    "slopeDeg": 0,
    "northBearingDeg": 12,
    "multiLevel": false,
    "edges": [],
    "diagonals": []
  },
  "obstacles": [
    { "kind": "TANK", "name": "Water tank", "widthM": 1.2, "depthM": 1.2, "heightM": 1, "heightSource": "MEASURED" },
    { "kind": "STAIR", "name": "Staircase room", "widthM": 2.6, "depthM": 2.4, "heightM": 2.5, "heightSource": "MEASURED" }
  ],
  "survey": {
    "scheduledAt": "2026-12-15T10:30:00+05:30",
    "completedAt": "2026-12-15T11:42:32+05:30",
    "engineer": {
      "erpUserId": "e0000000-0000-4000-8000-000000000001",
      "name": "Asha Engineer",
      "mobile": "9800000002"
    }
  },
  "electrical": {
    "earthingSurface": "SOIL",
    "lightningArrester": "STANDARD",
    "discom": "WBSEDCL",
    "connectionPhase": "SINGLE",
    "acCableRunM": 6.1,
    "dbToRoofDistanceM": 9
  },
  "notes": "No shadow on the roof.",
  "additional": {
    "Roof type (as surveyed)": "RCC (WITH ROOF THICKNESS)",
    "Structure required (as surveyed)": "Man height",
    "Shadow details": "no shadow",
    "Parapet thickness (m)": 0.15,
    "Earthing type": "CABLE",
    "AC/DC earthing length (m)": 10.36,
    "DC cable length (m)": 11.58,
    "Lightning arrester earthing cable (m)": 5.79,
    "Customer type": "DOMESTIC",
    "Monthly electricity bill (INR)": 2000,
    "Subsidy applied": false,
    "Site address (survey)": "SAMPLETOWN, Sample District, West Bengal",
    "Survey reference in PVERP": "SV-TEST-04",
    "Preferred date": "2026-12-15",
    "Survey location": "Sampletown, West Bengal · AB12+CD",
    "People": {
      "Site incharge": "Asha Engineer",
      "Survey team": [
        "Asha Engineer"
      ],
      "Report submitted by": "Asha Engineer",
      "Asha Engineer": "Site incharge, Site engineer, Report submitted by · 9800000002"
    }
  },
  "files": [
    { "slot": "ROOF_CORNER_1", "type": "PHOTO", "url": "https://pverp.s3.ap-south-1.amazonaws.com/…/roof_corner_1.jpg?X-Amz-Signature=…", "mimeType": "image/jpeg", "sizeBytes": 700000 },
    { "slot": "ROOF_CORNER_2", "type": "PHOTO", "url": "https://pverp.s3.ap-south-1.amazonaws.com/…/roof_corner_2.jpg?X-Amz-Signature=…", "mimeType": "image/jpeg", "sizeBytes": 700000 },
    { "slot": "ROOF_CORNER_3", "type": "PHOTO", "url": "https://pverp.s3.ap-south-1.amazonaws.com/…/roof_corner_3.jpg?X-Amz-Signature=…", "mimeType": "image/jpeg", "sizeBytes": 700000 },
    { "slot": "ROOF_CORNER_4", "type": "PHOTO", "url": "https://pverp.s3.ap-south-1.amazonaws.com/…/roof_corner_4.jpg?X-Amz-Signature=…", "mimeType": "image/jpeg", "sizeBytes": 700000 },
    { "slot": "HORIZON_NORTH", "type": "PHOTO", "url": "https://pverp.s3.ap-south-1.amazonaws.com/…/horizon_north.jpg?X-Amz-Signature=…", "mimeType": "image/jpeg", "sizeBytes": 700000 },
    { "slot": "HORIZON_EAST", "type": "PHOTO", "url": "https://pverp.s3.ap-south-1.amazonaws.com/…/horizon_east.jpg?X-Amz-Signature=…", "mimeType": "image/jpeg", "sizeBytes": 700000 },
    { "slot": "HORIZON_SOUTH", "type": "PHOTO", "url": "https://pverp.s3.ap-south-1.amazonaws.com/…/horizon_south.jpg?X-Amz-Signature=…", "mimeType": "image/jpeg", "sizeBytes": 700000 },
    { "slot": "HORIZON_WEST", "type": "PHOTO", "url": "https://pverp.s3.ap-south-1.amazonaws.com/…/horizon_west.jpg?X-Amz-Signature=…", "mimeType": "image/jpeg", "sizeBytes": 700000 },
    { "slot": "COMPASS", "type": "PHOTO", "url": "https://pverp.s3.ap-south-1.amazonaws.com/…/compass.jpg?X-Amz-Signature=…", "mimeType": "image/jpeg", "sizeBytes": 700000 },
    { "slot": "DB_METER", "type": "PHOTO", "url": "https://pverp.s3.ap-south-1.amazonaws.com/…/mainswitch-1.jpg?X-Amz-Signature=…", "mimeType": "image/jpeg", "sizeBytes": 734521 },
    { "slot": "EXTRA_PANEL_AREA", "type": "PHOTO", "url": "https://pverp.s3.ap-south-1.amazonaws.com/…/panel-area-1.jpg?X-Amz-Signature=…", "mimeType": "image/jpeg", "sizeBytes": 901234 },
    { "slot": "OBSTACLE_1", "type": "PHOTO", "url": "https://pverp.s3.ap-south-1.amazonaws.com/…/tank-1.jpg?X-Amz-Signature=…", "mimeType": "image/jpeg", "sizeBytes": 600000 },
    { "slot": "OBSTACLE_2", "type": "PHOTO", "url": "https://pverp.s3.ap-south-1.amazonaws.com/…/stair-1.jpg?X-Amz-Signature=…", "mimeType": "image/jpeg", "sizeBytes": 600000 },
    { "slot": "SKETCH", "type": "SKETCH", "url": "https://pverp.s3.ap-south-1.amazonaws.com/…/drawingBackView-1.jpg?X-Amz-Signature=…", "mimeType": "image/jpeg", "sizeBytes": 540000 },
    { "slot": "ELECTRICITY_BILL", "type": "DOCUMENT", "url": "https://pverp.s3.ap-south-1.amazonaws.com/…/bill-1.jpg?X-Amz-Signature=…", "mimeType": "image/jpeg", "sizeBytes": 480000 },
    { "slot": "WALKAROUND", "type": "VIDEO", "url": "https://example-account.r2.cloudflarestorage.com/…/walkaround.mp4?X-Amz-Signature=…", "mimeType": "video/mp4", "sizeBytes": 24500000 }
  ],
  "request": {
    "reference": "ENQ-00001",
    "status": "IN_PROGRESS",
    "requestedAt": "2026-12-15T06:41:58.276Z",
    "note": null,
    "requestedBy": {
      "erpUserId": "s0000000-0000-4000-8000-000000000077",
      "name": "Sunil Sales",
      "mobile": "9800000003"
    },
    "requested": {
      "roof": {
        "type": "RCC",
        "floors": 2
      },
      "system": {
        "type": "ON_GRID",
        "capacityKw": 3.72
      },
      "customer": {
        "lat": 22.51,
        "lng": 88.01,
        "name": "SAMPLE CUSTOMER",
        "email": "sample@example.com",
        "mobile": "9800000001",
        "address": "SAMPLETOWN, Sample District, West Bengal"
      },
      "erpSurveyId": "SV-TEST-04",
      "requestedBy": {
        "erpUserId": "s0000000-0000-4000-8000-000000000077",
        "name": "Sunil Sales",
        "mobile": "9800000003"
      }
    }
  },
  "quotation": {
    "number": "QT00000000001",
    "createdAt": "2026-12-16T04:37:01.515Z",
    "systemType": null,
    "capacityKw": null,
    "warrantyYears": 5,
    "scopeOfWork": {
      "customer": null,
      "ours": null
    },
    "items": [
      {
        "name": "DCR Sample 620 WP NTYPE TOPCON BIFACIAL DUAL GLASS SOLAR MODULE",
        "category": "DCR Solar Module",
        "specification": "620Wp N-Type TOPCon Bifacial | 132 Half-Cut Cells | 22.95% Efficiency",
        "description": "DCR Sample 620 WP module - 620Wp N-Type TOPCon Bifacial",
        "quantity": 6,
        "uom": "Nos",
        "warrantyMonths": null
      },
      {
        "name": "On-Grid Solar Inverter – 3.6 kWp, 1-Phase(SampleBrand)",
        "category": "On-Grid Solar Inverter",
        "specification": "Single-phase grid-connected inverter with 3.6 kWp rated AC output",
        "description": "On-Grid Solar Inverter – 3.6 kWp, 1-Phase",
        "quantity": 1,
        "uom": "Nos",
        "warrantyMonths": null
      }
    ]
  }
}
```

Every file also needs a fresh https `url` valid for at least an hour (shortened to `…` above). Video and voice files may
be added as `EXTRA_VIDEO_<n>` / `EXTRA_VOICE_<n>`.

## 7. Checklist

- [ ] All lengths in metres; the parapet boxes relabelled **mm** and sent as mm ÷ 1000 (800 → `0.8`, 150 → `0.15`),
      and anything else converted from the unit the surveyor meant. No parapet over 3 m, no floor under 2 m or over 6 m.
- [ ] `roof.slopeDeg` (0 when flat), `roof.northBearingDeg` (0–359, not null) and `electrical.dbToRoofDistanceM` sent.
- [ ] Water tank, staircase room and any other roof item in `obstacles[]` with width, depth and height in metres, and
      an `OBSTACLE_<n>` photo each.
- [ ] Sales person `{ erpUserId, name, mobile }`, site incharge, survey team, report submitted by and contacts in
      `additional`.
- [ ] `requestedBy` on the design request with `erpUserId`, `name` and `mobile` (not only the id); the same with the
      mobile in the survey answer's `request.requestedBy`.
- [ ] Requested on, preferred date, capacity in enquiry, shadow notes, earthing type and the cable lengths in
      `additional`, with the unit in the label.
- [ ] Every photo in a slot from section 5; unknown slot names replaced by `EXTRA_<NAME>`.
- [ ] Try it: open the design request on the portal. When the JSON is in the agreed format, the "notes for PVERP's
      developer" box disappears and the portal's own roof, obstacle and photo checks appear.
