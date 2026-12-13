# Integrating the 3D quotation module

The module is self-contained under `modules/configurator-quote/` with thin route files under `app/`.
It adds tables and code; it does not alter existing tables, routes or the classic (Mode A) quotation.

## What touches existing code

| File | Change | Why |
|---|---|---|
| `prisma/schema.prisma` | New models `Configurator*`, `Quote3D*`; back-relations on `User`, `Project`, `ErpClient` (no new columns) | Data |
| `prisma/migrations/20261207140000_configurator_quote/` | `CREATE TABLE` × 10 + foreign keys only | Migration |
| `app/team/layout.tsx` | "Quotes" nav item, shown only to roles in `enabledRoles` | Navigation |
| `lib/scheduler.ts` | Calls `runQuoteDeliveries()` (dynamic import) in `runDueJobs()` | ERP webhooks retry in the existing in-process scheduler (no cron) |
| `prisma/seed.ts` | Calls `createDemoQuotes()` | Dev seed only |

Everything else is new files.

## Merge steps

1. Merge the branch. No existing table changes, so it is safe to deploy before switching it on.
2. Apply the migration: `npx prisma migrate deploy` (or the portal's `/setup` runner, which applies
   `prisma/migrations/*/migration.sql` in order). It runs after `20261207120000_ai_drafting`.
3. `npx prisma generate` (part of `npm run build`).
4. Deploy. The catalogue seeds itself on first use from `modules/configurator-quote/seed/catalog.ts`.
5. As an admin, open **Quotes → Prices & rules** and review prices, Bengali texts, GST %, subsidy slabs and
   the DC/AC band before enabling sales roles (see "Assumptions to confirm" below).
6. Set `enabledRoles` (Settings tab). Default: `ADMIN`, `SALES`, `DESIGN_HEAD`; designers do not see it.

## Feature flag and roles

- `enabledRoles` (settings JSON, key `cq.settings` in `AppSetting`): who sees Mode B. Empty list = off.
- `priceEditorRoles`: who can open Prices & rules and change prices (default `ADMIN` only).
- `discountLimitPct`: per-role cap, % of the undiscounted total (default ADMIN 15, DESIGN_HEAD 5, SALES 2,
  DESIGNER 0). Every discount needs a reason and is stored on the version and in the activity log.
- `CONFIGURATOR_QUOTE=off` (env): emergency kill switch — clears `enabledRoles`, so staff pages and staff APIs
  are hidden for everyone. Customer links that were already sent keep working until they expire or are revoked.

Sales see their own quotes; ADMIN and DESIGN_HEAD see all.

## PVERP side

- PVERP chooses Mode A or Mode B per inquiry. For Mode B it calls `POST /api/erp/v1/quotes` with the
  inquiry and customer, using the same API key and HMAC signing as the survey API. The response carries the
  staff URL and, if requested, the customer link and WhatsApp text.
- When a customer (or salesperson) confirms, PVERP receives `quote.finalized` with the full price
  breakdown and the BOM; `quote.converted` follows when sales converts it into a project; `quote.cancelled`
  on cancel. Webhooks go to the `webhookUrl` of the ERP client that created the quote (or the first active
  client with a webhook for quotes created in the portal), signed with that client's signing secret, retried
  with backoff, and visible in the `Quote3DDelivery` table.
- The BOM is built from each option's `erpMaterials` (code, name, qty per UNIT/PANEL/KW/METRE/FLOOR).
  **The seeded material codes are placeholders** (e.g. `PNL-MONO-550`, `INV-STD-3K-1P`) and must be
  replaced with PVERP item codes in Prices & rules → Options (Edit all) or via CSV.

See [API.md](API.md) for payloads.

## Rollback

1. Set `enabledRoles` to `[]` (or `CONFIGURATOR_QUOTE=off`) — the module disappears immediately.
2. To remove it entirely: revert the branch and drop the new tables (children first):

```sql
SET FOREIGN_KEY_CHECKS = 0;
DROP TABLE Quote3DDelivery, Quote3DOtp, Quote3DEvent, Quote3DVersion, Quote3D,
           ConfiguratorOption, ConfiguratorSlot, ConfiguratorPackage, ConfiguratorRule, ConfiguratorBrand;
SET FOREIGN_KEY_CHECKS = 1;
DELETE FROM _prisma_migrations WHERE migration_name = '20261207140000_configurator_quote';
DELETE FROM AppSetting WHERE `key` = 'cq.settings';
```

No other table holds data that depends on these (the back-relations are virtual in Prisma).

## Assumptions to confirm before go-live

| Item | Where | Seeded value |
|---|---|---|
| All prices (packages, options, rates) | `seed/catalog.ts` → then Prices & rules | Placeholders based on the spec examples |
| DC/AC band | Settings → `engine.dcAcMin/dcAcMax` | 1.0 – 1.2. The spec's examples conflict (a 3.72 kWp on 3 kW = 1.24 was called acceptable in one place, stepped up in another); 1.2 was chosen |
| Floors and cable | `engine.cableMetresPerFloor`, `building` slot | Each floor above the included one: ₹13,200 building work + 4 m DC + 4 m AC cable (₹15,000 total). Cable is not charged twice |
| GST | `engine.gstPct`, `pricesIncludeGst`, `taxDisplay` | 8.9 % composite, prices include GST — verify with accounts |
| Subsidy | `engine.subsidy` | PM Surya Ghar: ₹30,000/kW up to 2 kW, ₹18,000/kW for the 3rd kW, cap ₹78,000, DCR panels only — verify current scheme |
| Savings | `engine.savings` | 4.0 units/kWp/day, ₹7.5/unit |
| EMI | `engine.emi` | 9.5 %, 60 months, 10 % down |
| Structure design costs | Prices & rules → Structure designs | Placeholders: low-rise ₹18,000 (1–6 panels), ₹30,000 (7–10), … high-rise ₹33,000, ₹55,000, … — replace with costed designs |
| Structure design files | Structure designs → Upload | None — upload the low-rise and high-rise `.BEN` files per band |
| ERP material codes | option `erpMaterials` | Placeholders |
| Copper earthing, ESE LA prices | options | Placeholders |
| LA | `la` options, `engine.laExtender*` | Copper-mounted included; brass +₹3,500; extender 3 m at ₹2,500, compulsory on high-rise (from the Dec 2026 price list) |
| Inverter brand premiums | `inverter` options | Placeholders: Microtek +₹1,500, Growatt +₹6,000, Solis +₹6,500, Sungrow +₹8,000, Huawei +₹11,000 (×1.5 above 5 kW) |
| Free gifts | `engine.offers` (default in code) | Brush ≥ ₹1,90,000; 1-year insurance ≥ ₹2,00,000 with SS nuts & bolts |
| SS nuts & bolts | `hardware` option `ss` | Placeholder ₹1,000 per kWp |
| One-time catalogue top-ups | `server/catalog.ts` | `seedBrandsAndLa` (marker `2026-12-inverter-brands-la`) `seedLaTypes` (marker `2026-12-la-brass-extender`) and `seedSsHardware` (marker `2026-12-ss-hardware-offers`) add the new brands/options to an existing DB once; they never overwrite an admin's edit |
| Panels & inverters from the Design Portal Library | `server/library-sync.ts` | Every `Equipment` module/inverter becomes an option (`spec.equipmentId`); old seed panels/inverters are removed and packages, presets and rules are pointed at the nearest Library item. Kit-locked items stay. Prices: an option keeps the admin's price on re-sync; a new one takes the old matching price, else a placeholder (`spec.pricePlaceholder`, shown as "⚠ price needed" in Admin → Options). Runs once by migration (marker `2026-12-library-panels-inverters`); re-run any time with Admin → Options → "Sync panels & inverters from Library" (`POST /api/cq/admin/library-sync`) |
| Question order | `ui/QuestionFlow.tsx` `REQUIRED_STEPS` | One question at a time (answered ones fold into a summary line above, later ones are hidden, only the price shows below): building height (G … G+4, G+5+; G+1 is in the base, each floor above adds building work + cable) and roof access → panels (brand, then size) → inverter → structure → nuts & bolts (GI / SS) → lightning arrester (copper-bonded included / brass +₹3,500) → LA extender yes/no (one 3 m piece; compulsory on high-rise) → earthing (GI strip / copper cable) |
| Reliance kit | package `reliance-kit-3.6` | ₹1,90,000, 5 × 720 Wp, locked panels/inverter/ACDB |

## December 2026 additions

| Area | What changed |
|---|---|
| Question order | building height → roof (RCC / tin shed + slope: S, N, E–W, E, W, N–S) → panels → inverter → structure (low/high rise, or the sheet-roof mount) → single/double tier (only when both designs exist) → nuts & bolts → LA → LA extender → earthing. The first two questions take the whole page. |
| LA extender | Two choices only. High-rise defaults to one, but "No" is allowed (LA on the stair room). |
| Admin bulk | `POST /api/cq/admin/{entity}?bulk=1` with `{action: "deactivate"|"activate"|"delete", rows:[{key, slotKey?, type?}]}`. Delete skips package defaults, brands with options and migration markers; slots are deactivate-only. |
| Included materials | `engine.includedMaterials` (Catalogue → Included materials). Shown to customers instead of per-metre rates. |
| Library | Hiding / deleting / adding panels or inverters in the Library re-syncs the quotation options. Base packages use Premier Energies 550 Wp (migration `2026-12-premier-550-default`). |
| Structure GLB | Attach a `.glb` to a structure design; `GET /api/cq/structure-model?design=KEY` serves it (only .glb) and the 3D view shows it instead of the drawn structure. |


## Approval flow, walkway and LA (December 2026)

| What | How it works |
|---|---|
| Who makes a quotation | Staff (from an enquiry or New 3D quote) or the customer themselves at `/quote` (name + mobile → their link; OTP before anything is shown; per-IP and per-mobile limits; an open quote with an active link for the same mobile is reused). Setting `selfServeEnabled` (default on). |
| Editing | Staff from the team page and the customer from their OTP link work on the same quotation, as often as they like. Every save is a version. |
| Customer | Checks it and presses **Send to sales for approval** → status `SUBMITTED`. Their PDF says **PRE-APPROVAL QUOTATION · NOT FINAL** (banner + watermark) until sales approve. A later change by the customer takes it back to `CUSTOMER_EDITED` (they send it again). Customers can never give or change a discount. |
| Sales | **Approve quotation (final)** appears only once the customer has sent it (`SUBMITTED` → `FINALIZED`); the customer is told on WhatsApp. Staff can never approve a quote the customer has not sent; a customer can never approve. |
| Staff discount | Within the role limit, with a reason. From a role that is not a price editor (default: not ADMIN) it is stored as `discountRequest` and is **not in the price** until an admin presses **Approve discount** (or Reject) on the quote page; admins are emailed. Approval is blocked while a discount waits. Removing / lowering a discount needs no approval. |
| Walkway | Tin / asbestos sheet roofs only: a wizard question (Yes / No). With it, the 3D shows a GI walkway with a person walking on it to clean the panels; without it nobody is shown on the sheet. Hidden on RCC (option rule `showIf roofType in TIN`, migration `2026-12-walkway-tin-only`). |
| LA extender | Never on a sheet roof: no question, no cost (the arrester is clamped to the shed frame). |
| Migration | `prisma/migrations/20261208100000_quote_approval` (status `SUBMITTED`, `submittedAt`, `discountRequest`). Run `npm run db:deploy` after uploading. |

## Voice guide and upgrade suggestions (December 2026)

- **What the customer hears.** A calm female voice (Bengali or English, following the chosen language) speaks when
  each question opens and when an option is chosen, with the words shown as a caption. On basic choices it explains
  what the upgrade brings (inverter brand, SS nuts & bolts, high-rise frame, walkway on tin sheds, ESE arrester,
  copper earthing, 6 mm² DC cable, armoured AC cable, premium boxes). The building question and panels are not pushed.
- **Review page.** "Recommended upgrades" lists every add-on still on its basic choice, with its price difference and
  a one-tap *Add* (inverter: *See brands* goes back to that question); the voice reads the reminders first.
- **On/off.** 🔊 in the top bar; on by default for customers, off for staff; remembered on the device. Sound starts
  only after the first tap (browser rule).
- **Words.** `modules/configurator-quote/voice/scripts.ts` (`en`/`bn` captions; `sayEn`/`sayBn` = what the voice reads,
  numbers spelled out). Upgrade targets: `UPSELL` and `ECONOMY_INVERTERS` in the same file.
- **Audio files.** Static mp3 in `public/cq-voice/<lang>/<key>.mp3`, made offline and free with
  `scripts/voice/generate.py` (SYSPIN VITS voices, IISc / ARTPARK, licence **CC BY 4.0** — keep the credit). After
  editing a line: `npx tsx scripts/voice/export-lines.ts > lines.json` then
  `python -I scripts/voice/generate.py lines.json <models folder> public/cq-voice` (only changed lines are redone).
- **Your own recordings.** Prices & rules → *Voice guide*: play each clip, upload your own .mp3 per language (max 3 MB,
  price editors only, stored like scene models), or change the caption text. Remove the recording to go back.
- **Brands turned off** in *Brands* now also take that brand's products out of the customer's choices (a package's
  own default stays so the base price does not move).

## Question prices, kits and measured structures (Dec 2026)

- **Admin → Question prices**: every answer of every customer question (building floors, structure, walkway,
  nuts & bolts, lightning arrester, earthing) with its price items — `₹ fixed`, `₹ per panel`, `₹ per kW`,
  `₹ per extra floor` — editable in place, `+ Add answer` for new answers. Previews: G / G+1 … G+5 for the
  building answers (floors included in the package price are set here for all standard packages) and the
  extra at 1 / 3 / 5 / 10 kW for the others. LA extender price and piece length are edited in the LA section.
  Low-/high-rise prices are the structure-design bands (link to Structure designs). Saved through the same
  validated `/api/cq/admin/options` endpoint (price editors only). The raw table is now "Advanced: all options".
- Migration `2026-12-floor-cable-pipe`: every building answer gets two per-floor items, *Aluminium armoured
  AC cable per extra floor* and *Conduit pipe per extra floor* (₹0 until the admin enters them); the standard
  AC cable is renamed "Aluminium armoured AC cable (with conduit pipe)".
- **Admin → Kits**: fixed kits (`FIXED_KIT` packages): price, kW, panels, kit panel / inverter, which items
  the customer cannot change (🔒), `+ Add kit`, `+ Kit panel`, `+ Kit inverter` (options shown only inside kits),
  and "Make a kit structure design" — a structure design with `kitKey`, used only for that kit (its own .glb).
- **Customer / sales configurator**: "Package or ready kit" chips under the header — our standard package and
  each kit, each with its price (browser preview from the same engine; the server re-prices every save). In a
  kit the locked questions disappear; the other questions still apply.
- **Structure designs**: `📐 Read size` (and automatically after a .glb upload) reads the roof space W × D and
  the front / rear height above the roof from the model (panel meshes named glass/panel/module when present;
  mm/cm files are detected) and saves `footprintWM`, `footprintDM`, `heightFrontM`, `heightRearM` on the design.
  The 3D scene and the "space needed" text use them. A "For kit" select ties a design to one kit.
- 3D: GI members are drawn as real sections (square hollow tube legs / braces, lipped C-channel rafters and
  purlins) with a hot-dip galvanised finish, base plates on grout pads.

## PVERP sign-in, sales team and round robin (Dec 2026)

See docs/erp-api.md §8–11. In short: staff open the portal from PVERP with a one-time 60-second link
(`POST /api/erp/v1/sso`, ERP server only); password sign-in can be limited to admins (Design requests → ERP connection).
The sales team comes from PVERP (`POST /api/erp/v1/users`, or a nightly signed GET of the ERP's sales-team URL at
02:00 IST). Website enquiries are assigned round robin to active salespeople and sent to PVERP as `inquiry.created`
(the ERP answers with its `erpInquiryId`); a salesperson switched off has their open leads reassigned round robin
(`inquiry.reassigned`) unless the CRM marked them LOST / WON / CLOSED (`POST /api/erp/v1/inquiries/{id}`).
