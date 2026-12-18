# Site survey: what PVERP's own report has, and how to send it to the portal

For PVERP's developer. PVERP's downloaded "Site survey report" PDF has everything in the right place. The JSON that PVERP's
site-survey endpoint sends the portal (`GET …/api/external/evergreen-design/requests/{designId}`, see
`DESIGN-REQUEST-API.md` Part B) is close to the agreed format, but it does not pass the portal's checks yet. Some values
also arrive changed, and some fields are missing. Until it passes, the portal shows the survey in a "lenient" layout:
the designer can read it, but the portal's checks, the 3D roof model and AI drafting cannot use it.

This note goes through PVERP's report section by section and says where each item belongs in the agreed JSON. The
numbers below are examples, not a real customer's data.

## 1. Units: metres, never feet (the parapet example)

Every length in the agreed format is in **metres**, and the key name says so (`…M`). Convert from what the surveyor typed
**using the unit they meant**, not the unit the form field happens to show.

Example: the surveyor typed parapet wall **"800 × 150"** in a field labelled feet. They clearly meant **800 mm high and
150 mm thick**: no parapet is 800 ft high. PVERP's API took the label literally and sent:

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

The portal now shows a warning when it sees this ("243.84 m looks like 800 entered as feet; 800 mm = 0.80 m is likely"),
but it never changes the number itself. PVERP has to send the right one.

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
(`<NAME>`: capital letters, digits and `_`, at most 24 characters). The portal shows `EXTRA_PANEL_INSTALLATION_AREA`
as "Extra: panel installation area".

| PVERP's label | `slot` | `type` |
| --- | --- | --- |
| Panel installation area | `EXTRA_PANEL_INSTALLATION_AREA` (and the four `ROOF_CORNER_1` … `_4` photos, required) | `PHOTO` |
| Inverter position | `EXTRA_INVERTER_POSITION` | `PHOTO` |
| Main switch area | `DB_METER` (required) | `PHOTO` |
| Earthing installation | `EXTRA_EARTHING_INSTALLATION` | `PHOTO` |
| Lightning arrester position | `EXTRA_LA_POSITION` | `PHOTO` |
| Compass photo | `COMPASS` (required) | `PHOTO` |
| Horizon photos north / east / south / west | `HORIZON_NORTH` … `HORIZON_WEST` (required) | `PHOTO` |
| Additional photo 1, 2, … | `EXTRA_ADDITIONAL_1`, `EXTRA_ADDITIONAL_2`, … | `PHOTO` |
| Water tank / staircase | `OBSTACLE_1`, `OBSTACLE_2`, … (same order as `obstacles[]`) | `PHOTO` |
| Drawing ("Back view") | `SKETCH` (more: `EXTRA_SKETCH_2` …) | `SKETCH` |
| Electricity bill | `ELECTRICITY_BILL` (required) | `DOCUMENT` |
| Walk-around video | `WALKAROUND` | `VIDEO` |
| Voice remark | `EXTRA_VOICE_1`, … | `DOCUMENT` (`audio/…` mimeType) |

Every file also needs `mimeType` and `sizeBytes`, and a fresh https `url` valid for at least an hour. Each slot is used
once. If a required photo was not taken, leave it out: the designer sees it listed as missing.

## 6. Example: the whole answer

```json
{
  "erpSurveyId": "SV-SAMPLE-01",
  "erpProjectId": "PRJ-SAMPLE-01",
  "customer": { "name": "Sample Customer", "mobile": "9800000001", "email": null, "address": "12 Test Lane, Sampletown, West Bengal 700001", "lat": 22.51, "lng": 88.31 },
  "system": { "type": "ON_GRID", "capacityKw": 3.72, "structureRequired": "ELEVATED" },
  "roof": { "type": "RCC", "floors": 2, "floorHeightM": 2.44, "parapetHeightM": 0.8, "slopeDeg": 0, "northBearingDeg": 12, "multiLevel": false },
  "obstacles": [
    { "kind": "TANK", "name": "Water tank", "widthM": 1.25, "depthM": 1.25, "heightM": 1.5, "heightSource": "MEASURED" },
    { "kind": "STAIR", "name": "Staircase room", "widthM": 2.9, "depthM": 2.9, "heightM": 2.5, "heightSource": "MEASURED" }
  ],
  "survey": {
    "scheduledAt": "2026-12-15T10:30:00+05:30",
    "completedAt": "2026-12-15T11:40:00+05:30",
    "engineer": { "erpUserId": "E-0007", "name": "Sample Engineer", "mobile": "9800000002" }
  },
  "electrical": { "earthingSurface": "SOIL", "lightningArrester": "STANDARD", "dbToRoofDistanceM": 9, "discom": "WBSEDCL", "connectionPhase": "SINGLE", "acCableRunM": 20 },
  "notes": "No shadow on the roof.",
  "additional": {
    "Survey status": "Completed",
    "Requested on": "2026-12-14",
    "Preferred date": "2026-12-15",
    "Survey location": "Sample place, West Bengal · AB12+CD",
    "Capacity in enquiry (kW)": 3.72,
    "Structure (as in PVERP)": "Man height",
    "Roof type (as in PVERP)": "RCC (with roof thickness)",
    "Shadow notes": "no shadow",
    "Parapet thickness (m)": 0.15,
    "Earthing type": "Cable",
    "Sales person": { "erpUserId": "S-0042", "name": "Sample Seller", "mobile": "9800000003" },
    "People": {
      "Site incharge": "Sample Engineer",
      "Survey team": ["Sample Engineer"],
      "Report submitted by": "Sample Engineer",
      "Sample Engineer": "Site incharge, Site engineer, Report submitted by · 9800000002"
    },
    "Cabling": { "DC cable length (m)": 38, "AC/DC earthing cable (m)": 34, "Lightning arrester earthing cable (m)": 19 }
  },
  "files": [
    { "slot": "ROOF_CORNER_1", "type": "PHOTO", "url": "https://pverp.example.com/f/rc1.jpg?sig=…", "mimeType": "image/jpeg", "sizeBytes": 812345 },
    { "slot": "DB_METER", "type": "PHOTO", "url": "https://pverp.example.com/f/main-switch.jpg?sig=…", "mimeType": "image/jpeg", "sizeBytes": 734521 },
    { "slot": "EXTRA_PANEL_INSTALLATION_AREA", "type": "PHOTO", "url": "https://pverp.example.com/f/panel-area.jpg?sig=…", "mimeType": "image/jpeg", "sizeBytes": 901234 },
    { "slot": "EXTRA_INVERTER_POSITION", "type": "PHOTO", "url": "https://pverp.example.com/f/inverter.jpg?sig=…", "mimeType": "image/jpeg", "sizeBytes": 655432 },
    { "slot": "OBSTACLE_1", "type": "PHOTO", "url": "https://pverp.example.com/f/tank.jpg?sig=…", "mimeType": "image/jpeg", "sizeBytes": 600000 },
    { "slot": "OBSTACLE_2", "type": "PHOTO", "url": "https://pverp.example.com/f/stair.jpg?sig=…", "mimeType": "image/jpeg", "sizeBytes": 600000 },
    { "slot": "SKETCH", "type": "SKETCH", "url": "https://pverp.example.com/f/back-view.jpg?sig=…", "mimeType": "image/jpeg", "sizeBytes": 540000 },
    { "slot": "ELECTRICITY_BILL", "type": "DOCUMENT", "url": "https://pverp.example.com/f/bill.jpg?sig=…", "mimeType": "image/jpeg", "sizeBytes": 480000 },
    { "slot": "EXTRA_VOICE_1", "type": "DOCUMENT", "url": "https://pverp.example.com/f/remark.m4a?sig=…", "mimeType": "audio/mp4", "sizeBytes": 120000 }
  ]
}
```

(The `files` list above is shortened: send every photo, including the other roof corners, the four horizon photos and
the compass photo.)

## 7. Checklist

- [ ] All lengths in metres; the parapet (and anything else from a feet/mm field) converted from the unit the surveyor
      meant. No parapet over 3 m, no floor under 2 m or over 6 m.
- [ ] `roof.slopeDeg` (0 when flat), `roof.northBearingDeg` and `electrical.dbToRoofDistanceM` sent.
- [ ] Water tank, staircase room and any other roof item in `obstacles[]` with width, depth and height in metres, and
      an `OBSTACLE_<n>` photo each.
- [ ] Sales person `{ erpUserId, name, mobile }`, site incharge, survey team, report submitted by and contacts in
      `additional`.
- [ ] `requestedBy` on the design request with `erpUserId`, `name` and `mobile` (not only the id).
- [ ] Requested on, preferred date, capacity in enquiry, shadow notes, earthing type and the cable lengths in
      `additional`, with the unit in the label.
- [ ] Every photo in a slot from section 5; unknown slot names replaced by `EXTRA_<NAME>`.
- [ ] Try it: open the design request on the portal. When the JSON is in the agreed format, the "notes for PVERP's
      developer" box disappears and the portal's own roof, obstacle and photo checks appear.
