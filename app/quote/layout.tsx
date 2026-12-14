// Customer quotation pages: when shown inside the main website, keep scrolling inside and report steps.
import { EmbedBridge } from "@/components/embed/EmbedBridge";

export default function Layout({ children }: { children: React.ReactNode }) {
  return <><EmbedBridge />{children}</>;
}
