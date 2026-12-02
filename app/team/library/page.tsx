import { requireTeamUser } from "@/lib/auth/session";
import { listTemplates } from "@/lib/library";
import { LibraryAdmin } from "./LibraryAdmin";
import { PageHeader, StatStrip, rv } from "@/components/ui/kit";

export const metadata = { title: "Structure library" };

export default async function LibraryPage() {
  await requireTeamUser(["ADMIN"]);
  const items = await listTemplates(true);
  return (
    <main className="mx-auto max-w-6xl px-4 pt-6 pb-16 sm:px-6 sm:pt-8">
      <PageHeader eyebrow={["Library", "Admin", "Structures with modules"]} title="Structure library"
        sentence="Upload ready-made structures from SketchUp. Designers drag them onto the roof in the Design Studio."
        right={<StatStrip stats={[
          { label: "Structures", value: items.filter((i) => i.active).length, context: "in use" },
          { label: "Modules", value: items.filter((i) => i.active).reduce((n, i) => n + i.panelCount, 0), context: "across all" },
          { label: "Largest", value: Math.max(0, ...items.map((i) => (i.panelCount * i.wp) / 1000)), decimals: 2, unit: "kWp", context: "one structure" },
        ]} />} />
      <div className="mt-8" />
      <LibraryAdmin items={items.map(({ id, name, wp, panelCount, w, d, h, thumbUrl, active, description }) => ({ id, name, wp, panelCount, w, d, h, thumbUrl, active, description }))} />
    </main>
  );
}
