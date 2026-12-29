# Evergreen Solar — Design Portal

Replaces hand-made 3D walkthrough videos. The design team uploads the SketchUp export; the portal
turns it into a 3D page with real sun and shadows plus a PDF report, and the customer opens it on
their phone with an OTP. No app and no account are needed.

**Status:** all three phases of [`docs/PLAN.md`](docs/PLAN.md) are built: upload → processing → 3D viewer with
sun/shadow simulation → PDF + QR → customer link with OTP → send by WhatsApp/email; comments, meetings and video calls;
approval on video.

---

## 1. Quick start

Requirements: Node 20+ (22 recommended) and a **MySQL 8 / MariaDB 10.6+** database. No environment variables are needed.

```bash
npm install
npm run build
npm start          # then open the site in a browser
```

The first visit opens **/setup**. It asks for the database host, name, username and password, the site
address, and your admin login. It then creates all the tables and logs you in. Settings are saved in
`~/.evergreen-portal/config.json`, outside the app folder, so they survive redeploys. Later database changes
are applied automatically every time the server starts.

**Processing** (shading, snapshots, PDF) runs in the designer's browser on the project page right after
an upload, so no special server software is needed. Keep the page open for the ~30 seconds it takes.
On a VPS you can also run `npm run worker` (needs Chromium) to process uploads on the server instead.
The server only sends the uploaded file (streamed). The box shows how much of the model has come down
(`12 of 85 MB`) and a running clock. If the background thread goes silent for 3 minutes (out of memory, a file it
cannot open) it is stopped and the page tries once more itself; 5 minutes with no progress there marks the version
**Failed** with the step it stopped at, so **Try again** appears instead of an endless spinner. A tab that is
working sends a sign of life every minute; if it was closed or froze, another open tab takes the job over after
4 minutes.

For development with ready-made team users: put `DATABASE_URL="mysql://…"` and `SESSION_SECRET` in `.env`, then run
`npx prisma migrate deploy && npm run db:seed && npm run dev`. All seed users have the password `evergreen123`.

## 2. Testing Phase 1 — checklist

1. **Sign in** as the designer → *Projects* shows the demo project `EGS-2026-0001` (it is processed the first time you open it).
2. **Upload**: *+ New* → fill in the customer and system details → paste a Google Maps link to fill the coordinates →
   choose `public/samples/sample-rooftop.glb` (or your own SketchUp export) → *Upload & process*.
   The project page shows "Processing" and refreshes itself when it is done.
3. **3D viewer** on the project page:
   month slider, time slider, *Animate the day*, presets (21 Jun / 21 Dec / 20 Mar / 22 Sep).
   Shaded panels are tinted orange (partly) or red (mostly), with "N of 12 panels have shade · x% of panel area".
   Each panel is checked at 64 points. Thin parts within 15 cm of the panel surface (the module's own frame lip,
   clamps, the next module's frame) do not count as shade: in many 3D models the frame stands a few cm above the
   glass, which used to mark one edge point of every panel ("6 of 6 panels · 1.6 %") with no real shade.
   Walls, tanks and neighbours right beside a panel still count. The live viewer uses this at once; press
   **Re-process** to refresh the yearly table, generation figures and PDF of an older version.
   The *Shading* tab shows the monthly chart (tap a month to jump to it) and an hour × month table.
   **Shade-free area**: on the team page, the customer's link and the approved-design page a card opens by itself once
   the 3D is there: how many m² (and ft²) of the roof are at least 100 / 95 / 90 / 85 / 80 / 75 % shade-free, for the
   *RCC roof* and the *Tin shed* each, and for both together. On a phone it is a low sheet with the six figures (*More*:
   ft², total area, explanation). Close it with × or Esc; the small *Shade-free* button in the 3D opens it again, and the
   same figures stand at the top of the *Shading* tab. Details: "Shade-free area" below.
4. **PDF**: *Download PDF*. It has 5 pages: summary + QR → model views → shading at 9 AM / 12 noon / 3 PM for
   summer and winter → units lost to shade by month → expected generation (P50 / P90). A saved electrical design adds its own pages.
5. **Send to customer**: tick WhatsApp / email → *Send design to customer*. Check the terminal for the messages
   (all begin "Dear Mr./Mrs. …" or "Dear Sir/Ma'am"). The project status moves to *Sent to customer*.
6. **Customer link**: open the link in a private window or on your phone (same network: set `APP_URL` to your PC's
   LAN IP, e.g. `http://192.168.1.20:3000`) → *Send code on WhatsApp* → enter the code → the 3D design opens. Wrong codes are
   limited to 5 tries; resends have a 45 s cooldown, max 6 per hour. The session lasts 30 days on that phone.
7. **Edit details** (e.g. north rotation or coordinates) → the latest version is re-processed with new shading and a new PDF.

### Shade-free area

- **What it says.** A spot is "95 % shade-free" when it gets at least 95 % of the direct sun an unshaded spot gets in a
  year, at the height the panels stand. The list is cumulative: what counts for 95 % also counts for 90 %. "100 %" means
  that the loss rounds to 0 % (less than half a percent). The panels and their structure are left out as shade; tanks,
  stair room, parapet, trees and neighbours count. Places taken by tanks, rooms or the parapet are no free roof.
- **Which roof.** The surface the panels stand on, up to its edge, parapet or wall (a pipe or a kerb up to 35 cm is
  stepped over); also the parts without panels that surely belong to it: the other side of a ridge, a terrace running
  into a shed, a shed with walls (or called one) standing on the terrace. Panels that reach past the roof's edge, or
  stand over a tank or a deck, belong to the surface their legs end on. A roof without panels at another height is left
  out (it can be the neighbour's), and so is everything named "Neighbour…", "Terrain", "Ground" or "Map".
  **Not to be told from the model:** a neighbour's roof without such a name that touches this one at the same height (or
  with a gap of less than 20 cm), and a shed whose top edge meets the roof's edge. They look just like an own annex and are
  counted. Name the neighbour's building "Neighbour" in SketchUp, or leave a gap of 20 cm.
- **Roof or ground.** A roof has walls, posts or a floor below it, or is named as a roof, has a parapet, or carries panels
  lying on a slope. Panels on the ground: the ground within 3 m of them, called "Ground". When it can't be told (a bare,
  nameless slab without a house) there is no figure and no card.
- **RCC roof or Tin shed.** In this order: the team's correction (*Shading* tab on the team page, "Kind of roof"), the
  Design Studio drawing, names in the model ("Tin shed", "RCC slab", SketchUp's corrugated or concrete materials), the
  shape (4° or more, a corrugated sheet, or panels lying on a slight slope: tin; level with a raised structure: RCC), and
  the survey's roof type when the site has one kind of roof. Where these disagree or say nothing it is just "Roof"
  ("Other roof" beside a named one). An unnamed tin sheet that is almost level (under 4°) under a raised structure looks
  like RCC: name it, or correct it. A correction belongs to one version of the design; the last one saved counts.
  Corrections are kept in the project's event log, so an approved design, its PDF and its lock do not change.
- **Height.** Each surface is looked at from the height its panels stand at above it: half of its panels are lower, half
  higher; a surface without panels uses that of the surfaces of its kind that have some, else 0.3 m. The heat maps of the studio and of the viewer use the
  same heights (`panelHeights` in `lib/scene/shade-area.ts`), so the card and the colours agree.
- **A raised plot** more than twice as large as the roof, with the ground less than 2.6 m below its edge, is land, not a roof:
  it is not counted, and the heat map leaves it uncoloured and says so. The same shape without panels on the house, or a
  plot raised higher than that, can't be told from a roof: name it "Ground" or "Terrain".
- **Where it is worked out.** While processing (kept in the design's shading summary). Designs processed before that,
  approved ones too: once on the server, 3 minutes after the app starts, one at a time in a process of its own at low
  priority (`lib/processing/shade-area-store.ts`, `scripts/shade-area-child.ts`; under a second for a house). The result
  is a small file beside the 3D model (`model.glb.area.json`); the version, its figures and its PDF are not written. It is
  void when the place, north or the model changes. Until it is there, or when a model can't be opened there, the viewer
  works it out itself. The same `lib/scene/shade-area.ts` everywhere. After a change of the method raise `SHADE_AREA_REV`
  in `lib/scene/shade-area-result.ts`: results kept by an older one are then worked out again. `npm run build` makes the
  separate program (`scripts/build-shade-area.mjs`); without it only the viewer does the work.
  In the viewer's compressed model, materials that look the same are merged under one name, so there a material's name
  alone never names a roof: it then says "Roof".

Automated tests: `npm test` (all of `tests/`: sun and shade, generation, electrical design, studio, quotes, PVERP, logins …;
some need the database of `DATABASE_URL`). Type check: `npm run typecheck`.

## 3. What the designer enters vs. what is measured

The upload form asks only for the customer, the site location and the **panel rating (Wp)**; make/model are optional.
From the SketchUp model the portal measures the **number of panels** (→ system size = panels × Wp), **tilt and
direction**, and **structure height** (clear height under the panels → elevated / low-rise / flush). It then estimates
**generation**: units per year and per month, a typical-day output curve for each month, the units lost to shade, and the
difference between **cleaning regularly and never cleaning**. The model and its assumptions are in `lib/energy/model.ts`.

The new-project form can be pre-filled from a URL, for example when opened from the ERP:
`/team/projects/new?customerName=…&customerMobile=…&address=…&latitude=…&longitude=…&panelWattage=550`.

**PVERP's address, token and test mode.** On the ERP connection page: PVERP's base URL (the only thing to change when PVERP goes live; other URLs may be paths under it), PVERP's API token (sent as `Authorization: Bearer`, stored encrypted), and the site survey of a design request is read from `{base}/api/external/evergreen-design/requests/{designId}` unless a Site-survey URL is given. PVERP's answer is shown whatever its layout. Test mode (1/7/30 days, switches itself off): calls in need only the API key (no signature, any address — Postman works) and any host may be called.

**Small 3D models.** When a design is processed the stored model is made small on the server
(`lib/processing/optimize.ts`): duplicates merged, geometry compressed with meshopt (positions 16-bit: about
0.1 mm on a panel) and textures turned into WebP of at most 2048 px. Beside `model.glb` a gzipped copy
`model.glb.gz` is stored (about 5× smaller again); browsers that can unpack it (Chrome, Edge, Firefox, Safari 16.4+)
download that one, others the plain file. The uploaded original is never changed, and panels.json and the shading
stay as they are. Models processed before this are compressed once in the background, one at a time, 2 minutes after
the app starts (`lib/processing/modelfiles.ts`; the server log says `[models] … MB → … MB`). gzip runs on the thread
pool (it used to freeze every page for a second per model), and each model is marked while it is compressed: if the
server stops during that (out of memory), the next start only gzips that model, so a restart never repeats the crash.

**3D on slow office PCs (Admin → Logs → 3D loading).** The project page downloads the model itself in 4 MB parts
(`lib/net/fetchFile.ts`), three parts at a time: bytes shown ("12 of 40 MB"), a part with no data for 30 s is asked again for
the bytes still missing (5 tries without progress, then
an error with **Try again** instead of "Loading 3D design…" for ever), and the model is kept in the browser so the next
visit only checks that it is the same file. Browser processing uses the same download. Files are streamed with
backpressure. If a PC draws 3D without its graphics card (hardware acceleration off: "SwiftShader" / "Microsoft
Basic Render Driver"), the viewer uses lighter shadows and tells the user how to turn acceleration on. Every opening
on a team page is logged with download and opening time, browser, graphics, cores and memory, so a slow PC shows up
with its cause: *software graphics* → turn on Settings → System → "Use graphics acceleration when available"; slow
download with retries on some PCs only → an antivirus scanning HTTPS (add the site to its exceptions). Team pages show
a skeleton the moment a menu link is clicked (`app/team/loading.tsx`) while the server builds the page. A 3D that is
still not open after 60 s is logged at once as *still loading*, with how far the download got (people close the tab).

**Uploads on slow lines.** Model uploads (new project, revised model, Design Studio save, object and structure
library) go through `lib/net/uploadFile.ts`: a GLB / DAE is gzipped in the browser first (a SketchUp export often
shrinks 5–10×; the server unpacks it in `assembleUpload`, at most 1 GB), sent in 2 MB parts with byte progress
("Uploading 40% · 1.2 of 3.0 MB (packed from 28.4)"), and a part with no progress for 45 s is sent again (5 tries).

**Server speed (one Node process for everyone).** Anything heavy on the main thread freezes every page and download for every user, so:
- 3D model compression (after processing, and the one-time upgrade of old models) runs in its own process, `scripts/optimize-glb.mjs`, started by `lib/processing/optimize-child.ts` (low priority, one at a time, 1.5 GB limit, 10-minute limit). If it runs out of memory only that process stops and the model is kept uncompressed.
- The shade-free area of older designs is worked out the same way, in a process of its own (`lib/processing/shade-area-store.ts`: 1 GB, 5 minutes; a model that fails twice is left to the browser).
- Quote PDFs are kept for 10 minutes (`cachedQuotePdf`): opening the same quotation again is instant.
- The configurator catalogue is kept in memory for 30 s and dropped on every admin change (`invalidateCatalog`).
- Pages read only the columns they show (no design drafts, model JSON or quote snapshots on list pages); the home page's expected-generation figure is kept for 5 minutes; new indexes for the activity bell, quote lists, meetings, surveys and jobs.
- `/api/health` shows `longestPauseMs`: the longest freeze in the last 5–10 minutes. Under a few hundred ms is healthy.

The voice guide on the quote page is pre-recorded mp3 files (no text-to-speech runs anywhere), and the tape-photo reader loads only when the camera step is used: neither slows other pages.

**Loading indicator (`components/ui/ActivityIndicator.tsx`).** Whenever something the person asked for is on its way from the server — a page from a menu or link, the back button, a save, a button that calls the server — a thin animated bar runs along the top (at once for a page, after 0.12 s for anything else), and after about a second a small "Loading from the server…" badge with a turning sun appears at the bottom ("Still loading — the server is slow to answer…" after 8 s). Only requests that start within 1.5 s of a click, Enter / Space on a button, a form submit or the back button count, plus requests that follow straight on from those; automatic calls (autosave, status polls, background processing, upload parts, 3D downloads with their own progress, prefetching, logs) never show it — the list is `QUIET_REQUESTS`, and a page can add more with `quietRequests()`. `withLoader(promise)` marks any other wait.

**Click feedback for pages (`components/ui/NavFeedback.ts`, styles `app/styles/micro-nav.css`).** A link that opens another page here (nav item, menu row, card, tab, a Segmented switch rendered as links, any `<a>` or `<Link>`) is marked in the same frame as the click: `data-nav="pending"` + `aria-busy`, a short press and a dim, and where it fits a small spinner (right padding of nav items and pills, top-right corner + soft ring on big cards, over the icon of small icon links; text links only dim). Its text and size never change; one link at a time. It is cleared when the pathname or query changes, on back/forward, when the link leaves the page, when the page request fails, or after 20 s; a click the page handled itself (no page request follows) is let go after 0.4 s. A button whose press opens a page with `router.push` / `replace` (also after its own save) stays busy until the new page is here, and shakes if the page request fails. When a page request fails, Next.js loads that page in full instead: the top bar keeps running until it does (at most 20 s). Opt out with `data-no-feedback`; with reduced motion the spinner stands still and softly fades.

**Network test (`/team/network`).** Measures this computer's line to the portal — answer time, downloads of 256 KB /
2 MB / 8 MB and uploads of 512 KB / 2 MB of random data — and says whether the line is fine, slow, or holds transfers
(antivirus web scanning / firewall / office line), and how the computer is connected: IPv4 or IPv6 and HTTP/3 (QUIC over
UDP) or HTTP/2. The result is logged on Logs → 3D loading. Run it on a slow PC
and on a fast one to compare; the slow-3D message links to it. Tiny transfers (1–16 KB) run first: when they pass and
big ones stall, the line drops full-size packets (an MTU "black hole": a Mac works round it, Windows does not by
default) and the page shows the `ping -f -l 1472` check and the `netsh … mtu=` / router MSS-clamping fix. A model
upload that gives up is logged there too ("upload failed", with the part, size and error). `/api/health` (public) shows minutes since the server
started and the longest recent pause of the server, to spot restarts or a frozen server from outside.

**Lock to PVERP and logs.** On the ERP connection page an admin enters PVERP's domain and server addresses: the portal then calls and opens files only on that domain and answers API calls only from those addresses (`403` otherwise). Every API call both ways (with its body, secrets hidden; survey details read from PVERP only as a size) and every sign-in / sign-out (team password, PVERP, site engineer OTP, customer OTP) is on Admin → Logs (`/team/logs`), which also shows the database name. API log kept `API_LOG_DAYS` (90), sign-in log `LOGIN_LOG_DAYS` (365). Behind more than one proxy, set `TRUST_PROXY_HOPS` so the caller's real address is read.

**Design requests from PVERP.** PVERP asks for a design with `POST /api/erp/v1/design-requests`. It sends the
survey id plus the customer, roof and kW for the list, and gets back a **design id** (`DR-2026-000123`). It tracks the
design with `GET /api/erp/v1/design-requests/{designId}`.

The survey itself is **not stored**: the measurements, obstacles, electrical details, notes, photos and videos stay in
PVERP. When a designer opens the request, the portal reads them from PVERP's site-survey endpoint (a signed GET, URL
set under **Design requests → ERP connection**). It shows them with photos and videos straight from PVERP's links, plus the
full JSON. A 2-minute memory cache saves repeat calls. If PVERP cannot be reached, the page says so and offers
**Read again**. When the project is made, the customer's email is read from PVERP; an AI draft (later) reads the photos
into memory only.

The developer handoff is in `docs/pverp/`: [`DESIGN-REQUEST-API.md`](docs/pverp/DESIGN-REQUEST-API.md), samples, PHP
and Node senders, and a PHP example of PVERP's endpoint. The older `POST /surveys`, which keeps a copy, still works.

## 3a. Design Studio (no SketchUp needed)

When creating a project, choose **Design in the portal**.

- **Roof (site-survey accurate):** feet-and-inches or metres. Draw a **rectangle** from its sizes, **walk the edges**
  (direction + length for each side; the last side closes itself), or **trace** on the satellite photo (snap to N/S/E/W).
  Every side is labelled ("N 45′ 0″") and editable; a rectangle stays a rectangle. Nudge/rotate the outline to line it
  up with the photo. Floors, floor height, parapet; **flat** or **sloped** roof (slope ° and down-slope direction).
  📏 **Measure** any distance on the plan.
- **Structures:** drag onto the roof (or click, then click the roof):
  - **Adjustable structure** — rows × panels per row (+/−), Wp, tilt, facing, structure height, portrait/landscape,
    row gap; click a panel to remove/restore it; "Flush on the sloped roof".
  - **Ready-made structures** from the **Structure library** (admin → Library): upload a SketchUp GLB of a structure with
    modules; the portal counts the modules, reads the Wp from their names, measures the footprint and makes a thumbnail.
    In the studio: move, rotate (±5/15/90°), copies side by side, duplicate, delete.
  - Structures outside the roof or on an obstruction are shown in red. "Fill the roof automatically" still works.
  - **⚡ Auto layout (pre-sale)** (Panel layout step, top of "Add a structure"): click it, then click the roof (or the
    block that is the building; in the plan or the 3D). Pick the module (or Wp + size), tilt, facing and height — on a
    tin shed choose **Flush on the sloped sheet** (panels take the roof's slope and the way it faces) or a raised
    structure. The studio works out the year's shade map at panel height and leaves out spots losing more than the
    shade limit (default 10 %), spaces the rows so no row shades the next from 9 am to 3 pm on 21 December, keeps the
    edge setback and stays off tanks, stair rooms and walls, tries portrait and landscape, then places the panels and
    shows the total kWp. "Capacity wanted" stops at a size (the least shaded spots are kept); the structures already on
    that roof are replaced unless unticked. Ctrl+Z undoes it. The result is ordinary structures: move, edit, shade check
    and quote as usual.
  - **Tin shed with no roof outline**: when the building is drawn as blocks pulled up from the ground, "Sloped (tin
    shed)" slopes their tops (one slope across rooms side by side). Blocks of the same height side by side count as one
    roof, so a structure can sit across the joint.
  - **Roof in parts, each with its own slope** (Roof step → "Each part of the roof"): a building drawn as blocks, or a
    roof outline cut into parts by a line drawn across it (Line tool), lists each part; set each to flat or "slopes
    down to east / west / north …" with its own angle — e.g. a gable with one side down to the east and the other to
    the west. A structure can't straddle the ridge; the auto layout lays flush panels on each side the way it slopes.
  - **3D view**: drag a solar structure to move it (onto the roof too); Shift + drag, or the Push/Pull tool, raises or
    lowers it.
  - Mixed ratings are fine: each panel is named "Solar Panel <Wp>Wp" and the total kWp is the sum.
- **Obstructions** (stair room, tank, neighbouring building, tree…), **inverter** with DC/AC check, live **3D view**.
- Saving creates a design version processed exactly like an uploaded model. Satellite imagery: Esri World Imagery by
  default; set `MAP_TILE_URL` (with `{z}/{x}/{y}`) and `MAP_ATTRIBUTION` for another provider.
- **Site location and satellite photo (🛰 Photo, top bar):** the sun path, shade and map are worked out at the project's
  latitude / longitude (new-project form, site survey or ERP). The studio shows the point with a Google Maps link. A
  design with nothing drawn yet follows the project when its location is corrected. A design already drawn shows ⚠ and
  offers **Use the project's location**.
  - **Satellite photo:** pick an older capture of the site from Esri's free World Imagery Wayback archive. Each one shows
    its date, cm per pixel and satellite, and the newest and sharpest are marked.
  - The choice is kept with the design and used on the team page and the customer link too. Free imagery is 30–60 cm
    per pixel, so check details against the site survey.
- **Only a small piece of map in the studio:** plan and 3D show a square of about 160 m around the site, more only when
  something is drawn near its edge (`lib/design/map-area.ts`). Zooming out stops at that square and loads no more map.
  **🛰 Location & photo → Wider map** shows about 1.6 km, to find the building when the GPS point is off.
- **🌡 Heat map** (studio top bar; also a button in the 3D of the team page, the customer link and the approved link):
  colours the roof and the panels by the share of the year's direct sun they lose to shade. Green under 5 %, yellow
  5–15 %, orange 15–30 %, red over 30 %. In the studio it uses the roof outline or the blocks drawn; with nothing drawn
  on an uploaded model, and in the viewer, the roof is found in the model itself (`lib/scene/roofheat.ts`), at the height
  of the panels of each roof (the one the shade-free area uses; the legend says it). Worked out in the browser when it is
  switched on and kept while the page is open, in the studio until something that casts shade, a panel, the place or north
  changes; nothing is stored. It is lost **sun**, not lost units:
  a shaded panel also holds back its string, so units fall by more.
- **⬇ Export GLB** (top bar): downloads the design as it is on the screen as one `.glb`, the same model Save makes
  (building, obstructions, panels, structures and the uploaded model; not the satellite photo). Nothing is saved or sent.
- **Satellite photo under the 3D view** (team page, customer link, approved link; uploaded and studio designs): the
  server saves one photo of the site (about 160 m across, more around a big plant) with the project's files and lays it
  under the model, turned to true north. It is made in the background when a version is processed, or the first time an
  older project is opened, and again when the location or the chosen photo changes. An uploaded model is put with its
  middle on the project's latitude / longitude; a studio design lies where it was drawn. The imagery's owner is named
  in small text on the view. A model with a terrain of its own, or a project without a location, gets none. If the map
  does not answer, nothing is saved and it is tried again later (5 minutes, then longer).
- Example library file: `public/samples/structure-2x3-550.glb` (elevated GI, 2 × 3 modules of 550 Wp).
- **Draw like SketchUp** (toolbar on the left of the plan; same keys as SketchUp):
  - **Line (L):** click point to point. It snaps to endpoints (green), midpoints (cyan), edges (red square) and the
    axes: red = east–west, green = north–south. The live label shows the length and the compass direction. Type a
    length and press Enter for an exact line. → locks east–west, ← locks north–south. Lines split where they cross,
    and a closed loop becomes a face. A slanted line also lines up with other points: when its end is level with a
    point (same north–south) or in line with one (same east–west), a dotted guide runs to that point (red = level,
    green = in line) and the label says so.
  - **Rectangle (R):** two corners, or type `5,3` + Enter. It snaps to a **square** when the sides are nearly equal;
    typing one size (`5`) makes a 5 × 5 square. Tap **Ctrl** (Alt) to draw it **from the centre** out. The centre of
    a face or block is a snap point too (purple, "Centre of face").
  - **Circle (C):** click the centre, then type the radius (24 sides, like SketchUp).
  - **Move (M):** click a line or inside a face, then click where it goes, or type a distance + Enter (→ / ← lock
    an axis). Lines joined to it stretch to follow, and a pulled block moves with its face. Tap **Ctrl** (Option /
    Alt on a Mac) to place a **copy** instead; then type `3x` + Enter for three copies in a row at the same spacing.
    Rotate + Ctrl makes rotated copies the same way.
  - **Rotate (Q):** grab a line near the end that should turn. It turns about its other end. Move round, or type
    the degrees (`45`, `20`, `6`) + Enter; the protractor snaps every 15°. For a face: click inside it, click the
    point to turn about, click where the angle starts, then turn.
  - **Whole shape or one face (Move / Rotate):** clicking inside a face that is part of a bigger drawn shape (a room
    with a rounded top and a narrow part under it …) picks the **whole shape**, so it moves / turns as one piece.
    The hint shows "Whole shape" with an **Only this face** button (and back), for when one face should move and
    the lines joined to it stretch.
  - **North–south:** the plan is always north-up; its N–S dial sits at the bottom right. The 3D view has a dial
    too, which turns with the camera.
  - **Offset (F):** click a face (or the roof). Mouse inside = inward offset, outside = outward. Type a distance,
    e.g. `230mm`.
  - **Push/Pull (P):** in the **3D view**, press on a block, the roof or a blue drawn face and drag up or down. Or
    click it, move, then type how far (`5` or `5m`) + Enter. The distance goes the way you were pulling (down =
    lower). Esc puts it back.
    - The same works in the plan by moving the mouse up or down. Pulling the roof changes the building's height.
    - In **2D + 3D** the 3D Push/Pull stays on while you draw in the plan with any tool, so you can draw in 2D and
      raise or lower in 3D without switching. Drag elsewhere (or Alt + drag) to orbit; the ⇕ button turns it off.
    - A block pushed all the way down is removed.
    - **Height matching (inference):** while pulling, touch another block, the roof or the parapet, and the top
      lines up with it ("= same height as …"). Coming within a few pixels of a height already in the model (a
      block's top or bottom, the roof, the parapet, a tank) locks to it too. Works in the plan as well: point at
      another block.
    - What you draw stands on what is under it: the ground (outside the roof, or when no roof is drawn yet), the
      roof, or the top of a block already pulled. So you can build floor by floor: draw on the ground, pull 3m,
      draw on top, pull again. A block drawn from the ground can become the building (**Objects → Make this the
      building**) so panels go on its top.
    Example parapet: Offset the roof by 230mm, then Push/Pull the ring up 1m. A mumty: Rectangle + Push/Pull.
  - **Select (the mouse arrow ➚, or Space):** click a line, a face, a block or the roof, in the plan **or** in the 3D.
    It turns orange (an orange box in the 3D). Then pick a tool and it works on that thing straight away:
    **P** pulls it (move the mouse, or type `2` + Enter; `-1` goes down), **M** / **Q** pick it up to move / rotate
    (click the point to move from or turn about), **F** offsets it. **Delete** removes it (a block, a face's own edges,
    or a line); Ctrl+Z brings it back. Click empty space or press Esc and nothing is selected; everything works as
    normal again.
  - **Dimension (D):** click two points; the length stays on the drawing (pink). The Eraser removes it.
  - **Several at once:** in Move or Rotate, Shift + click to add more lines or faces, then click the base point.
  - **Colours:** each block under **Objects** has colour swatches (concrete, brick, tin sheet, steel, wood, glass,
    green). The 3D and the saved model use them.
  - **3D view buttons:** **Top / Front / 3D** views, **📷 PNG** saves a picture of the 3D, and **☁ Shade check**
    paints the panels that are in shade at the chosen time and month red (as in the SketchUp solar tutorial: move the
    sun and look). **Remove them** takes those panels out. When the sun is down it says so.
  - **Shade heat map (Panel layout step):** before any panel goes on, the roof is coloured by how much of the year's
    direct sun each spot loses at panel height (green = full sun, yellow 5–15%, orange 15–30%, red over 30%), ray
    traced against the parapet, tanks, trees, neighbouring buildings and the uploaded model; in the plan and in 3D.
    When a structure stands where its panels lose more than 15%, an orange alert names what shades it (e.g. Coconut
    (নারকেল)) and **Leave those panels out** drops them. The selected structure shows its own figure. Untick
    **Shade map of the roof** to hide it.
  - **Trees and plants (Objects):** pick the kind and click the map: নারকেল coconut, তাল palmyra, সুপারি betel nut,
    খেজুর date palm, বট banyan, অশ্বত্থ peepal, আম mango, কাঁঠাল jackfruit, নিম neem, জাম jamun, কৃষ্ণচূড়া gulmohar,
    রাধাচূড়া, শিমুল, দেবদারু, ইউক্যালিপটাস, পেয়ারা guava, লেবু lemon, সজনে drumstick, পেঁপে papaya, কলা banana,
    বাঁশঝাড় bamboo, and pots on the roof (ফুলের টব, তুলসী মঞ্চ, বাগানবিলাস). Each comes with its usual height and
    spread and its own shape in 3D and on the plan (palms with fronds, a banyan with hanging roots, flowering trees in
    colour). The kind can be changed later on the selected tree.
  - **Autosave:** every change is saved on the server a moment later ("☁ Autosaved 3:37 pm" at the top), so a
    reload or a closed tab loses nothing; the page opens on the autosaved design. **Save design** still makes the
    version with the 3D model (and clears the autosaved copy).
  - **Site survey:** when the project came from a design request (PVERP), **📋 Site survey** at the top shows the survey
    in place of the 3D (or of the only view shown); click Plan / 3D view to go back.
  - **Only the 3D shown:** the drawing toolbar stays on the left of the 3D; Select and Push/Pull work there, a drawing
    tool opens the plan beside it.
  - **No roof outline, building pulled up from a block:** structures stand on the top of the block under them (and on
    the roof when it is drawn), in 3D and in the saved model. If a library structure's 3D model cannot be loaded, the
    3D says which one and Save design stops instead of saving without it.
  - **Toolbar:** every tool has its own icon; hovering one shows its name, shortcut key and what it does at once.
    The top one is the **Mouse (select)** tool: click a thing and the next tool works on it.
  - **🔒 2D / 🔒 3D (top bar):** lock a view to make it view only. A locked 3D can still be turned, zoomed and panned
    (and shows what you draw in the plan), but nothing there can be pulled, picked or changed; a locked plan can still
    be panned (any drag) and zoomed, but no drawing, moving, picking or dropping works. Click the button again, or
    **Unlock** on the view, to unlock.
  - **Zoom follows the mouse:** the scroll wheel zooms in and out about the point under the mouse, in the plan and in
    the 3D.
  - **No structure over a roof edge:** a structure (its whole panel area) must stand wholly inside one roof (the roof
    outline or the top of one drawn block) or wholly on the ground. Placing, moving, rotating or growing it so any part
    hangs over an edge is refused: it stays where it was and a red alert says why. Drag it further, fully onto the
    ground or another roof, and it goes there. Off the roof it stands on the ground in 3D.
  - **Nothing goes into anything else:** as in real life, a structure can't run into an obstruction (tank, stair room,
    tree …), a wall or block drawn in the sketch, or another structure on the same level. The move is refused (it
    stays touching, not inside) with an alert to go round it another way.
    A raised structure may go **over** an obstruction (panels above a water tank) when none of its legs stands on it
    and its panels are at least 10 cm above its top; otherwise the alert says which (a leg on it, or too low and how
    high it needs to be). The legs of the selected structure show as dots on the plan; the 3D legs stand there.
  - **🔗 Join building (top bar):** when the building is finished, join it into one piece (like a SketchUp group).
    Push/Pull, Move, drawing, erasing and outline edits can't change it until you click **🔗 Joined** to unjoin.
    Structures and obstructions still move. With Push/Pull on in the 3D, grabbing a structure raises or lowers only
    that structure (its clear height; a library structure gets "Raise the structure by"), never the building.
  - **Taking single panels out of a library structure:** select it and click a panel in the plan to take it out
    (click again to put it back): an 8-panel model then counts 7, and that module is left out of the 3D and the saved
    model. Works for models whose modules are named "Solar Panel …"; **Restore** brings them all back.
  - **Parapet ring drawn with Offset + Push/Pull:** its inside walls now always face the roof (before, a ring whose
    inner edge ran the same way round as the outer one lost its inside walls, so the far parapet showed only as a
    thin line). Models are also drawn from both sides in the viewer, so a wall seen from its back never vanishes.
    Designs saved before this need **Save design** once more for the saved model to pick up the fix.
  - **Eraser (E), Tape measure (T), Space = select.**
  - Shortcuts work with any keyboard layout, Bengali included: Ctrl+Z undo, Ctrl+Y or Ctrl+Shift+Z redo, Ctrl+S save. Click a face with Select to use it as the roof outline.
  - **Units:** feet & inches, metres or millimetres (toolbar or the Roof panel). A bare number is read in the chosen
    unit. A unit typed with the number always wins (`5.5m`, `5500mm`, `55cm`, `18'`, `6"`).
  - Pulled blocks cast shade, keep panels away (auto-fill and red warnings), and are listed under **Objects**, where
    you can rename them, change their height, or set them on the ground.
- **Edit an uploaded model in the Studio:** **Open in Studio** on any uploaded version (or the Design Studio button
  when the newest version is an upload) opens that SketchUp export.
  - The model is turned to true north and shown in 3D, with a picture of it from above under the plan to draw on.
  - Click a part in 3D to remove it, or select the group it is in. **Bring back** restores removed parts.
  - Trace the roof (or use a drawn face as the roof). The roof height is read from the model.
  - Then add structures, objects and drawn blocks on top.
  - Tanks, stair rooms, vents, pots and structures stand on the model's real surface where they are put (read from the
    model itself), even when no roof outline is drawn; off the model they stand on the ground.
  - Objects and structures can be placed in the 3D view too: pick one (Objects or Panel layout), then click where it goes
    on the model, a block or the ground — or drag its button from the list straight onto the 3D (or the plan) and let go
    there. Dragging empty space still turns the view; the 3D-only view stays open.
  - A tank, stair room, tree … already placed can be grabbed in the 3D and dragged to a new spot; it follows the surface
    under the mouse (from one roof level to another) and Esc puts it back. A click on it opens its settings.
  - Saving makes a new version with the model plus everything added. The model's panels keep their rating
    (designer tags included).

Revised designs: upload a new SketchUp export from the project page (**Upload revised model**) or save again from the
Studio — each creates Version N+1; the customer link shows the newest version.

## 3c. Comments, meetings, video calls and approval

- **Comments:** customers tap a spot on the 3D model (numbered pin) or write a general comment; the designer
  gets an email, replies from the project page (customer gets WhatsApp) and marks it resolved.
- **Meetings:** each designer sets weekly hours, meeting length and leave under **Availability**. Customers tap
  **Talk to a designer** and pick a free slot (next 14 days, from 2 hours ahead). The project's designer is chosen if free,
  otherwise the next free designer; a database lock prevents double-booking. Confirmation goes out at once, reminders
  1 day and 15 minutes before (scheduled inside the web app, no extra process needed). **Calendar** shows day/week views
  (admins see everyone). Both sides can reschedule or cancel; designers add meeting notes.
- **Video calls:** Jitsi, embedded next to the 3D model (screen sharing in the Jitsi toolbar). Settings:
  `JITSI_DOMAIN` (default `meet.jit.si`) or `VIDEO_PROVIDER=jaas` + `JAAS_APP_ID`. **Note:** calls *embedded* from the
  public meet.jit.si server are cut after about 5 minutes; for real meetings use a self-hosted Jitsi or JaaS (8x8, free tier),
  or the "Open in new tab" link.
- **Approval:** **Approve design** opens the front camera with the consent line on screen; the customer records
  themselves reading it, then confirms with an OTP. Stored: video (and its SHA-256), name, mobile, version, time (IST),
  IP, device, plus a SHA-256 over the whole record. The version is locked and the project shows **Approved**; the team
  page re-checks both hashes every time it is opened.
- **Team:** admins add designers/sales under **Team** (designers start with Mon–Sat 11:00–19:00).

### Tag panels: what is saved

- With no saved tags the page shows the **automatic guess**. It can include a part that is not a panel (or one panel split in two), so check the **Tagged parts** list under the count.
- **Marking panels yourself replaces the automatic guess**: only what you mark is counted and saved (8 marked = 8 saved). **Bring back the automatic N** restores the guess; **✕** removes one row; **Clear all** starts empty.
- The Wp comes from the part's own name when it has one ("Premier Energies:620 Wp" → 620); otherwise the project default. When the name and the Wp box differ, a hint offers "Use 620 Wp".

## 3d. Electrical design (inverter, strings, SLD, earthing, BOM)

Open a project → **Electrical design** (available once a version is processed).

- **Panel directions** are found from the 3D model (e.g. an east–west tent gives "East 10°" and "West 10°").
- **Module**: dropdown grouped by make, filter by Wp, DCR badge. The same list appears in **Tag panels** and the **Design Studio**.
- **Panels mounted in more than one way** (e.g. some flush on a tin shed, some on a raised structure): processing measures each panel's height above the roof / shed, and the panel groups are split by mounting as well as by direction ("South 15° · flush (on roof / shed)", "South 15° · raised 1.8 m"). The page then asks **How each panel group is mounted**: Panels mounted, Under the panels and Height for every group, filled in from the 3D model. Cell temperature, string voltage, heat loss and the bifacial rear gain use each group's own answers; the PDF lists the mounting per group. **Same for all panels** goes back to one answer; **Answer for each panel group** sets it per group by hand. Versions processed before this need **Re-process** (in the project's version list) or a re-save of the panel tags to get the heights.
- **Inverter**: the three best fits are suggested for the kWp and number of directions (single vs dual / multi MPPT, 1- or 3-phase, how many units). Any inverter can be picked from the full list.
- **Strings per MPPT**: auto-stringed (one direction per MPPT when possible) and fully editable. Every change re-checks
  cold-morning Voc vs the inverter's max DC voltage, hot-day Vmp vs the MPPT minimum, current / Isc per MPPT, strings per MPPT,
  DC/AC ratio, mixed directions in one string (east–west mismatch loss), unequal strings, DCR and single-phase limits.
- **Losses**: shading, orientation / string mismatch, clipping, inverter, DC and AC cable drop → expected units after losses.
- **SLD**: PV arrays per MPPT → DCDB (fuses when ≥ 3 strings, isolator, Type II SPD) → inverter(s) → ACDB (MCB, RCCB, SPD) → solar meter → net meter → grid, with the earth buses. With several inverters each has its own MCB in one common ACDB, and the breaker, cable and busbar after it are sized for all of them together. Above 125 A the breaker is an MCCB with an earth-leakage relay. Sizes and rules: `lib/engineering/ratings.ts`; a version approved before these sizes keeps the ratings of its approved PDF (`ratingRules`; rules 3 change notes, names, the drawings and the material list only). Three-phase systems above 10 kW say "Building load / Main DB" instead of "Home load / House DB".
- **Earthing plan**: E1 DC pit (module frames, structure, DC SPD), E2 AC pit (inverter, ACDB, AC SPD), E3 lightning-arrester pit.
- **Cables, protection ratings and the BOM** are sized from the design.

**Save** stores it on the version and rebuilds the PDF report, which gets 3–4 new pages (electrical design, SLD in landscape, earthing / protection / cables, BOM).
The customer link gets an **Electrical** tab with the equipment, the SLD (full screen) and the earthing points.

**Equipment list**: Library → Modules / Inverters (admin). The portal starts with typical values for common Indian makes
(Waaree, Adani, Vikram, Premier, Goldi, Rayzon, Tata, LONGi, Jinko, Trina; Growatt, Solis, Sungrow, Huawei) marked "Typical values" —
check each against the datasheet of the model you buy and edit it.

**Design Studio**: a structure can be made an **East–West structure (tent)** — rows back to back, alternately facing east and west.

## 3f. Generation model (PVsyst-style)

Every generation figure in the portal (project page, customer link, approved-design page, PDF report, ERP package,
team home) comes from one model, `lib/energy/model.ts` (`MODEL_REV = 4`) with the loss-chain helpers in
`lib/energy/losschain.ts`. It follows the PVsyst loss diagram.

**The chain** (yearly, per kWp; each step is a row of the loss diagram on the Generation tab and in the PDF):
GlobHor → GlobInc (plane of the panels) → far shading / horizon → near shading (ray-traced beam shade on each panel,
plus the sky light each panel's view of the sky loses) → IAM (reflection at the glass) → soiling (dust) → bifacial
rear gain → **GlobEff** → irradiance level → temperature (PVsyst Uc by panel height: flush under 0.35 m 20, 0.35–1 m 25,
raised 1 m and up 29 W/m²K) → spectral → shade: electrical loss in the string (see below) → module quality →
LID → module mismatch → mismatch between strings / orientations → DC wiring → **EArray** → inverter efficiency curve →
clipping → voltage window → power threshold → night use → AC wiring → unavailability → **E_Grid**.

**Panel height** (`lib/scene/under-panels.ts`, `layout.ts`): square to the roof surface under the panel, found from everything
below it. A thin sheet, corrugated or tiled, touching the panel or up to 35 cm under it is the surface; rails, purlins, legs,
cable trays and the panel's own frame, back or body are not, also when the glass is drawn smaller than the module or one
body carries a table of glass. Under 35 cm the panels are flush: no front / back height, Uc 20, no
rear gain. The first electrical design starts with this answer; the editor says so when a saved one differs. Versions
measured before this (`LAYOUT_REV` 2) are measured again once after start, one at a time in a separate process
(`lib/processing/mount-heal.ts`): heights, units, shade-free area, the design's mounting where nobody had changed it, and the
PDF. Approved versions stay as approved. When that surface ends where the panels end and another lies
well below, the model does not tell a small roof from the back of a raised table: it counts as flush for a new version, a
stored raised one is not changed, and the project's log and the editor ask a person to check. What cannot be corrected safely is processed again when the project is opened.

Weather is NASA POWER monthly data, run as a mixture of a clear and a cloudy day per month (the share of clear days is
solved so the mixture hits the month's GlobEff). The base estimate (processing) uses the reference module and inverter;
with a saved electrical design (`lib/engineering/yield.ts` `finalEstimate`, `lib/engineering/sim.ts` `designYield`)
the module, mounting, strings, cables and inverter steps are replaced by the design's own on the same sky, and the
inverter / AC / unavailability steps run once from the design's EArray. Each step appears once: no hidden margin and
no lumped "other losses".

**Shade and strings** (`lib/energy/shadeloss.ts`, PVsyst's "electrical loss according to module strings"). The
near-shading step takes away the light a shadow blocks. Panels in a string carry one current, so a thin shadow (a pole, a
lattice tower, a railing) can cost several times that. How the second part is worked out:
- *Geometry* (`lib/scene/sections.ts`, `yearshade.ts`): everything between the panel and the sun is projected along the
  sun onto the panel and drawn on its 6 × 24 half-cells (6 points each), softened by the size of the sun's disc; for
  every half hour of a mean day of each month, at 4 moments in it spread over the month (2 above 60 panels; never 1, which misses half a month of a parapet's shade). Kept in panels.json
  (`shade`, `shadeMoments`); the older `bypass` codes are still written and still read.
- *Panel*: half-cut module, 3 bypass diodes, 2 parallel halves (a design whose module is known to have full cells, from
  its PAN file or cell text: one half, the darker one counts). The most shaded cell of a section sets the direct light
  the section can use; sky light is reduced by the panel's view of the sky.
- *String and MPPT*: the I-V curve of every section (one-diode shape, bypass diode at 3 % of the section's voltage), added in series for a
  string, strings in parallel on one MPPT at one voltage; the inverter takes the best point of the whole curve.
- *Sky*: a clear and a cloudy day per month that together hold the month's light, as in the rest of the model.
- *Result*: a factor per month, half hour and sky = strings' power ÷ what the near-shading step alone would leave. The
  estimate multiplies by it once, after "spectral", so light lost and electrical loss together are the string's loss.
  With a saved electrical design the factor of its own strings replaces the one of the usual stringing
  (`lib/engineering/typical.ts`: what the electrical page suggests for the panels' Wp) used before.
- *Not included, so nobody reads it as a promise*: there is no safety factor; a real inverter can stay at a lower local
  maximum under partial shade for a while and then loses more. Micro-inverters and optimisers cannot be chosen in the
  portal; the team sees what they would leave. Mesh or leaves modelled as solid faces shade as solid.
- *Shown* by `lib/energy/shade-view.ts` everywhere, first on the *Shading* tab: hours a day with shade on any panel,
  panels touched and units lost ÷ units without shade, under 3 % good, 3–8 % watch, above
  high, with hints for the team (months, panels, what casts it, panel-level electronics). Prices do not use it.
- *Older versions* (pipeline 8): `lib/processing/shade-heal.ts` puts the effect on the stored figures from the stored
  bypass codes when the team or the customer opens them, before an approval, and once in the background after start (the newest
  version and the one the customer sees); those losing 1 % or more are also
  processed again when opened. The old codes hold one day of each month: the year is good to about 1 point, single months can be up to 10
  points off under a parapet, and the pages say "approximate". Approved (locked) versions and their PDFs keep their figures; their page then says that
  only the light lost is shown.

**P50 / P90.** The headline is the **P50** (E_Grid, expected in an average year, regular cleaning). The **P90** (a poor
year, 1 in 10 below it) is shown next to it: P90 = P50 × (1 − 1.2816 σ), σ = √Σσᵢ² over the uncertainty terms in the
assumptions (weather 4 %, climate dataset 5 %, model 1.5 %, module 1 %, inverter 0.5 %, soiling and mismatch 1.5 %,
degradation 1 % → σ ≈ 6.9 %, P90 ≈ 0.911 × P50). Use `p90Factor()`; never hard-code it
(the quote module imports it). The PDF page "Expected generation", the *Generation* tab, the electrical design page and
the PVERP package show P50, P75, P90, P95 and P99, each with its performance ratio: the units of that year ÷ (an average
year's sunlight on the panel plane × kWp). A poor year has less sun, so its figure is lower. All come from `pxxRows()`;
there is no P100, because the worst possible year has no fixed value. The year's PR is `yearPr()` and a month's `monthPr()`
everywhere, and yearly units are always round(P50 × kWp), not a sum of rounded months. Kolkata, one panel facing south at 15° on a raised structure, unshaded: P50 about
1,338 kWh/kWp a year, P90 about 1,220, PR 0.77; the same flush on a tin shed about 1,301 (PR 0.75); Siliguri raised
about 1,271 (PR 0.78).

**Ageing.** A 25-year table: year N = P50 × (1 − d)^(N−1) (year 1 already includes LID), with a second column that also
takes off the mismatch from modules ageing at different rates, 0.158 % × (N−1). The rate d is the project's finance
input (degradation % a year) when set, else 0.5 %; the module's warranty line is shown when its datasheet gives one.

**Older estimates (migration).** Estimates are stored on each version with their revision (`rev`). `readEstimate`
brings an older one up to revision 4 on every read (nothing is rewritten in the database): revisions 1 and 2 first get
the earlier scalar corrections to revision 3, then revision 3 → 4 uses twelve frozen monthly factors (`K_M_REV3_TO_4`)
from the reference system above, and the loss chain, P90, ageing and normalised yields are built for it. Converted
figures are within about 1.5 % of a fresh run and carry `migratedFrom`; the screens, PDF and ERP package then say
"figures converted from the older model; re-process the design for final figures". Re-processing a version gives the
full revision-4 run (ray-traced sky shade, per-panel Uc). Already-made PDFs and approved ERP packages keep the figures
they were made with; the approved-design page shows the approved figure in its header and notes it on the Generation tab.

## 3g. Hybrid and battery systems

A design can be **On-grid** (as before), **Hybrid** (grid + battery, net metering) or **Off-grid** (no grid). The
battery side follows the PVsyst storage method (self-consumption / weak-grid storage, manual ch. 8). On-grid designs,
SLDs, BOMs, PDFs and quotes without a battery are unchanged.

**Data model** (all optional on `EngineeringDesign`, saved in `DesignVersion.engineering`; no database migration):
- `systemType`: `ON_GRID` | `HYBRID` | `OFF_GRID`; `exportLimitKw` (null = no limit, 0 = zero export).
- `battery` (`DesignBattery`): the Library battery (`spec`, a copy of its datasheet values), `series` × `parallel`,
  `strategy` (`BACKUP` | `SELF_USE` | `TOU`), optional `socMaxPct` / `socMinPct` / `reservePct`,
  `gridChargeToReserve`, `touWindow`, battery cable run `runM` / `mm2`, room `tempC`.
- `backup` (`DesignBackup`): critical load `criticalKw` (≥ 0.05 kW) and `hours`, or a list of `criticalLoads`
  (W × number × hours), the run to the backup DB `epsRunM`, and the power cuts (`cutsPerDay`, `cutHoursPerDay`,
  `cutTimes` MORNING 6–10 h / DAY 10–16 h / EVENING 17–22 h / NIGHT 22–06 h).
- `load` (`DesignLoad`): monthly units (design → survey → savings inputs → "same as the PV" fallback, with a warning),
  home or shop day shape, more in summer.
- Library: batteries are a third equipment kind (`BatterySpec`: chemistry LFP / tubular / VRLA, LV 48 V class or HV
  stack, V / Ah / kWh, charge and discharge A, depth, round trip, cycles, calendar life, warranty, BMS, temperatures).
  Hybrid inverters and solar PCUs carry `topology`, a `battery` port (bus, V window, A / kW, chemistries, BMS
  protocols, grid charging) and a `backup` (EPS / UPS) output. Generic ones ("Typical values – enter the maker's
  datasheet before quoting") are seeded once (AppSetting `battery-seeded`); edit them from the maker's datasheet.

**Sizing** (`lib/engineering/battery.ts`, PVsyst §8.4):
`E_nom,req = E_need ÷ ((SOC_max − SOC_min) × η_battery × η_inverter × k_eol × k_rate)`, with E_need = critical kW ×
hours (or the list of loads), η_battery = √(round trip), k_eol 0.80 (end-of-warranty capacity), k_rate 0.85 for
lead-acid discharged faster than C10. Modules in series from the inverter's battery window; strings in parallel =
ceil(E_nom,req ÷ (series × module kWh)). Example: 1 kW × 4 h on 48 V LFP → 4 ÷ (0.85 × 0.975 × 0.95 × 0.8) =
6.35 kWh → 2 × 5.12 kWh = 10.24 kWh, reserve 52 %, 4.0 h guaranteed, 8.1 h from full. SOC limits: LFP 10–95 %,
lead-acid 30–100 % (normal-use floor 20 % / 70 %; a highest charge below that floor is refused). Checks: battery port,
chemistry, bus, voltage window, series / parallel limits, charge and discharge C-rate, BMS protocol, backup output,
surge and change-over time, backup time, winter refill, temperature, ventilation, DC cable and breaker (1.25 × the
discharge current at empty-pack voltage, ≤ 1 % drop), export limit, off-grid unserved load, cuts longer than their
time of day.

**Dispatch** (`lib/energy/storage.ts`): 12 typical days × 48 half-hours, each repeated until the charge settles. The PV
is the design's P50 AC profile (the 2 % unavailability is applied to the yearly energy only). Every half-hour:
PV → load; surplus → battery (up to SOC max and the charge power); the rest → grid (when export is allowed), else lost;
deficit → battery (down to the floor and the discharge power); the rest from the grid. The battery never feeds the
grid. In a power cut only the critical load runs and the battery may go down to its minimum.
- `BACKUP`: with the grid up the battery stops at the reserve (enough above the minimum for one cut, at most SOC max
  − 15 %) and may be topped up from the grid to it. The backup-time check uses the hours from the reserve.
- `SELF_USE`: cycled every day down to the normal-use floor; the backup-time check uses the hours from full (at most
  a warning — a cut may find the battery anywhere above the floor).
- `TOU`: like self-use, but the battery discharges only in the time-of-use window (default 18–23 h).
- `OFF_GRID`: no grid at all, no export, no reserve (the battery may use its whole window every day); load the system
  cannot meet is reported as unserved; the hours shown are the autonomy from full. No generator is modelled.
- A solar PCU, or an export limit of 0 kW, never exports: surplus with a full battery is "unused".

**Storage loss block**: appended after the PV chain's E_Grid in the loss diagram (PVsyst p. 55 style), never changing
the PV P50: stored / direct split, charger loss, ΔSOC, battery global loss (round trip + self-discharge), battery →
AC inverter loss, unused (export limit / PCU), curtailed in cuts, unserved critical load. Battery life = the shorter
of calendar life (halved for every 10 °C above its reference) and rated cycles ÷ full cycles a year.

**Savings** (`lib/finance/model.ts`): the battery's own simulation gives the month-by-month self-use split. On a grid
with export the chosen metering applies (yearly net metering, net billing, gross) to the units used at home or sent to
the grid: what an export limit, a power cut or the battery itself loses is not counted. An off-grid design, a solar PCU or a
0 kW export limit is settled month by month with nothing exported or credited, whatever the metering (off-grid:
nothing bought either; each solar unit used is valued at the tariff). The backup value (critical-load units carried in
cuts × ₹ a unit, default 25) is shown apart from the bill saving; the battery replacement (cost set by an admin) is
taken off in its year. Every surface (project page, customer link, design link, PDF, ERP package) evaluates a saved
battery design the same way as the editor (`projectEngineering`: survey supply + savings monthly units).

**Quote battery slot** (`modules/configurator-quote`): a `battery` CHOICE slot, "No battery" (`none`) by default in
every package; existing catalogues get it once (rule `MIGRATION` `2026-12-battery-slot`). A battery moves the inverter
to a hybrid one of the same brand (else it goes back to "No battery"). Seeded and Library batteries, and generic or
unpriced hybrid inverters, carry `spec.awaitingPrice` and are hidden from everyone until an admin (`priceEditorRoles`)
saves a price; prices are always worked out on the server. The battery and the hybrid move are 15 % upsells in the CP
plan. Details: `docs/3d-quotation/README.md` → "Battery backup slot".

**Survey backup block** (survey app, Bengali + English): optional; shown for a hybrid / off-grid system, when the site
has power cuts, or once answered (the two power-cut questions are always asked). Cuts a day, hours a day, when
(morning / day / evening / night), backup hours wanted, critical load in W or a list of loads (W × number × hours),
existing inverter battery / DG, battery place and the distance to the inverter. Old drafts without it still load and
submit. It reaches the design as `ProjectSupply.backup` (`lib/engineering/supply.ts`: a new hybrid design starts from
it) and PVERP as the optional `backup` block (`docs/erp-api.md`).

## 3e. Channel partners: the flat plan and the selling price

A channel partner (a sales user marked "Channel partner", in Users or from PVERP) sees only their own quotations. The plan is set by price editors in **Prices & rules → Channel partner** (`modules/configurator-quote/engine/cp.ts`, `FLAT_CP_PLAN`):

- **Every kit / package: 5%** of the package price — installation and everything else included in it.
- **Panels: 5%** of what a better panel or more panels add (also lines that grow only with the panel count, such as more structure, and an inverter made bigger by itself for more panels in the same brand).
- **Every other upgrade: 15%** of what it adds — G+1 → G+2 and higher, lightning arrester (and its extra length), structure, an inverter chosen by hand or of another brand, walkway, earthing … The 5% and 15% are of the prices the customer pays (GST included).
- An answer or a package with an amount of its own still uses that amount. "Use the flat plan (5% · 5% · 15%)" puts the plan back to these numbers.
- A plan saved before the flat plan was replaced by it once (the old one is kept in the `cpPlanBefore` setting).

**Money flow:** the customer pays Evergreen the whole amount directly; the partner never pays Evergreen. Evergreen pays the partner their share plus their own profit — the customer's amount less Evergreen's part and the GST on the partner's profit.

On each of their quotations the partner sees **Your selling price**: the package price (Evergreen's price, the least the customer may be asked), what is theirs inside it, then **Your extra profit on top** and **Evergreen pays you**. They type e.g. ₹20,000; the customer pays it plus GST (₹20,000 + 8.9% = ₹21,780 at the catalogue's GST), and "Save and make the PDF" saves a new version and opens the customer's PDF with one price — the partner's share and profit are never shown as lines. Every figure is worked out again on the server; the admin's limits on the extra profit still apply. The quotations page shows the partner the plan in plain words.

## 3b. Guide for the design team (SketchUp)

- **Export**: `File → Export → 3D Model → glTF Binary (.glb)` (SketchUp 2025+, or a glTF exporter extension).
  COLLADA `.dae` also works; if it has textures, zip the `.dae` together with its texture folder and upload the `.zip`.
- **Units / axes**: model in real-world size. The **green axis must point north**. If it does not, enter the
  *Model north rotation* (the compass bearing the green axis points to) on the project form.
- **Panels**: make each panel a **Component named "Solar Panel …"** (e.g. `Solar Panel 550W`), or give the panel glass a
  material named `Solar Panel` / `PV Glass`. After processing, the portal warns if the number of panels it found
  differs from the panel count on the project.
- **Obstructions**: model everything that casts shade: parapets, the stair room ("mumty"), water tanks, neighbouring
  buildings, and trees (simple shapes are fine). Transparent glass (opacity < 50 %) does not cast shade.

## 4. Configuration

Everything essential is set on the /setup page. Optional settings (S3 storage, MSG91/Twilio SMS,
Meta/webhook WhatsApp, SMTP email, test OTP display) are listed in [`docs/env-reference.txt`](docs/env-reference.txt).
Add them as environment variables on the host, or as extra keys in `~/.evergreen-portal/config.json`.

**Codes and messages: WhatsApp and email only.** Every one-time code (customer design link, approval, quotation
link, site engineer sign-in, team "forgot password") goes on WhatsApp to the mobile and by email when there is an
address — never by SMS (`lib/notify/otp.ts`). Ordinary messages that used to include SMS now go on WhatsApp
(`SMS_ENABLED=1` brings SMS back for messages only). While WhatsApp and email are both on `console`, customer codes
are one shared code, which an admin sees and changes on Team → Users (kept in the database, random until one is chosen, never in the source; `OTP_FIXED_CODE=off` disables that); a password-reset code is never fixed. A site engineer's
sign-in code is fixed only while no channel at all can reach that engineer; once one can, it is random and the shared code
is refused.

**WhatsApp through PVERP.** On Design requests → ERP connection an admin switches on **Send WhatsApp messages through
PVERP** (`WHATSAPP_PROVIDER=pverp`, saved in `~/.evergreen-portal/config.json`, so no env editing and it survives
redeploys; a `WHATSAPP_PROVIDER` set on the host wins and the page says so). Every WhatsApp message then goes to
`POST {PVERP base URL}/api/external/evergreen-design/messages/whatsapp` with PVERP's token (codes as template `otp`,
params name / code / minutes); 2xx = sent. The switch turns on only for an active, non-sandbox connection with a
base URL and PVERP's token. If that connection later stops qualifying, messages fail (the page says NOT READY): codes
never fall back to the shared code. **Send test WhatsApp** on the same page sends a test text and shows PVERP's answer. The API
log shows codes as `••••••` (docs/pverp/DESIGN-REQUEST-API.md A.8a).

**Master test code.** The same shared code (Team → Users: change it, or switch this use off; `OTP_MASTER_CODE=off` turns it off for good) works only to
confirm a survey on the phone app. No sign-in (site engineer, team, customer) and no forgot-password accepts it.

**Sales team.** Salespeople open the portal from PVERP (**Connect**); their ID is made on the first click, nobody adds
it by hand. Their menu has only **My leads** and **Quotes**: their own customer link (`/quote/<code>`, Copy / WhatsApp /
QR / make a new one), what is waiting for them, and every lead with where it came from (*Your link*, *Website · round
robin*, *PVERP*). A customer who starts from a salesperson's link becomes that salesperson's lead — not round robin.
Admins see every sales ID under **Sales team** (active / inactive, round robin, last sign-in, leads; CSV download), and
PVERP can read the same list with `GET /api/erp/v1/users` (docs/erp-api.md §9).

**Design requests go round robin.** Each new design request from PVERP is assigned by name to the next designer in
turn (active users with the Designer role; someone on leave today in the Calendar is skipped; the design head is not in
the turn). A designer sees only the requests assigned to them — on Design requests, Home and the bell; another
designer's request is "not found" for them, also through the API. It still shows *Waiting for a designer* until they
press **Start design**. The design head and admins see **Who has what** (per designer: waiting, in design, with the
customer, who is next), can **move** a request to someone else (its project moves too), **pause** a designer's turn,
and can start or design one themselves: it stays the assigned designer's and is tagged *worked by* them. Requests of a
designer who is made inactive, and older unassigned ones, are handed out in turn automatically (`lib/erp/assign.ts`).

**Design team.** Designers and the design head (CTO) see only design work: Home (with **New design requests** from
PVERP waiting for a designer, oldest first), Design requests, Projects, Calendar, Hours (the head also AI, Library,
Team). Quotations are not in their menu, and their bell also rings for new design requests. Admins see everything.

**Team passwords** (people who use the sign-in form; opening the portal from PVERP needs no password and is exempt):
a password must be changed every **7 days** (the portal sends them to *Change password*); after **10 days** it no
longer signs in and *Forgot password?* sends a 6-digit code by WhatsApp (the phone on the account) and email
(HMAC-hashed, 10 minutes, 5 tries, 60 s gap, 5 an hour, single use). If no WhatsApp or email service can reach the
person, an expired password still opens *Change password* instead, so nobody is locked out for good; an admin can
also reset it. Admins add members with an **auto-generated password** (shown once, with a copy button); a password
an admin sets or resets must be changed at the first sign-in. Changes and resets are in Logs → Sign-ins.

**IP shield (Admin → Logs → Security).** Every request passes `middleware.ts`. Suspicious requests count against the
caller's address: probing for weak spots (`/wp-login.php`, `/.env`, `/.git`, `*.php` …) 10, AI / scraper bots 4,
too many requests 3, scripts or headless browsers on the customer pages 2, a failed sign-in 1. Ten within 10 minutes
blocks the address — 1 hour the first time, 24 hours the second, 7 days after that (within 30 days); blocks run out
because many mobile customers in India share one address. A blocked address gets `403` on every page and API; a
signed-in team member still gets through. The Security tab shows the address the portal sees for you (check it; set
`TRUST_PROXY_HOPS` if it is the proxy's), the blocked list with Unblock, a form to block an address or range by hand
(1 h, 24 h, 7 days, 30 days or until unblocked), a **Never block** list (add the office; PVERP's addresses from the
ERP connection are included) and the security log (90 days). Private addresses are never blocked, and if the
database is down nobody is blocked (`lib/security/shield.ts`). A big DDoS has to be stopped before it reaches the
server (Hostinger's protection, or Cloudflare's free plan in front of the site); the shield handles the rest.

**Main website.** The quotation runs inside the main website's *Get a quote* page — a shortcode plugin or one HTML
block; see [`docs/3d-quotation/EMBED-WORDPRESS.md`](docs/3d-quotation/EMBED-WORDPRESS.md).

**Adding a provider** (for example a new WhatsApp vendor): implement the interface in `lib/notify/types.ts`, add a
`case` in `lib/notify/providers.ts`, and set the variable. Template parameter `{{1}}` is always the respectful
address ("Mr. Amit Roy" / "Sir/Ma'am").

## 5. Deployment

### Hostinger (managed Node.js hosting)
1. hPanel → Databases → create a MySQL database and note the database name, username and password.
2. Deploy from GitHub: framework Next.js, Node 22.x, build `npm run build`, output `.next`. **Leave environment variables empty.**
3. Open the site. The setup page appears: enter the database details (host as shown in hPanel, usually `localhost`) and your admin login, then click **Install**.
4. Uploaded files are kept in `~/.evergreen-portal/storage`. They are streamed, and a browser that already has a model
   gets "not modified" instead of downloading it again (file links stay the same for up to an hour; `lib/storage`). To keep them on Cloudflare R2, so big
   files come straight from Cloudflare: Admin → File storage (below). `STORAGE_DRIVER=s3` is for a new installation only: it does not copy files that are on the disk already.
5. To test the customer link before WhatsApp or email is set up, add `DEV_SHOW_OTP=true` (it shows the code on screen). Remove it before sending links to real customers.

### Files on Cloudflare R2
Admin → File storage. The bucket stays private, needs an API token "Object Read & Write" for that bucket only, and the
CORS policy shown on the page (GET and HEAD from the portal's address, with the `Range` header allowed). Enter the account, bucket and the two keys
once and press **Connect**; the page tests them (also from the browser). When the test passes, everything else happens by itself:
1. **Copying.** Every file is uploaded slowly in the background and checked (size, MD5, SHA-256). Files are still read from the
   server. It goes on after a restart and tries failed files again.
2. **On R2.** When every file is copied and checked, models, PDFs, photos and videos come straight from Cloudflare. A new file is
   still saved on the server first and follows to R2 within seconds, so an upload never fails because of R2.
3. **Clean-up.** After 24 hours without an R2 error each file is read back from R2, compared by SHA-256 and only then removed from
   the server (list in the table `StorageLog`). Unknown files are left and listed on the page.

"Back to this server's disk" first copies everything back and checks it. R2 then stays off until an admin presses Connect again.
With `R2_ACCOUNT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` on the host the same starts at server start. The
CORS policy cannot be tested then: without it the 3D viewer still works, through the portal's own address, but slower.
After the clean-up a backup of the server no longer holds the files; the database and `config.json` still have to be backed up.

### VPS
Install Node 22 and MySQL/MariaDB, then run `npm ci && npm run build`. Run `npm start` under pm2/systemd behind Nginx/Caddy with HTTPS
(`client_max_body_size 300m;`). Optionally also run `npm run worker` with Chromium for server-side processing.

## 6. Project layout

```
app/
  team/…                 internal portal (projects, new upload, project page, edit)
  p/[token]/             customer link: OTP gate → 3D viewer
  render/[versionId]/    headless processing page (signed URL, used by the worker only)
  api/…                  upload, send, OTP, signed file serving, report download
components/viewer/       DesignViewer (UI), Scene3D (react-three-fiber), ShadeLoss (units lost to shade), ShadingChart
lib/scene/               sun maths, model loading, panel detection, BVH shading, DesignStage
lib/report/pdf.ts        PDF report
lib/notify/              providers, templates (respectful address), dispatcher
lib/storage/             local + S3 drivers; Cloudflare R2 behind the local driver (state.ts, managed.ts, job.ts, connect.ts)
worker/                  job loop, headless rendering, GLB optimisation
prisma/                  schema (all phases), migrations, seed
scripts/                 make-sample-model.ts, diag-shading.ts
```

Regenerate the sample model with `npm run sample:model`. To debug shading for a model, run
`npx tsx scripts/diag-shading.ts model.glb <lat> <lng> <month> <day> <hour>`; it lists, for each panel,
which object blocks the sun.
