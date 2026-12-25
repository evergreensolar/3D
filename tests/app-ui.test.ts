import test from "node:test";
import assert from "node:assert/strict";
import { parseTheme, themeValue } from "@/lib/ui-theme";
import { activeIndex } from "@/components/ui/nav-items";

test("phone colours: dark until something is chosen, and every choice survives the cookie", () => {
  for (const v of [undefined, null, "", "purple"]) assert.deepEqual(parseTheme(v), { choice: "dark", look: "dark" });
  for (const choice of ["dark", "light", "auto"] as const) for (const phoneIsDark of [true, false]) {
    const back = parseTheme(themeValue(choice, phoneIsDark));
    assert.equal(back.choice, choice);
    assert.equal(back.look, choice === "auto" ? (phoneIsDark ? "dark" : "light") : choice);
  }
});

test("phone menu: the page's own entry is marked, not its parent or a look-alike address", () => {
  const items = ["/team", "/team/surveys", "/team/surveys/erp", "/team/quotes"].map((href) => ({ href, label: href, icon: "home" }));
  assert.equal(activeIndex(items, "/team"), 0);
  assert.equal(activeIndex(items, "/team/surveys/abc"), 1);
  assert.equal(activeIndex(items, "/team/surveys/erp"), 2);
  assert.equal(activeIndex(items, "/team/survey-form"), -1);
});
