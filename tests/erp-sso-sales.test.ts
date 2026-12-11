// PVERP sign-in landing pages and the round-robin order (pure parts).
import test from "node:test";
import assert from "node:assert/strict";
import { nextInTurn } from "@/lib/erp/sales";
import { safeNext } from "@/lib/erp/sso";

const team = [{ id: "a" }, { id: "b" }, { id: "c" }];

test("round robin goes in turn and wraps", () => {
  assert.equal(nextInTurn(team, null)?.id, "a");
  assert.equal(nextInTurn(team, "a")?.id, "b");
  assert.equal(nextInTurn(team, "c")?.id, "a");
  assert.equal(nextInTurn(team, "gone")?.id, "a", "a pointer to someone who left starts again from the top");
  assert.equal(nextInTurn([], null), null);
});

test("round robin never gives a lead back to the person who left", () => {
  assert.equal(nextInTurn(team, "a", "b")?.id, "c");
  assert.equal(nextInTurn([{ id: "x" }], null, "x"), null);
});

test("sign-in landing is always inside the staff area", () => {
  assert.equal(safeNext("/team/quotes/abc"), "/team/quotes/abc");
  assert.equal(safeNext("/team/quotes/new?erpInquiryId=INQ-1"), "/team/quotes/new?erpInquiryId=INQ-1");
  for (const bad of ["https://evil.example", "//evil.example", "/team/../api/x", "/teamx", "/team//evil.example", "/team/%2F%2Fevil", "javascript:alert(1)", "", null]) {
    assert.equal(safeNext(bad as string), "/team/quotes", String(bad));
  }
});


test("site address: https origin only, bare domain accepted, junk refused", async () => {
  const { siteUrlSchema } = await import("../lib/site-url");
  assert.equal(siteUrlSchema.parse("design.evergreensolar.co.in"), "https://design.evergreensolar.co.in");
  assert.equal(siteUrlSchema.parse("https://design.evergreensolar.co.in/team/x?y=1"), "https://design.evergreensolar.co.in");
  assert.equal(siteUrlSchema.parse("http://localhost:3100"), "http://localhost:3100");
  for (const bad of ["http://design.evergreensolar.co.in", "https://user:pw@evil.com", "javascript:alert(1)", "not a url", "https://intranet"]) assert.equal(siteUrlSchema.safeParse(bad).success, false, bad);
});
