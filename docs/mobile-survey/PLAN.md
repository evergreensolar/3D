# Site-survey mobile app: plan and prototype

**সংক্ষেপে (বাংলা):** সাইট ইঞ্জিনিয়ার ফোনেই পুরো সাইট সার্ভে করবেন: খাতা-পেন লাগবে না। প্রশ্নগুলো ধাপে ধাপে আসবে
(বাড়ির উচ্চতা, তলা, সিঙ্গেল / থ্রি ফেজ, প্যারাপেট, AC কেবল লম্বা, DB কোথায়, ছবি …)। আসল জিনিস (USP) হলো ছাদের নকশা:
আঙুল দিয়ে নিখুঁত দাগ টানতে হবে না: "A থেকে সামনে 10.5 মিটার → ডানে 90° → 6 মিটার → বন্ধ করো" এভাবে দিক আর মাপ
বলে বলে ছাদ আঁকা হবে, পয়েন্টগুলোর নাম নিজে থেকে A, B, C, D হবে। হাতে বাঁকা দাগ টানলেও অ্যাপ নিজে সোজা করে নেবে,
শুধু মাপগুলো লিখে দিতে হবে। দুটো পয়েন্ট বেছে "Connect" চাপলে জুড়ে যাবে, কোণ 90° না হলে 95° লিখে দেওয়া যাবে,
আর মাপ না মিললে অ্যাপ বলবে কোন কর্ণ (diagonal) মেপে নিতে হবে। জয়স্টিক দিয়ে পয়েন্ট ঠিক জায়গায় সরানো যাবে।
শেষে এই নকশা সোজা ডিজাইন স্টুডিওতে খুলবে, ডিজাইনারকে আর নতুন করে আঁকতে হবে না।

![Screens: questions, sketch by direction + length, free-hand straightened, closure check and obstacles](mockups.png)

Status: **live at `/survey-app`** (section 13): the whole form, the roof sketch and photos / videos, kept on the phone
first, then **sent in two levels** (section 14): level 1 at the customer's house (form + photos + the customer's
code), level 2 the videos, on the way. Decisions still marked **[decide]** are open.

---

## 1. Goal

- A site engineer finishes a complete survey on the phone, on the roof, in one visit, without paper.
- A plain rectangular RCC roof is sketched with its lengths in **under 60 seconds**; an L-shaped roof with a stair room
  and a water tank in about 3 minutes.
- What the engineer sends is good enough for the designer to start in the Design Studio straight away: the roof outline,
  obstacles, heights and north are already there. No redrawing from a photo of a hand sketch.
- Works with weak or no mobile signal on the roof; sends everything when the signal comes back.

## 2. What it builds on (already in the portal)

| Already there | Used for |
|---|---|
| `/field`: site engineers sign in with mobile + OTP, see surveys assigned to them, upload photo slots (`app/field`) | The app's home, sign-in and photo upload |
| The survey format PVERP sends (`lib/erp/schema.ts`, `docs/erp-api.md`): roof type, floors, floor height, parapet, slope, north, edges, diagonals, obstacles, electrical (phase, sanctioned load, AC cable run, DB-to-roof, earthing, LA), required photo slots | The app fills the same format, so everything downstream (routing, round robin to designers, AI draft, designer views) works unchanged |
| Sketch geometry: lines, faces, snapping to 0/45/90°, lengths at an angle, offsets (`lib/design/sketch.ts`, `snap.ts`), units m / ft-in (`units.ts`) | The roof sketch engine |
| 3D build of a roof with obstacles (`lib/design/build3d.ts`) and auto layout of panels (`autolayout.ts`) | Live 3D preview and "about N panels fit" on the phone |
| Design requests assigned round robin to designers (`lib/erp/assign.ts`) | A finished survey goes straight into a designer's queue |

## 3. App type

**Recommended: an installable web app (PWA) inside the portal (`/field`), not a Play Store app at first.**

- Free. Play Store needs a one-time developer fee (about $25) and an iPhone App Store account costs about $99 a year.
- One code base with the portal; the sketch engine and the 3D preview are the same code the Design Studio uses.
- "Add to Home screen" gives an app icon, full screen, offline storage, camera, GPS and the compass (Android Chrome;
  on an iPhone the compass needs one tap to allow it).
- Later, if needed, the same app can be wrapped for the Play Store (Trusted Web Activity / Capacitor) without
  rewriting it. **[decide]** Play Store needed in phase 1, or is the home-screen app enough?

## 4. The questions (form)

Short steps, one screen each, big buttons, Bengali / English switch, units m or ft-in. Anything already known (from
PVERP or the enquiry) is pre-filled and only confirmed. Fields marked ★ are new to the survey format (they go into
`additional` first, later into the schema proper).

1. **Customer & connection**: name, mobile (pre-filled), address with GPS pin (auto, accuracy shown), DISCOM,
   consumer number, **connection phase: single / three**, sanctioned load (kW), meter type, average monthly units,
   photo of the bill (OCR to pre-fill consumer number / load is a later idea).
2. **Building**: floors, floor height (or ★ total building height, the other is worked out), roof type
   (RCC / tin shed / asbestos / tiled / other), ★ roof access (stairs, ladder, none), ★ roof condition
   (good / cracks / leakage), more than one roof level (yes / no).
3. **Parapet**: yes / no; if yes, height (one value, or ★ per edge from the sketch: tap an edge, type its height).
4. **Roof sketch** (section 5): the USP.
5. **Obstacles**: placed on the sketch (section 5.6): stair room, water tank, pillar, vent, skylight, neighbour wall,
   tree, other; size and height; height measured / from photo / estimated.
6. **Shade**: tall buildings or trees nearby (direction, distance, height); the four horizon photos.
7. **Electrical**: where the DB / meter is, DB-to-roof distance, **AC cable length** (DB to inverter), ★ DC cable
   length (panels to inverter), inverter location, earthing surface (soil / rock / concrete), ★ earthing pit distance,
   lightning arrester (standard / ESE / none).
8. **What the customer wants**: capacity they asked for, on-grid / off-grid / hybrid, structure (standard / elevated /
   flush), ★ structure height they prefer, ★ PM Surya Ghar subsidy (yes / no), notes.
9. **Photos**: the required slots (4 roof corners, 4 horizons, compass, DB / meter, bill) with a sample picture for each,
   plus one per obstacle and an optional walk-around video. Photos are made smaller on the phone (longest side
   2560 px) before upload.
10. **Check and send**: a list of what is missing (red) or doubtful (orange: a closure error, GPS far from the address,
    a parapet of 0, a cable run shorter than the building height …). Send is allowed only when nothing is red.

## 5. The roof sketch (the USP)

The phone screen is too small to draw accurately with a finger, so the sketch is built from **directions and lengths**,
the way a surveyor writes it down: "from A, 10.5 m, turn right 90°, 6 m …". The finger only chooses; the numbers make
the shape. Every corner gets a letter automatically (A, B, C …) and every line shows its length.

### 5.1 Screen layout (portrait)

- Top two thirds: the drawing, auto-zoomed to fit, grid, north arrow, letters on corners, lengths on lines.
- Bottom third: a control panel that changes with the step:
  - **Direction pad / joystick** (left): push it to pick the direction of the next line. It snaps to straight ahead and
    to 90° left / right (and 45° when held); a small dial shows the angle, `−1°` / `+1°` buttons or typing an angle
    (e.g. 95°) for a corner that is not square.
  - **Length keypad** (right): big digits, `.`, m / ft-in switch, `↵ Next`.
  - Row of actions: **Undo**, **Close shape**, **Connect**, **Diagonal**, **Free-hand**, **Obstacle**, **3D**.

### 5.2 Drawing by direction and length (main mode)

1. Tap the first corner anywhere: it becomes **A**.
2. Joystick → direction (first line: any direction, usually "up"), type `10.5`, `Next` → line A–B of 10.5 m, point **B**.
3. The joystick now starts from the last direction; push right = turn right 90°. Type `6`, `Next` → B–C, point **C**.
4. Repeat. A corner that is not 90°: push towards it and fine-tune with `±1°`, or type the angle.
5. **Close shape**: joins the last point to A. The app works out the closing line's length and angle and compares it with
   what the engineer measures for it ("C–A should be 6.02 m: measured?"). See 5.4.

A rectangle is: tap, `10.5 ↵`, right, `6 ↵`, right, `10.5 ↵`, Close → done (four taps on the pad, three numbers).

### 5.3 Free-hand, then straighten (quick mode)

- Draw the roof roughly with a finger in one stroke.
- The app straightens it: the stroke is cut into straight pieces (corner detection), each piece snapped to the nearest
  0 / 45 / 90° relative to its neighbour when within ±8°, short wiggles removed. Corners get letters.
- It then asks for each length in turn, highlighting one line at a time ("A–B?" → keypad). After every number the shape
  redraws to the true size.
- Anything wrongly straightened: tap the corner → "not 90°" → type the angle.

### 5.4 Connecting points, diagonals and the closure check

- **Connect**: tap two points (or pick them from chips `A B C D …` under the drawing, easier than hitting them), press
  Connect → a line between them, with its computed length shown. Used for an inner wall, a level change, or a ridge.
- **Closure error**: when a shape is closed, the app shows how far the measured lengths and angles miss the start
  point. Within 1 % or 10 cm: fine (green). More: orange, with a hint.
- **Diagonal**: when corners are not truly 90°, angles from the eye are the weakest part. The app asks for one diagonal
  per four-sided part ("measure A–C"), and from the side lengths plus diagonals it computes the exact shape
  (triangles). This is the method surveyors use and it removes the need to measure angles at all.
- Every number can be changed later: tap a line → new length; tap a corner → new angle; the rest of the shape follows.

### 5.5 Joystick for fine placement

- For anything that is not a corner of the outline (an obstacle, a pillar, the inverter spot, a level change), a
  crosshair sits in the middle of the drawing and the **joystick moves the drawing under it** (slow near the centre of
  the stick, faster at the edge, with haptic clicks when it snaps to a line, a corner, or a 0.5 m step).
- "Place" drops the thing at the crosshair; a box shows its distance from the two nearest edges, and those distances
  can be typed exactly instead ("1.2 m from A–B, 0.8 m from B–C").

### 5.6 Obstacles

- Pick a kind from icons (stair room, tank, pillar, vent, skylight, neighbour wall, tree, other).
- Size: width × length (or diameter for a round tank) and height; place it with the joystick or by distances.
- Height source: measured / from a photo / estimated (as in the current format).
- Each obstacle asks for its photo straight away (camera opens, slot `OBSTACLE_n`).

### 5.7 Roof types

- **RCC flat**: outline + parapet (one height or per edge) + obstacles.
- **Tin shed / asbestos**: outline + **ridge** (Connect two points, or "ridge in the middle" button) + slope given as an
  angle *or* as eave height and ridge height (the app works out the other); mono-slope, gable (two sides) or more;
  ★ purlin spacing if known.
- **More than one level**: each level is its own shape with its height above the main roof (a "Level" switch at the top
  of the drawing); a raised part can be drawn inside or next to the main roof.

### 5.8 North

- "Point the phone along A–B and tap": the phone's compass gives that line's bearing, which turns the whole sketch to
  true north (`northBearingDeg`). The compass photo stays required as a check, because steel and wiring on a roof can
  disturb a phone's compass; the app warns when the reading jumps around.
- Or set north from the satellite map: a small map of the GPS spot with the outline on top, turned by hand to match.

### 5.9 Live check on the phone

- **3D** button: the same 3D the portal uses, with parapet, obstacles and levels, to see that the sketch is right.
- "About N panels / X kW fit" from the portal's auto layout (rough, shade not counted): useful to tell the customer on
  the spot, clearly marked as an estimate.

### 5.10 What the sketch produces

- `roof.edges` and `roof.diagonals` (the current format) for compatibility, and ★ `roof.sketch`: corners with
  coordinates in metres, lines, levels with heights, ridge lines, parapet per edge, obstacles with position and size.
- The Design Studio opens a survey with `roof.sketch` as a ready outline (the same geometry it already edits): the
  designer starts from the engineer's roof instead of redrawing it from a photo.

## 6. Offline, saving and upload

- Everything is saved on the phone as it is typed (IndexedDB), so a closed browser or a dead battery loses nothing;
  a survey can be finished later.
- Photos and videos go into an upload queue that retries in the background; the screen shows "3 of 14 sent".
- **Where photos go [decide]:**
  - **Portal storage** (works now, with the file speed-ups already done), or
  - **PVERP's R2** through PVERP's upload API (`/api/third-party-vendor/uploads/presign`): photos go from the phone
    straight to R2, never through our server. It accepts images, PDF, video and audio, which is exactly the survey
    material. For this the portal needs from PVERP: a long-lived integration key (not a person's login token), and an
    endpoint that gives a viewing link for a stored key (the doc has none), so designers can see the photos.

## 7. Where a survey goes [decide]

- **A.** The app sends the survey to the portal (same format as PVERP's API 1); the portal makes the design request,
  assigns it to a designer in turn, and sends the survey on to PVERP (a new PVERP endpoint), so PVERP keeps it too.
- **B.** The app sends it to PVERP, and PVERP forwards it to the portal as today. Simpler for the portal, but PVERP has
  to accept the new fields (`roof.sketch` …) and the app then needs PVERP's login.

Recommended: **A**, because the sketch and its checks live in the portal, and the engineers already sign in to `/field`.

## 8. Who signs in

- Site engineers already have `/field` accounts (mobile + OTP over WhatsApp / email) and surveys assigned to them.
- **[decide]** Also allow an engineer to start a new survey without an assigned one (walk-in customer)? Then the app
  asks for the customer first and the survey goes into the queue like any other.

## 9. Security

- Same rules as the portal: zod validation of every field, sizes and counts limited, signed upload links,
  an engineer sees only their own surveys, the IP shield and rate limits apply.
- Customer mobile numbers and addresses stay in the survey; never in links. GPS is taken only while the app is open.

## 10. Build order

| Phase | Contents | Done when |
|---|---|---|
| 0 | Decisions above; agree with PVERP on where surveys and photos go | Answers written here |
| 1 (MVP) | Home-screen app on `/field`; steps 1–3 and 6–10 of the form; sketch by direction + length (5.2), Close + closure check + diagonals (5.4), obstacles with distances (5.6), RCC and tin shed with ridge (5.7); offline save + upload queue; send to the portal; Design Studio opens `roof.sketch` | Two engineers survey 5 real roofs; each sketch within 1 % of tape measurements; a rectangle in under 60 s |
| 2 | Free-hand + straighten (5.3), joystick placement (5.5), levels, parapet per edge, compass bearing along an edge (5.8), live 3D and panel estimate (5.9), Bengali throughout | Engineers prefer it to paper |
| 3 | Play Store build (if wanted), Bluetooth laser distance meter (types the length in by itself), bill OCR, customer signature on the phone | As needed |

## 11. Tests to write with it

- Sketch maths: rectangle and L-shape from lengths and turns; closure error; shape from sides + diagonals (exact and
  with 1 % measurement noise); straightening of a noisy free-hand stroke into the right corners.
- Format: every survey the app produces passes `surveySchema`, and the Design Studio opens its `roof.sketch`.
- Offline: answer, close the browser, reopen → nothing lost; upload resumes after the network returns.
- Phone sizes: 360 × 640 (small Android) to 430 × 932, one hand, in sunlight (high contrast mode).

## 12. Open questions (answer before phase 1)

1. Photos in portal storage or PVERP's R2 (and can PVERP give an integration key and a viewing-link endpoint)?
2. Survey goes to the portal first (A) or to PVERP first (B)?
3. May an engineer start a survey without an assigned one?
4. Play Store needed, or is the home-screen app enough?
5. ~~Which questions from PVERP's current survey form are missing above?~~ Answered with screenshots of PVERP's
   "Site Survey Details": every field is in the prototype (table in section 13).

## 13. Prototype (built)

**Open it:** sign in, then `https://design.evergreensolar.co.in/survey-app` on a phone. Site engineers see a yellow
"সার্ভে অ্যাপ (পরীক্ষা)" card on `/field`; the design head and admins have a "Survey phone app (prototype)" button
on Design requests. Everything typed, drawn, photographed or filmed stays in that phone's browser (form in
localStorage, photos / videos in IndexedDB) until it is sent (section 14). Photos are made smaller
on the phone (longest side 2560 px). The page alone may use the GPS (`Permissions-Policy: geolocation=(self)`).

**Language:** a বাংলা | English switch sits at the top of every screen (home, form and roof sketch). The choice is
kept on the phone (`evg.survey.lang`); the app opens in English until the engineer picks বাংলা. Every text is written in both languages side by side (`t("বাংলা", "English")`,
`components/survey/lang.tsx`). Whatever the screen language, what goes to PVERP is the same: choice keys and
English labels. Free text (notes, shadow details) is sent as typed. Picture: `language-switch.png`.

Start from: an engineer's assigned surveys in the portal, a **sample PVERP request** (made-up customer, pre-filled
like the real one will be), or a blank form (walk-in).

Steps: 1 Request (read-only, as PVERP has it: enquiry, FREE / PAID, preferred / scheduled date, requested on, fee,
requested by (sales), project coordinator, assigned engineer, site incharge; call / directions buttons) · 2 Customer &
connection · 3 Building & roof (+ parapet) · 4 Roof sketch (section 5) · 5 Obstacles & shade · 6 Electrical ·
7 What the customer wants · 8 Photos & videos · 9 Check (red = must, orange = doubtful, tap to jump) with the API 1
body as JSON (download).

PVERP's "Site Survey Details" fields and where they are:

| PVERP | Prototype | API 1 |
|---|---|---|
| Client name, phone, email, site address, GPS | 2 Customer (GPS button with accuracy) | `customer.*` |
| System type, required capacity | 3 System | `system.type`, `system.capacityKw` |
| Roof type (RCC with roof thickness), roof degree, number of floors / floors count, floor height | 3 Building | `roof.type`, `roof.slopeDeg`, `roof.floors`, `roof.floorHeightM`; thickness in `additional` |
| Parapet wall height, parapet wall width | 3 Parapet | `roof.parapetHeightM`; width in `additional` |
| Water tank height / width, staircase height / width | 5 (or taken from the obstacles on the sketch) | `additional` + `obstacles` |
| Shadow details | 5 Shade (text, quick choices, list of shade sources) | `additional` |
| Earthing surface, lightning arrester | 6 Electrical | `electrical.*` |
| Structure required (e.g. Man height) | 7 What the customer wants | `system.structureRequired` (Man height → ELEVATED) + `additional` |
| Photos: Inverter position, Panel installation, Earthing installation, Main switch area, LA position, Additional 1–4 | 8 Site photos | slots `EXTRA_INVERTER_POSITION` … `EXTRA_ADDITIONAL_4` |
| Documents: Electricity bill | 8 Documents (photo or PDF) | `ELECTRICITY_BILL` |
| Videos 1–3 | 8 Videos (+ walk-around) | `EXTRA_VIDEO_1..3`, `WALKAROUND` |
| (ours) roof corners, horizons, compass, DB / meter, one photo per obstacle | 8 Roof & sky, obstacle photos | the API's required slots |
| (ours) phase, DISCOM, consumer no., sanctioned load, meter, monthly units, access, condition, levels, AC / DC cable, DB distance, earthing pit, inverter place, PM Surya Ghar, notes | 2, 3, 6, 7 | `electrical.*`, `notes`, `additional` |

Code: `lib/survey/roof-sketch.ts` (geometry, `tests/roof-sketch.test.ts`), `lib/survey/form.ts` (form, checks, API 1
body, `tests/survey-form.test.ts`: a complete form passes `surveySchema` and `crossCheck`), `lib/survey/filestore.ts`,
`components/survey/RoofSketch.tsx`, `components/survey/SurveyApp.tsx`, `app/survey-app/page.tsx`.

Not in the app yet: forwarding the phone survey to PVERP (needs PVERP's endpoint, section 7), compass north (5.8), tin-shed slope sides,
levels, live 3D, the Design Studio opening `roof.sketch`.

## 14. Two-level sending (built)

**বাংলায়:** গ্রাহকের বাড়িতে ভিডিও আপলোডের জন্য আর অপেক্ষা করতে হয় না। **ধাপ ১** (গ্রাহকের বাড়িতে): "সার্ভে জমা দিন"
চাপলে ফর্ম, নকশা, ছবি আর বিল যায়, আর গ্রাহকের WhatsApp / ইমেলে ৬ অঙ্কের কোড যায়। গ্রাহক কোডটা বললে ইঞ্জিনিয়ার লিখে
"নিশ্চিত" চাপেন: এরপর ইঞ্জিনিয়ার বেরিয়ে যেতে পারেন। **ধাপ ২** (রাস্তায়): ভিডিও ২ MB-র টুকরোয় যায়; নেট চলে গেলে থেমে
থাকে, নেট ফিরলে যেখানে থেমেছিল সেখান থেকে আবার শুরু হয়। সব ছবি পৌঁছলেই সার্ভে ডিজাইনারের কাছে যায় (পালা করে), ভিডিও
পৌঁছনোর সঙ্গে সঙ্গে সার্ভের সঙ্গে জুড়ে যায়।

| Level | Where | What goes | Done when |
|---|---|---|---|
| 1 | At the customer's house | The form (checked like PVERP's API 1), the roof sketch, every photo and document; a 6-digit code to the customer's WhatsApp (and email when given) | The customer's code is typed in: the engineer may leave. Once the photos are in, the survey enters the designers' queue (round robin) |
| 2 | On the way | The videos | Every video is in: the survey is complete |

How it works:

- **Order:** photos and documents of every sent survey first, videos after. Videos may start before the customer
  confirms if the photos are already in; they never hold up level 1.
- **Parts:** every file goes in 2 MB parts (`PUT /api/survey-app/submissions/:id/files/:slot?part=N`). A dropped
  network loses at most the part that was on its way; the phone asks which parts arrived
  (`GET /api/survey-app/submissions/:id`) and goes on from there, also after the app was closed and opened again.
  The server joins the parts on disk (a 300 MB video is never held in memory), checks the size and the first bytes
  (a photo slot takes only a picture, a video slot only a video, the bill a picture or a PDF), and stores it.
- **The customer's code:** HMAC only, 10 minutes, 5 wrong tries, a new code at most every 45 s and 5 an hour. Changing
  the customer's mobile / email cancels an old code. Until real WhatsApp / email is connected the code is the shared one of Team → Users
  (as everywhere in the portal). WhatsApp template (Meta): `WA_TEMPLATE_SURVEY_OTP`, body params
  {{1}} customer, {{2}} code, {{3}} engineer, {{4}} minutes.
- **After the code:** the survey on the phone is locked (it can no longer be changed). Before the code, a change is
  sent again by itself.
- **Who:** the engineer named in the survey is always the signed-in person, whatever the phone sends; an engineer sees
  only their own submissions. A survey already assigned to the engineer (same enquiry number) is filled in;
  anything else (walk-in, sample) becomes a new survey ("from the survey phone app" on the survey page).
- **Designers** see videos still on their way as "Video on its way from the engineer's phone"; each one that arrives is
  added to the survey and noted in its history.
- **Keep the app open** while videos go: a phone browser pauses a page that is in the background. The app keeps the
  screen awake while it is sending. If it was closed, opening it again picks up where it stopped.

Code: `lib/survey/send.ts` (shared), `lib/survey/submit.ts` (server), `lib/erp/service.ts` `acceptPhoneSurvey`,
`app/api/survey-app/submissions/**`, `components/survey/sender.tsx` (the phone's queue), `SendLevels` in
`components/survey/SurveyApp.tsx`; tables `FieldSubmission`, `FieldSubmissionFile`; tests `tests/survey-send.test.ts`.

## 15. Survey form from the portal, drafts, and the photo crash (built)

**Survey form (admin / CTO).** Team → *Survey form* (`/team/survey-form`, ADMIN and DESIGN_HEAD) lists every photo,
video and document slot: shown or not, required or optional, Bengali and English name, hint, section, order, and
"Add a slot" for new ones (code `EXTRA_<NAME>`, any kind). Obstacle photos can be required, optional or not asked.
Stored in AppSetting `surveyForm` (`lib/survey/slot-config.ts`, `slot-config-server.ts`). The phone app reads it
each time `/survey-app` opens, so nothing is rebuilt. On the server, a built-in slot made optional or switched off is
no longer required for anyone (PVERP's surveys too: `crossCheck`, `expectedSlots`, AI readiness); a new required
slot is required on the phone app only. Built-in slots keep their kind of file.

**Drafts.** Every change is kept on the phone at once (localStorage, photos in IndexedDB). A *Save draft* button
sits on every step, and a draft also goes to the portal (`FieldDraft`, `/api/survey-app/drafts`) when the engineer
moves to another step, leaves the app, the network comes back, or every 30 s while typing. The header says where
the draft is ("draft saved 10:42 ✓" / "kept on the phone"). After a crash or restart the app opens the same survey
on the same step. A draft not on this phone (new phone, app data cleared) can be restored from the list; photos stay
on the phone that took them (camera photos are also in the gallery album "Evergreen Survey"). Only the engineer who
saved a draft can read it; it is removed when the whole survey has arrived, or the survey is deleted on the phone.

**The photo crash (APK 1.1).** Decoding a full-size camera picture (12–108 MP) in the web page ran the page's
process out of memory, and Android then closed the whole app. Now: the app makes the photo smaller itself before the
page sees it (decoded already scaled down, turned upright, 2560 px JPEG, served by `ShotProvider`); if the page's
process dies anyway the app opens the page again instead of closing (`onRenderProcessGone`); a photo taken while the
phone closed the app (the camera needed the memory) is handed to the right slot when the app is back; a broken or
empty picture (the 1 KB "photo") is refused with "take it again" instead of being kept; photos are processed one at a
time. In a browser (no app) the page itself does the one-at-a-time and broken-photo checks.

## 16. Sketch round 4: closing wall fits, north on the sketch, photos optional (Dec 2026)

- **Closing wall fits by itself.** When the engineer types the measured length of the last wall (or of a
  "connect" line between two corners) and it does not match the drawing (for example the drawing says 9 m, the
  tape says 8 m because a corner was 88° and not 90°), `fitCorners` (lib/survey/roof-sketch.ts) turns the corners a
  little so the shape closes at the measured length. Every wall keeps its length. It makes the smallest total
  change (least squares), works for any number of walls, and never touches a corner angle the engineer typed.
  The phone lists what changed ("B 90°→88.4°"); ↶ Undo puts it back. If no shape can have those lengths it says
  so (re-measure), and it refuses a fit that would make walls cross. A change above 8° is shown as a warning.
- **Connect ends.** When the engineer walks every wall, the last one back to corner A, but small angle slips leave
  the end beside A on the drawing (any number of walls, 4, 10 or 16), "⊕ Connect ends" joins the end to A: the
  last wall becomes the closing wall with its measured length, and `fitCorners` turns the corners so it meets.
  No length changes. The phone suggests it by itself when the end lands near A.
- **North on the sketch.** "🧭 North" in the sketch: Up / Right / Down / Left, ±1° / ±10°, or the phone's compass
  held flat along wall A–B. An N–S arrow sits in the drawing's corner and turns with it. It goes into the survey as
  `roof.northBearingDeg` (clockwise from the sketch's "up" to true north) and `sketch.north`. The check page warns
  (orange, not blocking) when it was not set. The Design Studio plan is always north-up, with its N arrow.
- **Photos optional by default.** Every photo/video slot and obstacle photos start as not required. A form the
  admin saved before this change is read with nothing required (once; stored forms now carry `v: 2`). The admin
  can tick "Required" again on Team → Survey form.

## 17. Guided measuring: the phone leads, the system checks (Dec 2026)

"📏 Guided measure" in the sketch. The phone says what to do, step by step, and nothing goes into the sketch
until every question it raises is answered (lib/survey/guided.ts, components/survey/GuidedMeasure.tsx).

1. **Direction of each wall from the sensors.** The engineer lays the phone flat on the parapet, its long edge
   against the wall, its top towards the next corner, and presses once. A level bubble shows when it is flat; the
   reading is taken by itself after 1.5 s without movement. The turn at each corner comes from the gyroscope (not
   upset by steel in the roof); the compass gives north and is the fallback if the app was closed in between.
2. **Length from the tape.** A photo of the tape at the far corner, the finger on the mark. The engineer taps the
   spot; the phone reads the numbers there (tesseract.js, served from our own `/ocr`, copied in by
   `scripts/copy-ocr.mjs` before every build: no outside service, no cost) and offers them to pick. "804" is
   804 cm; a small number like "4" asks how many whole metres came before. The result is always shown for a ✓.
   Typing is always possible. The photo stays with the survey as `EXTRA_TAPE_<n>` (proof of the length).
3. **Final check.** The phone goes back on wall A–B: the difference is the gyroscope's drift, which is taken out
   of every corner in proportion to time.
4. **Cross-questions.** A "corner" that barely turns (< 8°), a turn of almost 180° (phone the wrong way round),
   compass and gyroscope disagreeing by > 15°, a wall under 30 cm or over 80 m, drift over 10°, a shape that does
   not close or needs a corner changed by more than 4°, the last wall pointing > 6° away from the drawing, walls
   crossing. Each one: "Measure again" (goes straight to that step) or "Yes, it is right" (kept in the record).

Lengths are never taken from the sensors: a phone's motion sensors cannot measure distance well enough.

**Guided measuring, after the first test on a phone (Dec 2026).**
- *Two ways to hold the phone* on each wall: flat on the wall top (its top towards the next corner), or upright with
  its back pressed flat on the wall (standing facing the wall). The pose comes from the full orientation
  (`phonePose` in `lib/survey/guided.ts`): flat → the heading of the phone's top; upright (within 20° of vertical,
  portrait or landscape) → the heading its back faces, and the wall runs a quarter turn to the side the next corner
  is on (`wallHeading`). That side is asked once on the screen ("Facing the wall, which side is corner B on?") and
  kept in the run (`side`): it stays the same all the way round. Readings keep their pose (`Cap.pose`); a reading
  only counts when the phone was held the same way for the whole steady time.
- *"This corner is A"*: at each corner after the third wall the guide now offers **✓ This corner is A: every wall is
  measured** (the last wall measured already ended at A), next to "To a new corner" and "One more wall to A".
  A new wall chosen by mistake (not measured yet) has **↶ Wrong choice: back to the last question**.
