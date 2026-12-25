// The sign-in pages carry the team area's phone look (components/ui/AppFrame.tsx); desktop is unchanged.
import { AppFrame } from "@/components/ui/AppFrame";
import { TEAM_APP_METADATA, teamViewport } from "@/lib/ui-theme-server";

export const metadata = TEAM_APP_METADATA;
export const generateViewport = teamViewport;

export default function SignInLayout({ children }: { children: React.ReactNode }) {
  return <AppFrame>{children}</AppFrame>;
}
