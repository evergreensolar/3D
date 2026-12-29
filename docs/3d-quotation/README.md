# 3D Configurator Quotation (Mode B)

A customer-facing quotation where a **fixed base package** is shown on a 3D house and every component
can be upgraded or downgraded with a live **± price difference**. It runs alongside the classic BOM
quotation (Mode A), which is not changed in any way.

- Staff: `/team/quotes` (dashboard) · `/team/quotes/new` · `/team/quotes/<id>` · `/team/quotes/admin` (prices & rules)
- Customer: `/q/<token>` (mobile + OTP, then the configurator; Bengali by default)
- ERP: `POST/GET /api/erp/v1/quotes` and the `quote.finalized` / `quote.converted` / `quote.cancelled` webhooks (see [API.md](API.md))

See [PLAN.md](PLAN.md) for the original analysis and decisions, [INTEGRATION.md](INTEGRATION.md) for merging and rollout.

## Architecture

```
modules/configurator-quote/
  engine/    Pure TypeScript, no I/O. Runs in the browser (instant feedback) AND on the server (authority).
             pricing.ts (price()), inverter.ts (auto-sizing), conditions.ts (rules), recommend.ts (guided
             assistant), finance.ts (subsidy/savings/EMI), bom.ts (option → ERP materials), diff.ts (what changed),
             parse.ts (EN/BN capacity input), format.ts (₹ Indian grouping, Bengali digits)
  seed/      catalog.ts — every seeded price, rule, text and setting (single place to review)
             demo.ts — 5 demo quotes for development
  server/    Prisma-backed services: catalog loader, quotes (create/save/finalize/share), customer OTP,
             ERP webhooks + convert-to-project, PDF, admin CRUD + CSV, settings, view helpers
  scene/     layout.ts (pure geometry, unit-tested) + HouseScene.tsx (React Three Fiber, lazy-loaded)
  ui/        Configurator, SlotSheet, Questionnaire, Coach, QuoteGate, QuotePanel, AdminConsole, NewQuoteForm
  i18n/      EN/BN string table, t() and tx()
app/ (thin route files only)
  api/cq/quotes, api/cq/quotes/[id]/[action], api/cq/admin/[entity]   staff APIs (session + same-origin)
  api/q/[token]/[action]                                               customer APIs (link + OTP cookie)
  api/erp/v1/quotes                                                    ERP API (API key + HMAC)
  q/[token], team/quotes/*                                             pages
```

**Price authority.** The browser runs the same engine only to show prices instantly. Every save, the
debounced "checking price" call, finalize, the PDF and the ERP payload are priced on the server from the
*selection* (`requestedKw`, `panelCount`, `floors`, `choices`, …). The selection schema has no price
fields; anything else in the body is ignored. Finalize recomputes once more and stores an immutable version
with a catalogue snapshot, so later price edits never change a finalized quote.

## Run, seed, test

```bash
cp .env.example .env            # DATABASE_URL, SESSION_SECRET (≥ 32 chars), APP_URL
npm install
npx prisma migrate deploy       # or let the app's /setup runner apply prisma/migrations
npm run db:seed                 # team users (password evergreen123) + demo project + 5 demo 3D quotes
npm run dev
```

The catalogue seeds itself on first use (`loadCatalog()` → `seedCatalog()` when the slot table is empty),
so production needs no seed script.

Tests:

```bash
npm test                                                   # all unit tests; DB tests skip without DATABASE_URL
DATABASE_URL=mysql://… npx tsx --test tests/cq-service.test.ts   # OTP limits/lockout, tampering, finalize, links, discounts
DATABASE_URL=mysql://… npx tsx --test tests/cq-discount.test.ts  # price differences with a discount, approvals kept
BASE_URL=http://localhost:3000 node tests/e2e/cq-happy-path.mjs  # Playwright: sales → share → OTP → upgrade → confirm
```

- `tests/cq-engine.test.ts` — 43 pricing/parsing/subsidy/savings/BOM/recommendation tests (worked examples below)
- `tests/cq-scene.test.ts` — 3D layout geometry and hotspot anchors
- `tests/cq-service.test.ts` — needs a database; creates and deletes its own quotes
- `tests/e2e/cq-happy-path.mjs` — needs a running, seeded app with the console OTP provider (start the app with `OTP_FIXED_CODE` set and give the test the same value)

### Useful env

| Variable | Effect |
|---|---|
| `CONFIGURATOR_QUOTE=off` | Emergency switch: hides Mode B for every role (overrides `enabledRoles`). |
| `WHATSAPP_PROVIDER` / `EMAIL_PROVIDER` | `console` (default, prints messages; OTP is the shared code of Team → Users), `meta` / `webhook` / `pverp` (WhatsApp through PVERP, switched on by an admin on the ERP connection page), `smtp`. Codes go on WhatsApp (+ email when the customer gave one) — **never SMS**. Same as the rest of the portal. |
| `OTP_FIXED_CODE` | `off` forces random codes even with the console provider; a 6-digit value fixes the code (dev only). |
| `DEV_SHOW_OTP=true` | With WhatsApp and email both on the console, returns the code to the browser for local testing. |

## Pricing model (how a number is made)

```
total = package.basePrice                       (largest configurable kW tier ≤ the system's DC kWp)
      + Σ slot lines                            (cost of selected option − cost of the package's baseline option)
      + (panelCount − baselinePanelCount) × extraPanelRate
      − discount                                (staff only, within the role limit, reason required; one an admin
                                                approved stays when anyone saves other changes; the page
                                                sends a discount only when it was changed there)
rounded to whole rupees; GST shown inclusive or exclusive (settings.engine.taxDisplay / pricesIncludeGst)
```

The "+₹ / −₹" on an option, the kit cards and the suggested upgrades compare totals with the same discount on both
sides. Saves and approvals of one quote run one after the other; if it changed while sales were approving it, they are
asked to look again.

Each option has price **terms** (`FIXED`, `PER_PANEL`, `PER_KW`, `PER_FLOOR`, `PER_METRE`,
`DELTA_VS_BASELINE_SKU`). A line costs the selected option at the *actual* quantity minus the baseline option
at the *included* quantity, so lighter structures give negative deltas and the customer sees "You save ₹…".

Automatic rules: panels → kWp → tier; inverter = the smallest of the chosen family/phase whose AC rating
keeps DC/AC within `[dcAcMin, dcAcMax]` (else the smallest that is not undersized); three-phase above
`threePhaseAboveKw`; roof-area warning (`panels × panelArea × roofAreaFactor` vs the site's roof area);
min/max kW and panel limits.

### Structure designs (priced by panel-count band)

A mounting structure is engineered as a whole, so structures that have **designs** are priced by design,
not per panel. Each design covers a band of panel counts for one structure option (low-rise, high-rise, …),
has a number of tiers, a cost, a layout note and its engineering files (the `.BEN` analysis file, drawings).

| Panels | Low-rise | High-rise | Tiers |
|---|---|---|---|
| 1–6 | ₹18,000 | ₹33,000 | single tier (6 panels side by side, east–west) |
| 7–10 | ₹30,000 (single tier ₹31,000) | ₹55,000 (single tier ₹57,000) | 2 (or 1) |
| 11–14 | ₹42,000 | ₹77,000 | 2 |
| 15–20 | ₹60,000 | ₹1,10,000 | 2 |
| 21–30 | ₹90,000 | ₹1,65,000 | 3 |
| 31–40 | ₹1,20,000 | ₹2,20,000 | 4 |

*(Seeded placeholder costs — replace them in Prices & rules → Structure designs.)*

- The design used is the smallest band that covers the panel count; where a band has a single-tier and a
  two-tier design, the selection's `structureTiers` picks one (default: the first by `sort`).
- The structure line = selected design cost − the baseline option's design cost at the package's included
  panel count. A 7-panel low-rise system therefore uses the **10-panel design** (+₹12,000 over the 6-panel one).
- The UI links it all: adding a 7th panel shows a hint before the click ("one more panel needs the 10-panel
  structure: +₹12,000"), a toast after it, the structure sheet shows the band, spare places, the next band,
  the tier choice and a price-by-band table; staff also get the design files.
- The 3D layout follows the tiers (`cols = ceil(panels / tiers)`).
- Options without designs (tin-shed rail, flush mount) keep their per-panel terms. Gaps between bands are
  reported by the admin smoke test and priced with a `STRUCTURE_NO_DESIGN` warning.
- The finalized version stores the design used (`catalogSnapshot.structureDesign`); the PDF prints it and the
  ERP webhook sends it with links to its files.

**Worked example — 3 kW, 6 → 7 panels (550 Wp, low-rise):** +₹10,000 panel, +₹1,500 installation,
+₹12,000 structure (₹30,000 10-panel design − ₹18,000 6-panel design), +₹1,000 inverter (3.85 kWp → 3.6 kW):
₹1,75,000 → **₹1,99,500**.

### Worked examples (all in `tests/cq-engine.test.ts`, seeded prices)

| Selection | Result |
|---|---|
| 3 kW, defaults (6 × 550 Wp, RCC low-rise, G+1) | ₹1,75,000 |
| 3 kW, Premier 620 Wp | auto 5 panels (3.1 kWp): panels 5 × 14,300 − 6 × 10,000 = +₹11,500, installation one panel fewer −₹1,500, structure unchanged (same 6-panel design) → **+₹10,000 = ₹1,85,000** |
| 3 kW, Premier 620 Wp × 6 | 3.72 kWp → DC/AC above 1.2 on a 3 kW inverter → auto-steps to 3.6 kW (+₹1,000) |
| 3 kW, Waaree 620 Wp | +₹22,000 vs base |
| 3 kW, high-rise structure (6 panels) | ₹33,000 − ₹18,000 (6-panel designs) = +₹15,000 |
| 3 kW, 7 panels | 10-panel structure design: ₹1,99,500 (see above) |
| 3 kW, tin-shed rail instead of low-rise | 6 × 2,250 − ₹18,000 = −₹4,500 |
| One extra floor | +₹13,200 building work + 4 m × (₹200 DC + ₹250 AC) cable = +₹15,000 |
| 2.5 kW request | 5 panels, 2.75 kWp → 2 kW tier + 1 extra panel, inverter steps 2 → 3 kW (+₹6,000), structure unchanged: ₹1,42,500 |

### Questions, inverter brands, lightning arrester (Dec 2026)

**Right panel = three required questions.** 1 Panels → 2 Inverter brand → 3 Structure (with the LA extender).
Each opens only after the previous one is confirmed; the answers are kept in `selection.answers.rq_panels /
rq_inverter / rq_structure`, and *Review* stays disabled until all three are answered. Everything else is listed
under them as "included — change if needed". The price bar flashes ▲/▼ with the change after every answer.

**Inverter brands.** The customer picks a brand (PV Blink base, Microtek, Growatt, Solis, Sungrow, Huawei,
hybrid-ready); the engine sizes the inverter *inside that brand* from the DC kWp (`pickInverter` keeps the
family). Brand premiums over PV Blink are placeholders in `seed/catalog.ts` (`range(…, premium)`).

**Lightning arrester.** Copper-mounted LA is included in the base package; brass LA is an option at +₹3,500.
The **LA extender** is a 3 m piece at ₹2,500 (`engine.laExtenderLengthM`, `engine.laExtenderPrice`), and it is
compulsory on high-rise (`structure` option `spec.laExtensionM: 3`, or a design's `laExtensionM`). The
salesperson can enter the total mast extension for the site (`selection.laExtensionM`, plus `laNote`):
it is rounded up to whole extenders and never below what the structure needs. Customers cannot change it.
Priced on the `la` line; `result.la` = `{ neededM, units, unitM, metres, rate, amount, mandatory, override, note }`.

| Selection | Result |
|---|---|
| 3 kW, defaults (copper LA, low-rise) | ₹1,75,000, no extender |
| Brass LA | +₹3,500 |
| High-rise | structure +₹15,000, extender 1 × 3 m +₹2,500 |
| High-rise + brass | LA line +₹6,000 |
| High-rise, staff enters 4 m | 2 extenders (6 m) = +₹5,000 |

**3D.** Raised structures are drawn as one GI table: two-tier = two panels one above the other on the same
rafters (spare places of the design shown dashed). A 5′10″ (1.78 m) person walks under a high-rise and beside a
low-rise; the clear height animates when the structure changes. While the structure question is open, a guided
tour runs: the frame rises → leg-to-rafter bolts → rafter-to-purlin bolts → panel mid/end clamps on the purlins →
the LA tip height above the panels (with the extender marked). Dragging the view pauses it. The roof space the
frame needs is shown on the roof and in the structure card. **Every length is shown in metres and feet**
(`mft()` in `i18n`).

### Free gifts and push selling

Two gifts in the Dec 2026 price list (`DEFAULT_OFFERS` in `engine/pricing.ts`, replaceable from Settings →
`engine.offers`):

| Gift | Unlocked when |
|---|---|
| 🧽 Solar panel cleaning brush | quote total ₹1,90,000 or more |
| 🛡️ 1 year system insurance | quote total ₹2,00,000 or more **and** SS (stainless steel) nuts & bolts (`hardware: ss`) |

The engine decides (`result.offers[]`: `unlocked`, `shortBy`, `missing`), so the gift is server-authoritative
like the price; a discount that drops the total below the line removes it. Unlocked gifts go to the PDF
("Free gift … FREE"), the ERP payload (`freeGifts`) and the BOM (`GIFT-BRUSH`, `GIFT-INS-1Y`, zero price).

On the customer link a "magic" pop-up opens once per visit (after the capacity step): one card per gift — either
"already yours" or "only ₹X more" with the two cheapest one-tap upgrades that unlock it (worked out with the same
engine; never the structure). When a change crosses a line, a celebration pop-up shows the unlocked gift. The price
bar always shows progress to each gift (sales and customer). Example: high-rise + SS + brass LA = ₹1,99,300 →
"only ₹700 more" for the insurance.

SS nuts & bolts are a placeholder price (₹1,000 per kWp); the hardware slot is now a choice.

## Common changes

**Change a price** — `/team/quotes/admin` → *Options & prices* (or *Packages & kW tiers*), edit the rate,
Save. Or *Export CSV*, edit in Excel, *Import CSV*. New prices apply to new pricing immediately; quotes keep
their stored versions and finalized quotes never change.

**Structure designs and .BEN files** — *Prices & rules* → *Structure designs*. Each structure option has
a table of bands: edit panels from/to, tiers and cost inline and Save, or *Edit all (JSON)* for names and
layout notes. *Upload* attaches a file (any type, ≤ 25 MB — the `.BEN` analysis file, PDF drawings) to that
design (*Upload .BEN / drawing*); staff see the files on the structure sheet and in the ERP payload. Add a design for a new band with
*+ Add design* (key, option, panels from/to, tiers, cost). Saving checks for gaps between bands.

**Add an option** — *Options & prices* → *+ Add*, e.g.

```json
{ "slotKey": "earthing", "key": "chemical", "nameEn": "Chemical earthing", "nameBn": "কেমিক্যাল আর্থিং",
  "terms": [{ "type": "FIXED", "rate": 6000 }], "warrantyEn": "…", "warrantyBn": "…",
  "rules": { "recommendIf": [{ "field": "roofType", "op": "eq", "value": "TIN_SHED" }] },
  "erpMaterials": [{ "code": "EARTH-CHEM", "name": "Chemical earthing kit", "qty": 3, "per": "UNIT" }] }
```

**Add a slot** — *Component slots* → *+ Add* (`kind`: `CHOICE` or `INFO`, `modelKey` picks the 3D object
and camera anchor: `panels`, `inverter`, `structure`, `walkway`, `building`, `dc_cable`, `ac_cable`,
`acdb_dcdb`, `earthing`, `la`, `hardware`, `net_meter`). A new 3D object needs an anchor in `scene/layout.ts`.

**Rules** — conditions are `{ field, op, value }` (`eq neq gt gte lt lte in nin`) or `{ any: [...] }`, over
`roofType`, `floors`, `phase`, `dcKwp`, `panelCount`, `packageType`, `choices.<slot>`, `answers.<question>`.
`showIf` passes on unknown fields; `recommendIf` / `notNeededIf` / `incompatibleIf` need the field to be known.
Status precedence: hidden › not compatible › recommended › not needed › available.

**Swap a placeholder for a real 3D model** — set the option's `modelUrl` to a `.glb` (served from `/public`
or a CDN allowed by the CSP). `HouseScene` loads it with `useGLTF` in place of the procedural shape and
falls back to the placeholder if it fails. Keep models under ~1 MB; Draco-compressed GLB is fine.

**Plug in a real OTP provider** — the default sender uses the portal's notification providers
(`WHATSAPP_PROVIDER`, `EMAIL_PROVIDER`; SMS is never used for codes). For anything else implement `OtpSender`
(`server/otp-sender.ts`) and call `setOtpSender(mySender)` once at startup.

## Security notes

- Prices are computed on the server only (see above); tampering is covered by `tests/cq-service.test.ts`.
- Links: 32 random bytes, stored as SHA-256 hash (lookup) + encrypted copy (so staff can re-share),
  expire after `shareLinkDays`, can be regenerated or revoked. No customer data in the URL.
- OTP: HMAC-hashed, 10-minute TTL, 45 s resend cooldown, 6 per hour, 5 attempts per code (counted atomically),
  quote locked for 30 minutes after 3 failed codes; per-IP miss counter for wrong mobile numbers.
  Customer session = signed, HttpOnly, SameSite=Lax cookie scoped to that quote.
- **Customer sign-in mode** (admin → Quotes → Settings → *Customer sign-in*, setting `customerLogin`):
  *Automatic* (default) asks only for the registered mobile number while no WhatsApp provider is connected
  (`WHATSAPP_PROVIDER` unset or `console`, so no code could reach the customer; SMS never counts) and switches to OTP
  by itself once one is; *Mobile number only* and *OTP* force one way. Mobile-only: the link (32 random bytes) is the
  secret and the number must match (wrong numbers counted per quote + address, lock as for OTP); action
  `POST /api/q/[token]/mobile`, event `MOBILE_VERIFIED`. On the self-start page the customer goes straight into the
  new quotation (no second question); an open quotation for the same number is reused only for the browser that
  already opened it — anyone else typing that number gets a new quotation, never someone else's.
- Staff APIs check the session, the role (`enabledRoles`, `priceEditorRoles`), quote ownership and the
  `Origin` header (CSRF); customer APIs check the link, the OTP cookie and the origin.
- zod validation on every endpoint; request bodies are size-capped; CSV export neutralises formulas.
- Finalize uses a guarded status update, so a double submit or a save racing a finalize cannot reopen the quote.

### Protecting the price list and the design (customer pages)

- **No rates in the customer's browser.** `clientCatalog(full, "customer")` sends no option price terms, no package
  prices or per-panel rates (0), no `extraByPkg`, and only the settings the page needs (`CUSTOMER_SETTINGS`): floor
  amounts, panel limits, gift thresholds, the LA extender price and the package rules stay on the server. Structure
  band prices stay (the structure sheet shows them anyway). Kits are sent cheapest first, as the page lists them.
- **Every what-if price comes from the server.** The configurator asks a pricer (`ui/pricer.tsx`): on staff pages it
  is the engine in the browser on the full catalogue (unchanged); on the customer page it batches the selections it
  wants to show (option differences, gifts, kits, floors, inverter brands, the instant price) and posts them to
  `POST /api/q/[token]/preview` `{ items: [{ s, d }] }` → `{ results }` (max 120 a request, priced exactly like
  `price`). A figure on its way shows "…" for a moment. Checked: 3,666 selections, server and engine identical.
- **Rate limits** (`lib/ratelimit.ts`, in memory): previews 8,000 per quotation and 16,000 per address per 10 minutes,
  60,000 per quotation per day; middleware per address per minute: `/api/q` 300, self-quote 20, `/q` `/p` `/quote`
  pages 60; 3D model files 120. Over the limit → 429 (the page waits 30 s and asks again).
- **AI crawlers and AI assistants' fetchers are refused** (middleware, 403: GPTBot, ChatGPT-User, ClaudeBot,
  Claude-User, PerplexityBot, Google-Extended, CCBot, Bytespider, meta-externalagent …) and `robots.txt` disallows
  them everywhere. Script clients (curl, python-requests …) and empty user agents are refused on the customer pages
  and APIs. WhatsApp / Facebook / Telegram link previews and browsers are not affected.
- Customer pages (`/q/*`, `/quote`) may be shown inside a frame only by the portal itself and the main website
  (`https://evergreensolar.co.in`, `https://www.evergreensolar.co.in`; `EMBED_ORIGINS` at build time changes the
  list) — see [EMBED-WORDPRESS.md](EMBED-WORDPRESS.md) for the WordPress page. Customer APIs: `frame-ancestors 'none'`.
  All of them: `X-Robots-Tag: noindex, …, noai, noimageai`.
- Structure 3D models (`/api/cq/structure-model`) only for a signed-in team member or a browser with a verified
  quotation session (`hasAnyQuoteSession`); not cached by shared caches.
- A faint "© Evergreen Solar · quotation code" mark on the 3D view and a © / confidentiality line under the questions.
- Not done on purpose: blocking right-click, screenshots or developer tools (they do not stop anyone and annoy
  customers). The engine's code still ships in the page (staff and customers share it); without the rates it
  cannot price anything.

## Channel partners (CP)

A channel partner is a sales user marked **Channel partner (CP)** (Team → role, or `role: "CHANNEL_PARTNER"` from PVERP).
They see only the Quotes pages and their own quotations (no surveys, calendar, other projects or engineering files) and are never in the round robin.

**Catalogue → Channel partner (CP)** (price editors) sets what a CP earns. Every amount is a **%** or a **₹**; the other is shown next to it for the chosen sample package:

| Part | A % is of | A ₹ is |
|---|---|---|
| Main package (default, or per package) — profit and installation | the package price | flat |
| Each floor above the included ones (G+2, G+3 …; the last row repeats) | that floor's extra price (worked out per floor, or the amount typed in for that height) | for that floor |
| Each answer (panel brand, inverter, structure, walkway, earthing …) | that answer's extra over the package (negative when cheaper) | flat ±, only when it is not the package's own answer |
| Extra panels | their price | per extra panel |

Example: 3 kW package ₹1,75,000, profit 10 % + installation ₹6,000 → the CP earns ₹23,500.

**Top-up:** the CP (or an admin) may add a top-up to the customer's price, up to the admin's cap (% of the price and/or ₹). All of it is the CP's.
It is stored on the quote (`Quote3D.cpTopUp`), folded into the package price on the server, so the customer sees one package price and never a top-up line;
the price, PDF and ERP webhooks carry the topped-up price. Each change is logged (`CP_TOP_UP`) and saved as a new version.
Optionally a discount on a CP's quotation comes out of the CP's profit.

The CP sees a live **Channel partner earnings** card on their quotation (admins see it too). Customers never receive the plan, the earnings or the top-up.

## Look and feel (customer pages)

- Welcome, OTP and self-start pages open with the rooftop illustration (`ui/HeroArt.tsx`, plain SVG — nothing to
  download) and one-tap kW sizes taken from the configurable packages.
- Gifts with a picture (`image` on an offer, a transparent PNG under `public/cq-gifts/`) show it turning round in 3D
  in the price bar and the gift pop-up instead of the emoji; the cleaning brush uses `cq-gifts/brush.png` by default.
- Each salesperson has an own start link, `/quote/<code>` (`User.salesRef`, 10 random easy characters, made on the
  first PVERP Connect or page visit, renewable). A quotation started from it goes to that salesperson (`leadSource`
  `LINK`, event `ASSIGNED` with `why: "LINK"`), not round robin; the page names them to the customer. Unknown, renewed
  or switched-off codes fall back to the round robin.
- The size is asked once: the self-start page (`/quote`) asks only name and mobile; the kW (with the "₹1,000 bill ≈
  1 kW" hint, sizes and the guided questions) is asked on the quote after the OTP.
- The 3D scene draws its own sky, clouds, lawn, road, trees, windows, door and roof textures in code
  (`scene/HouseScene.tsx`); no image or HDR files are fetched. Weak phones still drop to a lower pixel ratio without
  shadows. For demos and screenshots, `localStorage.setItem("cq-3d", "hq")` keeps full quality whatever the frame rate.
- On phones the price bar shows only the nearest free gift (tap for all), and the voice caption sits on top of the bar
  instead of over the title.

## Phone layout (customer page)

- Below the `lg` width (phones and tablets in portrait): the 3D view (or, for the first two questions, the picture
  that follows the floors and roof answers) is pinned at the top and stays on screen while the questions scroll
  under it (`max-lg:sticky`). The bar at the bottom only keeps the total and the next button (`mobileBar`); the gift
  strip, warnings, the base line and the "questions left" hint sit above the questions (`mobileDetails`).
- Desktop is unchanged: the full price bar sits at the bottom of the right-hand column (`priceBar`).
- Checked in Chromium at 390 × 844 with WebGL on: the 3D is visible in the questions step and stays pinned on scroll;
  the bottom bar is 65 px (it was about 200 px).

## Intro picture, roof person and energy model (revision 2)

- **Intro picture** (`ui/HeroArt.tsx` `IntroArt`): on the first questions the side picture follows the answers. Storeys grow and shrink with G / G+1 / G+2…; for a tin shed it shows the slope direction with compass sides and the sun (standing to the south, or moving east to west), plus a one-line verdict. The house is drawn like a real one: a shaded side wall for depth, glass windows with frames and sills, a balcony, AC units, a door with a canopy and a water tank on an RCC roof; a low house (G, G+1) is drawn larger so it fills the picture. Each copy of the picture gives its colour gradients its own ids (`useId`): the page holds a desktop copy that is hidden on a phone, and with shared ids the phone copy lost its wall and glass colours.
- **Person on the roof**: the drawn 5′10″ person (`DrawnPerson` in `scene/HouseScene.tsx`) walks there and back with
  bending knees and swinging arms. An admin's uploaded person (.glb) is shown instead only while it is switched on
  (Voice guide → 3D person → "Show the uploaded model"; stored as `use` on the SCENE_MODEL rule). A new upload is
  switched on; uploads from before this switch are off.
- **Energy model** (`lib/energy/model.ts`, `MODEL_REV = 4`): the design portal's PVsyst-style loss chain (see the main README, "Generation model (PVsyst-style)"). The figure shown is the **P50** (expected, average year) with the **P90** (poor year, 1 in 10) next to it; there is no hidden margin or lumped "other losses" any more. Kolkata, south 15° on a raised structure, gives about 1,338 kWh/kWp/year washed (P90 about 1,220) and about 11% less if never washed. Estimates stored by older revisions are converted when read (`readEstimate`), so old projects show the new figures without reprocessing.
- **Dust panel** (`components/viewer/GenerationPanel.tsx` `DustCompare`): washed and unwashed panels side by side for the picked month.
- The quotation's generation and savings use the admin setting `unitsPerKwpPerDay` (the P50; seed default 3.7, about 1,350 units/kWp a year), and the quote shows the P90 next to it (`yearlyUnitsP90`, the same P90 factor as the design model, `p90Factor`). Sizing from the bill uses its own `sizingUnitsPerKwpPerDay` (seed 3.8, the old figure), so recommended sizes and prices do not move. An existing database keeps its own values until changed in Settings.

## Structures from the Library

Prices & rules → More settings → Structure designs starts with **Structures from the Library**: every structure uploaded in Library → Structures. Pick the structure type and the cost and press "Use in quotations".

- A linked design (`libraryId` on the STRUCTURE_DESIGN rule) shows the Library model in the 3D view and takes its panel count, rows and roof space from it.
- A structure type that has linked designs uses **only** those; its older hand-made bands are ignored (kit designs are not affected).
- With more panels than the largest available structure of that type the price result carries the error `STRUCTURE_UNAVAILABLE` ("we do not have a structure for N panels"), and the quote cannot be confirmed or sent until the panels or the structure type change.
- Hiding or deleting a structure in the Library takes it out of quotations by itself.

## Library structures: delete, remove parts, steel list

- **Delete** (Library → Structures): removes a structure uploaded by mistake, with its files. One that is placed in a saved Design Studio drawing asks a second time first; those drawings then open without it. The result of every action shows in a bar at the bottom of the screen. Quotation designs linked to it are switched off.
- **Remove parts** (`components/viewer/TrimModel.tsx`): click a part of the model (e.g. a bare frame drawn beside the structure), delete it and save. The cleaned model replaces the stored one under the same library entry; modules, footprint, picture and steel list are read again.
- **Steel list** (`lib/design/structureBom.ts`, stored as `meta.bom` on the structure): legs, rafters, purlins, braces and plates with count, length and section, running metres per kind, and the module height above the base at the front and the rear. Worked out in the browser on upload, after removing parts, and once for older structures when an admin opens the Library. It is kept for the back office only and is not shown or sent anywhere yet.

## What a package includes

Prices & rules → 1 · Package prices → **What is included** on a row opens one form for that package: the building height covered (G, G+1, G+2 …) and, for every question, the answer that the package price already covers (structure, nuts and bolts, lightning arrester, cables, earthing …). Any other answer is priced as the difference to the included one. "Save for all packages" copies the choices to every standard package (panels and inverter stay per package).

Earthing has three answers: **aluminium 10 sq mm earthing cable** (included), **GI strips** (+₹10,000) and **copper** (+₹15,000). An existing database gets this once on start (`seedEarthingThree`); prices an admin had already changed are kept.

## Size priced by watt-peak

`engine.sizePricing` is `"WP"` by default (`sizeCurve` in `engine/pricing.ts`):

- Every standard package is a point: its panels × the Wp of its panel → its price. A system in between is priced on the straight line between the two nearest packages (past the ends, at the slope of the last stretch), rounded to ₹100. So 3 kW minus one panel and 2 kW plus one panel are the same system at the same price, and more Wp never costs less.
- The included items (structure, cables, earthing …) are those of the package nearest in size. Every answer is compared with the included answer **at the size actually quoted**, so changing the panel count does not create hidden plus or minus amounts.
- Another panel brand adds or takes off its difference **per Wp** (panel price ÷ its Wp) for the Wp installed. The admin can enter a panel's price per Wp or per panel.
- "Extra panel ₹" on a package is not used in this mode. `"sizePricing": "PANEL"` in Settings brings back the older rule (package of the size + a fixed amount per panel).
- Fixed kits are not affected.

## Voice recordings

The spoken lines are text first (`voice/scripts.ts`, Bengali and English; the full list is in `voice-lines.csv`). Recordings (.wav or .mp3; a large .wav is made lighter in the browser before upload) are uploaded per line and language in Prices & rules → More settings → Voice guide, where the caption text can be changed too. A line without a recording is read by the device's own voice. Clips are no longer generated in this project.

A Library structure can hold fewer panels in quotations than the modules read from its model (e.g. "6P Low Rise" read with 7 because a spare module is drawn in the file): the "to" value of its row in Structure designs is kept when it is lower, and a name like "6P …" sets it when the structure is added. The Library and the admin both flag such a mismatch.

## Spare module places on a Library structure

When the quotation uses a structure from the Library and the customer has fewer
panels than the structure was drawn with (for example 5 panels on a 6-panel
structure), the 3D view hides the extra modules, starting from one end, so the
frame shows an empty place. The price already follows the actual panel count.

## Set prices step by step (admin) and package rules

Quotations → Prices & rules → **★ Set prices step by step**: choose a package (1 kW, 2 kW, 3 kW …), then answer one
question per screen in the customer's order. Every amount shown is worked out by the pricing engine for that package,
so it is exactly what the customer would see.

1. **This package** – price, panels, panel, inverter, floors and every item already in the price.
2. **Fewer or more panels?** – how many panels fewer / more the customer may take in this package, and the cable +
   installation amount per extra panel (0 = free). Saving turns on `settings.engine.sizePricing = "PACKAGE"` and stores
   `settings.engine.panelLimits[packageKey] = { less, more }`.
3. **Which panel?** – ₹ per Wp per model; shows the panel count the customer gets (same watt-peak) and the difference.
4. **Which inverter?** – price of each.
5. **Building height** – floors included and ₹ per extra floor.
6–10. **Structure, walkway, hardware, lightning arrester, earthing** – "Customer pays extra ₹" typed directly, for this
   package or for all packages. Stored on the option as `spec.extraByPkg[packageKey]`; it wins over the formula.

Package rules (`sizePricing: "PACKAGE"`): the size the customer asks for picks one package. A panel count the customer
sets has one price whichever size was asked first: of the packages whose limits allow the count, the one whose own
size is nearest (on a tie the smaller package with panels added; 5 × 550 = 2 kW + 1 panel), else the nearest package.
The change happens quietly (no block, no message). Only past the largest package's top limit is the count held.
**The package price is the least a package costs.** What follows from the size alone never takes money off it: a
cheaper or smaller panel, fewer panels, the inverter or structure the system picks itself, or the package's own item
in a smaller size (structure band). A dearer panel, more panels and upgrades add. Amounts typed in admin for a choice the
customer makes themselves (e.g. an inverter they pick) stay as typed. `settings.engine.panelCredit = true` brings back
money off for cheaper panels and fewer panels. After the customer sets the panel count by hand, choosing another
panel (or "Auto") keeps the package they are on now. Other panels are priced against the package's own panel, so the
price screen flags a package whose panel differs from the one most packages use ("Use the same panel as the others"
puts it on that panel, price unchanged).
Packages are ordered by their real size: a "Size kW" that cannot fit the package's panels (22 typed for 2.2) is read
from the panels (`packageSize`). Another panel gets the count whose watt-peak is nearest what the package's own panels
make (5 kW of 9 × 550 = 4.95 kWp → 8 × 615 Wp = 4.92, not 9 = 5.54); a panel of the same Wp from another brand gets
the package's own count. A size typed with no package of that size uses the count nearest that kW (`nearestCount`). The smallest system
allowed is the count nearest the smallest package's watt-peak with the chosen panel (4 × 615 = 2.46 kWp → 4 × 550).
Below the smallest package size the panel stepper stops and says the system is not made below that size. A panel of
another watt-peak is counted for the same total watt-peak. Price = package price + panel difference (unit prices)
+ cable/installation per whole package-panel more or less + the other answers. The earlier modes remain: `"WP"`
(line through the package prices, optional `sizeAnchor`) and `"PANEL"`.

The spare places of a Library structure in 3D are counted from the panels the structure holds (not from the modules
found in the model), so a full structure never shows an empty place.

### Building height amounts and the test run

- Question 5 of the price screen has one card per height (G+2 … G+5). An amount typed there is stored in
  `settings.engine.floorExtra[packageKey][floors]`; it replaces every per-floor rate for that height and the longer
  cable for the extra floors is not charged separately. Heights without a typed amount keep the per-floor rates.
- Question 11 is a **test run**: choose panel, panel count, inverter, height, roof and every answer like a customer and
  see the price line by line, which structure and inverter the system picked, and any message the customer would get.
  Nothing is saved there.

### Person model and panel changes

- (When switched on) an uploaded person (.glb) with a walk animation walks there and back. A fixed-pose model (no animation in the
  file, one plain mesh) walks too: `lib/scene/walkRig.ts` swings its legs (with a knee bend) and arms in the vertex
  shader, so it walks under or beside the structure. A skinned model without a walk clip stands in one place. Voice guide → 3D person → "Turn 90°" turns a model that faces the
  wrong way (stored as `turn` on the SCENE_MODEL rule, passed on the model URL).
- Choosing another panel always puts the panel count back to automatic: the fewest panels that make the size
  (5 × 620 Wp for 3 kW instead of 6 × 550 Wp).

### Automatic inverter

The inverter suggested by itself is the one whose AC rating is nearest to the DC size (never one so small that
DC/AC goes above `dcAcMax`), in the brand the customer chose. A package keeps its own inverter up to its own kWp.
`settings.engine.inverterRule = "SMALLEST"` brings back the older rule (the smallest inverter allowed).

### Library structures: what each holds, and their bands

A Library structure used in quotations holds the smallest of: the modules read from its model, the number the admin
set, and the number in its name ("6P Low Rise" → 6). The panel bands of the Library structures of one type are worked
out when the catalogue loads: the smallest starts at 1 panel and each bigger one starts right after the one before.
So 7 panels never uses a 6-panel structure, and no panel count falls between two structures.

### Sizes, the smallest system and the kW box

- A package's place on the price line is its panels × the Wp of its own panel (`packageKwp`). When that panel is no
  longer in the catalogue, the Wp of another package's panel stands in — so a 4-panel package still sits at 2.2 kWp
  and 4 panels cost its package price.
- Asking for exactly a package's kW gives the package's own panel count (set 9 panels on the 5 kW package to sell
  9 × 550 Wp as 5 kW).
- The smallest system is the smallest package: the panel count never goes below it (`panelFloor`). Pressing − there
  opens a message ("We do not build systems smaller than …"). In package rules, − / + at the package's limits open
  the "choose the N kW package" message.
- After the customer changes the panel count, the kW box and the title show the size they are now on.

### A package's kW always costs the package price

When the customer asks for exactly a package's kW with the package's own panel (and leaves the panel count alone,
or sets the package's own count), the quote is that package at its own price — whatever kWp its panels make.
Changing the count or the panel prices the size by its watt-peak again. The price screen shows each package's
panels, kWp and price, and lists problems (a panel that is no longer in the list, a size that does not match the
panels, packages out of order) with a link to fix each.

## PM Surya Ghar choice, savings in simple words, and the new quotation PDF

**Subsidy or not, per quote.** New 3D quotation has a choice: *PM Surya Ghar (with subsidy)* or *Without subsidy*.
It is stored in the selection (`subsidyScheme: "PM_SURYA_GHAR" | "NONE"`, validated by zod) and can be changed by
staff on the review step (*PM Surya Ghar subsidy* box). A customer's save keeps the staff value (`keepStaffFields`).
PVERP can send it too (`subsidyScheme` in the create-quote payload). Quotes made before this have no value and are
treated as PM Surya Ghar when the subsidy is on in Settings, as before.

**How the subsidy is worked out** (`engine/finance.ts`, server-side like every price): from the panel DC size
(panel Wp × number of panels), slab by slab, pro rata inside a slab, then capped (`subsidyBreakdown`). Seed slabs:
₹30,000/kW for the first 2 kW, ₹18,000 for the 3rd kW, cap ₹78,000. Examples: 1.1 kWp → ₹33,000; 2.2 kWp → ₹63,600;
3.3 kWp → ₹78,000. With `requiresDcr` the panel must be DCR; otherwise the quote shows why there is no subsidy. A
quote *without* subsidy still carries what the scheme would give (`subsidyPossible`) so the PDF can mention it.
The slabs and the cap are in Settings: check them against pmsuryaghar.gov.in whenever the scheme changes.

**Savings** (`financeFor`): units a month/year from `unitsPerKwpPerDay`, ₹ saved at the tariff, and year by year for
`savings.years` (default 25) with panels losing `degradationPct` (default 0.5 %) a year and the tariff rising
`tariffRisePct` (default 0: today's rate, conservative). From that: payback from the running total (with and
without subsidy), total saved, profit after the cost (`lifetimeProfit`), the first-year saving as a % of the cost
("like a bank paying X % a year") and CO₂ avoided (`co2KgPerUnit`, default 0.716, CEA grid emission factor). All four new values are optional
in Settings → `engine.savings`.

**The PDF** (`server/pdf.ts`) is the whole quotation three times: first all pages in **English**, then all in
**Bengali**, then all in **Hindi** (each section starts on a new page with the company logo and a language chip;
fixed texts in `server/pdf-text.ts`). An open quotation is printed at today's prices, as the page shows it
(`versionForPrint`); an approved one from what was stored with it, whatever the settings say later. Each section has:
the system at a glance; three big figures (units a month, ₹ saved a month, money back in N years); what is included;
the price; *You pay → Government gives back → Your real cost*; how the subsidy is worked out; *Your savings, in
simple words* (numbered points, one per idea); a money-back chart (bars: savings added up each year; dashed line:
what you pay); what the estimate assumes; *Our work* photos; terms; the 3D link; page numbers on every page.
Bengali and Hindi are set in **Noto Sans Bengali** / **Noto Sans Devanagari** (`server/fonts`, SIL Open Font
License, `OFL-Bengali.txt` / `OFL-Devanagari.txt` alongside), static Regular/Bold cut from the Google Fonts variable
fonts; fontkit shapes the conjuncts. A language whose font files are missing is left out. Product names stay in
English in the Hindi section (the catalogue has English and Bengali names only); the terms print in the section's
language from `branding.termsBn` / `branding.termsHi` when set, or from built-in translations while the English
terms are the defaults. The logo is `public/brand/evergreen-logo-print.png` (also used by the design report).

**Portfolio photos**: Prices & rules → More settings → *Portfolio photos (PDF)*. JPEG/PNG (a photo is made smaller
in the browser: JPEG, longest side 1600 px), max 4 MB, at most 24; caption in English and Bengali, place, kW, order,
and an *In PDF* switch. The first 6 shown go into every PDF; with none the section is left out. Stored in the
portal's storage (`configurator/portfolio/…`, rule type `PORTFOLIO`), served only to signed-in module users
(`/api/cq/portfolio`); only price editors may upload, edit or remove (same-origin checked). Use your own photos, with
no faces or house numbers.

**Design Studio 3D: drawing upright, and the light** (`components/studio/draw3d.ts`, `Scene3D.tsx`)
- *Fill a gap in a wall*: pick **Rotated rectangle (K)**, click the two ends of the gap's bottom edge, then move the
  mouse **up**: the shape now stands upright on that line (hint "upright on the wall: W wide × H high"). Click, or
  type the height + Enter, to add a **Wall panel** block (0.115 m thick, a half-brick wall) from that height up.
  Moving below the line draws it flat as before. A **Rectangle (R)** started on an upright face (a wall of the model
  or of a block) is drawn on that wall; type "width,height" + Enter for exact sizes. Lines and polylines still draw
  level only.
- **💡 Light** (bottom bar): Brightness, Fill light, *Light from my view* (a light that follows the camera, so the
  side you look at is never black), and *light-grey model* (uploaded models shown plain, panels and glass keep their
  colours). **Bright for designing** is the default; **Sun only (true look)** shows the real sun light. Saved in the
  browser (`evg.studio.light.v1`). Only the view changes: shadows and the shade check still follow the sun.

**Design Studio 3D: dimensions, Push/Pull stopping point, hiding one side of a part**
- **Dimension (D) in the 3D** takes true 3D points anywhere: a pillar top, a corner, an edge (the point snaps to
  corners and edges under the mouse; straight up locks to the blue axis). Click one end then the other, or press on
  one end and drag to the other (the view stays still while dragging; turn it with the wheel button or Alt + drag).
  Every dimension is kept in the design (`sketch.dims`, with the heights of its ends `ya` / `yb`), shown in pink
  with its true length, and deleted with the ✕ on its label (while Dimension or Eraser is picked; the plan's
  Eraser deletes them too). Older dimensions from the plan lie on what is under them.
- **Push/Pull**: a drag now stops exactly where the mouse is let go (it no longer keeps following the mouse after
  letting go). Clicking a face with the Push/Pull tool and moving, then clicking again, still works; typing a height
  + Enter still works.
- **Hide one side of a part of the uploaded model** (e.g. one side of a pedestal, to measure inside it): click the
  part (Select tool) → **Hide this side only**. Only that flat side goes (`base.hiddenSides`: the part, the side's
  facing and a point on it, in the part's own coordinates, so it is found again on every load; other parts and other
  pedestals in the same part stay). A bar at the bottom of the 3D shows what is hidden or removed, with
  **↶ Put back the last**, **Put back the sides** and **Put all back** (Ctrl + Z also works).

## Battery backup slot (hybrid systems)

- **The slot**: `battery` (a CHOICE slot, after the inverter). Seeded options: `none` ("No battery", every
  package's default), `lfp-5`, `lfp-10`, `lfp-15` (lithium LFP) and `tubular-150` (lead-acid). Existing catalogues
  get the slot and `none` once (rule `MIGRATION` key `2026-12-battery-slot`; admin-edited options are never
  overwritten). Library batteries with the maker's datasheet (not the generic "Typical values" ones) are added to
  the slot on every Library sync; an admin's edits to their spec (backup hours, replacement year, per-package
  amounts) and their terms are kept.
- **Waiting for a price** (`spec.awaitingPrice`): seeded batteries, Library batteries and hybrid inverters without
  an admin's price, and every generic ("Typical values") Library hybrid inverter, are hidden from everyone until an
  admin saves a price (Prices & rules → the option, or the step-by-step price screen; a per-package amount counts
  too). Saving a changed price above ₹0 clears the flag. A battery is never offered at ₹0. Only `priceEditorRoles`
  set prices; no client ever sends one.
- **Hybrid inverter**: a battery needs an inverter with a battery input of the same bus (48 V class LV or HV stack);
  a solar PCU only takes lead-acid. Choosing a battery moves the inverter to a hybrid one of the customer's brand
  when it has one (`BATTERY_NEEDS_HYBRID`), else the battery goes back to "No battery" (`NO_HYBRID_INVERTER`).
- **CP**: the battery and the move to a hybrid inverter are upsells (15 % in the flat CP plan).
- **Savings**: Settings → savings → `outageHoursPerDay` (power-cut hours a day, default 1.5) and
  `backupValuePerKwh` (₹ a unit of backup is worth; not set = no backup value shown). The payback is on the solar
  part only; the battery's replacement is taken off the running total in its year.
- **"What you changed"**: a quote priced before the slot existed shows no "battery: — → none" change.
- **Voice**: `o.battery.none`, `o.battery.lfp`, `o.battery.leadacid` (in `voice-lines.csv`; read by the device until
  a recording is uploaded).

