// End-to-end happy path for the 3D quotation (Playwright, headless Chromium).
// Needs a running app with a seeded DB (npm run db:seed) and the console OTP provider (OTP_FIXED_CODE set, the same here).
//   BASE_URL=http://localhost:3000 node tests/e2e/cq-happy-path.mjs
// Sales creates a quote → shares it → customer verifies by OTP → upgrades panels in the list →
// reviews → confirms → sales sees FINALIZED. Screenshots go to $SHOTS (optional).
import assert from "node:assert/strict";
import { createRequire } from "node:module";

// Use the full playwright package if installed (also globally via NODE_PATH), else the repo's playwright-core.
const require = createRequire(import.meta.url);
const pw = (() => { try { return require("playwright"); } catch { return require("playwright-core"); } })();
const { chromium } = pw;

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const SHOTS = process.env.SHOTS;
const mobile = `98${String(Date.now()).slice(-8)}`;
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false }); };
const rupees = (s) => Number(String(s).replace(/[^\d]/g, ""));

const browser = await chromium.launch();
try {
  // ---- sales
  const sales = await (await browser.newContext({ viewport: { width: 1280, height: 860 } })).newPage();
  await sales.goto(`${BASE}/login?next=/team/quotes/new`);
  await sales.fill('input[name="email"]', "sales@evergreen.test");
  await sales.fill('input[name="password"]', "evergreen123");
  await Promise.all([sales.waitForURL((u) => u.pathname.startsWith("/team")), sales.getByRole("button", { name: "Sign in" }).click()]);
  await sales.goto(`${BASE}/team/quotes/new`);
  await sales.getByLabel("Customer name").fill("E2E Customer");
  await sales.getByLabel("Mobile (registered)").fill(mobile);
  await sales.getByLabel("Customer language").selectOption("en");
  await sales.getByLabel("kW", { exact: true }).fill("3");
  await Promise.all([sales.waitForURL((u) => /^\/team\/quotes\/[a-z0-9]{20,}$/.test(u.pathname)), sales.getByRole("button", { name: "Create and open in 3D" }).click()]);
  const quoteUrl = sales.url();
  await sales.getByRole("button", { name: "Create link" }).click();
  const link = await sales.locator('input[readonly]').first().inputValue();
  assert.match(link, /\/q\/[A-Za-z0-9_-]{40,}$/);
  assert.ok(!link.includes(mobile), "no PII in the link");
  await shot(sales, "1-sales-shared");
  console.log("✓ sales created and shared", link);

  // ---- customer (phone)
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const cust = await ctx.newPage();
  await cust.goto(link.replace(/^https?:\/\/[^/]+/, BASE));
  await cust.locator("#m").fill(mobile);
  await cust.getByRole("button", { name: /SMS/ }).first().click();
  await cust.locator("#c").fill(process.env.OTP_FIXED_CODE ?? "");
  await cust.locator('button[type="submit"]').click();
  await cust.getByRole("button", { name: "Show my system" }).click(); // capacity step, prefilled from the quote
  const list = cust.locator('ul[aria-label="All components"]:visible').first();
  await list.waitFor({ timeout: 20000 }).catch(async (e) => { await shot(cust, "fail-customer"); throw e; });
  await shot(cust, "2-customer-configurator");
  const totalBefore = rupees(await cust.locator('[data-testid="cq-total"]:visible').first().innerText());
  console.log("✓ customer verified by OTP; total", totalBefore);

  await list.locator("li button").first().click(); // panels slot
  await cust.locator("button:visible", { hasText: /Premier Energies 620/ }).first().click(); // the mobile sheet (the desktop aside is hidden)
  await cust.waitForFunction((b) => Number([...document.querySelectorAll('[data-testid="cq-total"]')].find((e) => e.offsetParent)?.textContent?.replace(/[^\d]/g, "")) !== b, totalBefore, { timeout: 10000 });
  const totalAfter = rupees(await cust.locator('[data-testid="cq-total"]:visible').first().innerText());
  assert.ok(totalAfter > totalBefore, `upgrade raises the price (${totalBefore} → ${totalAfter})`);
  await shot(cust, "3-customer-upgraded");
  console.log("✓ upgraded panels; total", totalAfter);

  await cust.locator('[role="dialog"] > button[aria-label="Back to the house"]').click({ position: { x: 20, y: 20 } }); // tap the backdrop
  await cust.locator("button:visible", { hasText: /^Review/ }).first().click();
  await cust.getByText("What you changed").waitFor();
  await cust.getByRole("checkbox").check();
  await cust.getByRole("button", { name: "Confirm this quotation" }).click();
  await cust.getByText("Thank you! Your quotation is confirmed.").waitFor({ timeout: 15000 });
  await shot(cust, "4-customer-confirmed");
  console.log("✓ customer confirmed");

  // ---- sales sees the result
  await sales.goto(quoteUrl);
  await sales.locator(".chip:visible", { hasText: /^Finalized$/ }).first().waitFor().catch(async (e) => { await shot(sales, "fail-sales"); throw e; });
  const pdf = await sales.request.get(`${quoteUrl.replace("/team/quotes/", "/api/cq/quotes/")}/pdf`);
  assert.equal(pdf.status(), 200);
  assert.equal(pdf.headers()["content-type"], "application/pdf");
  // Tampering through the API: a price in the body is ignored, and the finalized quote cannot be changed.
  const token = link.split("/q/")[1];
  const res = await cust.request.post(`${BASE}/api/q/${token}/save`, { data: { selection: { requestedKw: 10, choices: {} }, total: 1 }, headers: { origin: BASE } });
  assert.equal(res.status(), 409, "finalized quote is locked");
  console.log("✓ sales sees FINALIZED, PDF ok, locked against edits");
} finally {
  await browser.close();
}
