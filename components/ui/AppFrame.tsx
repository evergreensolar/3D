// The frame round the team and sign-in pages: carries the phone look (data-evg) for app/styles/app-*.css.
import { deviceTheme } from "@/lib/ui-theme-server";
import { ThemeSync } from "./AppTheme";

// "Same as phone": the phone may have changed since the last visit, so this corrects the look before the first paint.
const AUTO = `try{document.currentScript.parentElement.dataset.evg=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"}catch(e){}`;

export async function AppFrame({ children }: { children: React.ReactNode }) {
  const { choice, look } = await deviceTheme();
  return (
    <div className="evg-app min-h-full" data-evg={look} suppressHydrationWarning>
      {choice === "auto" && <script dangerouslySetInnerHTML={{ __html: AUTO }} />}
      <ThemeSync />
      {children}
    </div>
  );
}
