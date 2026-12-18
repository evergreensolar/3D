import Link from "next/link";
import { requireTeamUser } from "@/lib/auth/session";
import { listTemplates } from "@/lib/library";
import { listEquipment } from "@/lib/engineering/store";
import type { BatterySpec, InverterSpec, ModuleSpec } from "@/lib/engineering/types";
import { LibraryAdmin } from "./LibraryAdmin";
import { EquipmentAdmin } from "./EquipmentAdmin";
import { PageHeader, StatStrip } from "@/components/ui/kit";

export const metadata = { title: "Library" };
export const dynamic = "force-dynamic";

const TABS = [["structures", "Structures"], ["modules", "Modules"], ["inverters", "Inverters"], ["batteries", "Batteries"]] as const;

export default async function LibraryPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  await requireTeamUser(["ADMIN", "DESIGN_HEAD"]);
  const { tab: t } = await searchParams;
  const tab = TABS.some(([k]) => k === t) ? t! : "structures";
  const [items, modules, inverters, batteries] = await Promise.all([listTemplates(true), listEquipment<ModuleSpec>("module", true), listEquipment<InverterSpec>("inverter", true), listEquipment<BatterySpec>("battery", true)]);
  return (
    <main className="mx-auto max-w-6xl px-4 pt-6 pb-16 sm:px-6 sm:pt-8">
      <PageHeader eyebrow={["Library", "Admin"]} title="Library"
        sentence="Structures for the Design Studio, and the modules, inverters and batteries designers choose from in the electrical design."
        right={<StatStrip stats={[
          { label: "Structures", value: items.filter((i) => i.active).length, context: "in use" },
          { label: "Modules", value: modules.filter((i) => i.active).length, context: `${new Set(modules.map((m) => m.make)).size} makes` },
          { label: "Inverters", value: inverters.filter((i) => i.active).length, context: `${new Set(inverters.map((m) => m.make)).size} makes` },
          { label: "Batteries", value: batteries.filter((i) => i.active).length, context: `${new Set(batteries.map((m) => m.make)).size} makes` },
        ]} />} />
      <nav className="mt-6 mb-5 inline-flex rounded-full bg-slate-100 p-1 text-sm">
        {TABS.map(([k, label]) => (
          <Link key={k} href={`/team/library?tab=${k}`} className={`rounded-full px-4 py-1.5 font-semibold ${tab === k ? "bg-white text-ink shadow-sm" : "text-muted hover:text-ink"}`}>{label}</Link>
        ))}
      </nav>
      {tab === "structures" && <LibraryAdmin items={items.map(({ id, name, wp, panelCount, w, d, h, thumbUrl, modelUrl, active, description, bom }) => ({ id, name, wp, panelCount, w, d, h, thumbUrl, modelUrl, active, description, hasBom: !!bom }))} />}
      {tab !== "structures" && (() => {
        const all = [...modules.map((m) => ({ ...m, kind: "module" as const })), ...inverters.map((m) => ({ ...m, kind: "inverter" as const })), ...batteries.map((m) => ({ ...m, kind: "battery" as const }))];
        return tab === "modules" ? <EquipmentAdmin kind="module" items={modules} all={all} />
          : tab === "batteries" ? <EquipmentAdmin kind="battery" items={batteries} all={all} />
          : <EquipmentAdmin kind="inverter" items={inverters} all={all} />;
      })()}
    </main>
  );
}
