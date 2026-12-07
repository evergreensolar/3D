# 3D Configurator Quotation — plan (Step 0)

## 1. What I found

| Question | Finding |
|---|---|
| Where is PVERP? | **Not in any repository this session can reach.** The `evergreensolar` GitHub org has `Evergreen-Solar` (an Express + Drizzle + Postgres AI voice call-centre app, not the ERP) and `3D` (this repo, the **Evergreen Design Portal**). The portal talks to "the ERP vendor" through a signed HTTP API (`docs/erp-api.md`), so the ERP appears to be a separate, vendor-run system. |
| Framework / router | Next.js 15, **App Router**, TypeScript, React 19 |
| ORM / DB | Prisma 6 + **MySQL 8 / MariaDB** (Hostinger). Migrations are plain SQL in `prisma/migrations/*`, also applied at runtime by `lib/setup/migrate.ts` (no CLI needed on Hostinger). |
| Auth | Team: JWT cookie `evg_t` (`lib/auth/session.ts`), roles `ADMIN, DESIGNER, SALES, DESIGN_HEAD, SITE_ENGINEER`. Customers: share token link + OTP → JWT cookie per project (`lib/auth/otp.ts`). |
| UI | Tailwind v4 with design tokens in `app/globals.css` (`card`, `btn`, `chip`, `eyebrow`…), shared bits in `components/ui/*`. |
| 3D | three 0.181 + @react-three/fiber 9 + drei 10 (already used by the design viewer). |
| PDF | pdfkit (+ qrcode) in `lib/report/pdf.ts`, Helvetica registered for bundled hosts. |
| Messaging | `lib/notify` — `SmsProvider` / `WhatsAppProvider` / `EmailProvider` adapters with a `console` dev provider, every send logged in `Notification`. |
| Settings store | `AppSetting` key → JSON table. |
| Equipment | `Equipment` table (modules + inverters with datasheet spec) used by the electrical design. |
| ERP link | `ErpClient` (API key + HMAC secret), inbound `/api/erp/v1/*`, outbound webhooks with retries (`ErpDelivery`, in-process scheduler — no cron needed). |
| Tests | `node:test` via `tsx --test tests/*.test.ts`. |
| Inquiry / Customer / Quotation / Product / Project (ERP sense) | **Do not exist here** — they live in PVERP. The portal's `Project` is a *design* project (customer + site + 3D design). |

## 2. Consequences and decisions

1. **The module is built inside the Design Portal**, which already has the exact stack the spec describes (Next.js + Prisma + MySQL on Hostinger, R3F, pdfkit, OTP links, WhatsApp/SMS adapters). All new code lives in `modules/configurator-quote/`; `app/` only holds thin route files (Next.js requires routes there).
2. **Mode A (Classic BOM) is in PVERP and is not touched.** Mode selection at quote creation happens in PVERP: choosing "3D Configurator" calls the portal (`POST /api/erp/v1/quotes`, same API key + HMAC as surveys) or opens `/team/quotes/new?erpInquiryId=…&customerName=…` (same pre-fill pattern the portal already uses for projects).
3. **Inquiry, customer and materials are referenced by ERP ids** (`erpInquiryId`, `erpCustomerId`, option → `erpMaterials[{ code, qty, per }]`), never copied as tables. On finalize / convert, the portal sends signed webhooks (`quote.finalized`, `quote.converted`) carrying the snapshot and the derived BOM, so stock and procurement keep working in PVERP. "Convert to project" also creates the portal's design `Project` for the survey/design team.
4. **Reuse:** `User`/roles, team session, `lib/notify` (OTP + share messages), OTP hashing approach, `AppSetting`, `ErpClient` + signing, pdfkit setup, Tailwind tokens, R3F/drei, the migration runner, the in-process scheduler.
5. **Not reused (on purpose):** `OtpChallenge` and `Project.shareToken` are tied to design projects (non-null `projectId`), so quotes get their own `Quote3DOtp` and hashed share token instead of altering existing tables. No existing table is altered → the merge is additive and rollback is "drop the new tables".

## 3. New tables (one additive migration)

`ConfiguratorBrand`, `ConfiguratorPackage`, `ConfiguratorSlot`, `ConfiguratorOption`, `ConfiguratorRule`
(type `VISIBILITY | RECOMMEND | PRESET | QUESTION | COACH`), `Quote3D`, `Quote3DVersion`, `Quote3DEvent`, `Quote3DOtp`, `Quote3DDelivery`.
Settings (auto-rules, subsidy, savings, tax, validity, OTP, branding, feature flag) are one `AppSetting` row `cq.settings`.

## 4. New routes

- Team UI: `/team/quotes` (list + dashboard), `/team/quotes/new`, `/team/quotes/[id]` (configurator + coach + share + versions), `/team/quotes/admin/*` (catalogue, packages, rules, settings, CSV import/export).
- Customer UI: `/q/[token]` (OTP gate → configurator → review → finalize).
- Team API: `/api/cq/*` · Customer API: `/api/q/[token]/*` · ERP API: `/api/erp/v1/quotes*`.

## 5. Pricing engine

One pure TypeScript module (`modules/configurator-quote/engine`) used by both the browser (instant optimistic total) and the server (authoritative price; anything price-like in a request is ignored). Every option's cost is computed as *quantity × rate* against the package's baseline, so lighter structures go negative and fewer panels cost less. Fully unit-tested.

## 6. Risks

- **Real ERP contract unknown.** The ERP endpoints/webhooks follow the existing survey API's conventions; the ERP team must confirm field names and the material codes per option.
- **Spec conflict:** default DC/AC band "1.0–1.3" vs. "6 × 620 Wp (3.72 kWp) auto-suggests ~3.6 kW" (3.72 / 3.0 = 1.24 is inside 1.0–1.3). Seeded band is **1.0–1.2** so the documented example works; editable in admin.
- **Bengali in PDF:** pdfkit's Helvetica has no Bengali glyphs and pdfkit does not shape Indic scripts reliably → PDF is English in this phase.
- **Subsidy and GST rules change** — seeded values are placeholders, and the admin screen says so.
- 3D bundle size on low-end phones — lazy-loaded chunk, adaptive DPR, Lite (2D) mode always available.
