import { cookies } from "next/headers";
import type { Metadata, Viewport } from "next";
import { BAR_COLOR, parseTheme, PHONE_MEDIA, THEME_COOKIE } from "./ui-theme";

/** The look this device asked for (cookie). */
export async function deviceTheme() {
  return parseTheme((await cookies()).get(THEME_COOKIE)?.value);
}

/** Status-bar colour of the team pages: the phone look's bar; desktop as before. */
export async function teamViewport(): Promise<Viewport> {
  const { look } = await deviceTheme();
  return { themeColor: [{ media: PHONE_MEDIA, color: BAR_COLOR[look] }, { media: "(min-width: 1024px)", color: "#15803d" }] };
}

/** "Add to Home screen" for the team area (public/app.webmanifest). No service worker, nothing is cached. */
export const TEAM_APP_METADATA: Metadata = {
  manifest: "/app.webmanifest",
  applicationName: "Evergreen Portal",
  appleWebApp: { capable: true, title: "Evergreen", statusBarStyle: "black" },
};
