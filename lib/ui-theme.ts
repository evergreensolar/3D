// Light / dark look of the team pages on phones and small tablets (below Tailwind lg). Desktop is always light.
// The choice is kept per device in a cookie (so the server draws the right colours at once) and in localStorage (a
// second copy: some phones drop cookies set by a page after a week). No server code here: used on both sides.
export const THEME_COOKIE = "evg-theme";
export type ThemeChoice = "dark" | "light" | "auto";
export type ThemeLook = "dark" | "light";

/** Cookie values: "dark", "light", or "auto-dark" / "auto-light" ("same as phone" and what the phone was last time). */
export function parseTheme(v: string | null | undefined): { choice: ThemeChoice; look: ThemeLook } {
  if (v === "light") return { choice: "light", look: "light" };
  if (v === "auto-dark" || v === "auto-light") return { choice: "auto", look: v === "auto-dark" ? "dark" : "light" };
  return { choice: "dark", look: "dark" }; // nothing chosen yet: dark, like the company's other app
}

export const themeValue = (choice: ThemeChoice, phoneIsDark: boolean) => (choice === "auto" ? `auto-${phoneIsDark ? "dark" : "light"}` : choice);

/** Colour of the phone's status bar: the top bar's own colour. Desktop keeps the green. */
export const BAR_COLOR: Record<ThemeLook, string> = { dark: "#1c1d21", light: "#f4f6f9" };
export const PHONE_MEDIA = "(max-width: 1023.98px)";
