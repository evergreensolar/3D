import type { Metadata, Viewport } from "next";
import "./globals.css";
import { ActivityIndicator } from "@/components/ui/ActivityIndicator";
import { FileFallback } from "@/components/ui/FileFallback";
import { ToastHost } from "@/components/ui/Toast";

export const metadata: Metadata = {
  title: { default: "Evergreen Solar — Design Portal", template: "%s · Evergreen Solar" },
  description: "View your rooftop solar design in 3D with real sun and shadows.",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#15803d",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-IN">
      <body className="antialiased">
        {children}
        <ActivityIndicator />
        <ToastHost />
        <FileFallback />
      </body>
    </html>
  );
}
