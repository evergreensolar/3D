import { isStorageUnavailable } from "@/lib/storage/errors";
import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { requireTeamUser } from "@/lib/auth/session";
import { canAccessProject } from "@/lib/scope";
import { listEquipment, projectSupply, versionGroups } from "@/lib/engineering/store";
import { panelSizeMatch, rankInverters, suggestDesign } from "@/lib/engineering/calc";
import { siteExtremes } from "@/lib/engineering/climate";
import { discomFor } from "@/lib/engineering/connection";
import type { Layout } from "@/lib/scene/layout";
import { DEFAULT_REAR, detectedMounts, mixedMounts } from "@/lib/engineering/bifacial";
import { takesBattery, type BatterySpec, type EngineeringDesign, type InverterSpec, type ModuleSpec } from "@/lib/engineering/types";
import { pickBattery } from "@/lib/engineering/battery-pick";
import { resolveBackup } from "@/lib/engineering/battery";
import { type EnergyEstimate, readEstimate } from "@/lib/energy/model";
import type { ShadingSummary } from "@/lib/scene/shading";
import { addressCustomer } from "@/lib/notify/address";
import { formatIST } from "@/lib/time";
import { healShadeLoss } from "@/lib/processing/shade-heal";
import { PageHeader } from "@/components/ui/kit";
import { Icon } from "@/components/ui/Icon";
import { EngineeringEditor } from "@/components/engineering/EngineeringEditor";

export const metadata = { title: "Electrical design" };
export const dynamic = "force-dynamic";

export default async function EngineeringPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ v?: string }> }) {
  const user = await requireTeamUser();
  const { id } = await params;
  if (!(await canAccessProject(user, id))) notFound();
  const { v } = await searchParams;
  // The Design Studio's autosaved drawing (designDraft) is big and not used here.
  const project = await db.project.findUnique({ where: { id }, omit: { designDraft: true } });
  if (!project) notFound();
  const readVersion = () => db.designVersion.findFirst({
    where: { projectId: id, status: "READY", ...(v ? { number: Number(v) } : {}) },
    orderBy: { number: "desc" },
  });
  let version = await readVersion();
  // figures from before shade counted for whole strings: corrected first (an approved version is not touched)
  if (version && await healShadeLoss(version.id).catch((e) => { console.error("[shade]", e); return false; })) version = await readVersion();

  const header = (sentence: React.ReactNode) => (
    <PageHeader eyebrow={[project.code, version ? `Version ${version.number}` : "No processed version", "Electrical design"]} title="Electrical design" sentence={sentence}
      right={<Link href={`/team/projects/${project.id}`} className="btn-ghost"><Icon name="arrow" className="h-4 w-4 rotate-180" />Back to project</Link>} />
  );
  if (!version) {
    return <main className="mx-auto max-w-7xl px-4 pt-8 pb-16 sm:px-6">{header("Upload or design the system first. Once the 3D model is processed, the panel directions are found and you can choose the inverter and strings here.")}</main>;
  }

  const energy = readEstimate(version.energyEstimate);
  const [found, modules, inverters, batteries, supply] = await Promise.all([
    versionGroups(project, version, version.lockedAt ? undefined : { site: project, estimate: energy }).catch((e) => { if (isStorageUnavailable(e)) return null; throw e; }),
    listEquipment<ModuleSpec>("module"),
    listEquipment<InverterSpec>("inverter"),
    listEquipment<BatterySpec>("battery"),
    projectSupply(project.id),
  ]);
  if (!found) return <main className="mx-auto max-w-7xl px-4 pt-8 pb-16 sm:px-6">{header("The file storage is not answering, so this version's panels cannot be read right now. Please try again in a minute; nothing is lost.")}</main>;
  const { groups, of, shapes, panelCount, wp, panelSize, shadeMoments, shadeArea } = found;
  // monthly units from the project's savings inputs (battery simulation, when the design and the survey have none)
  const fu = (project.finance as { monthlyUnits?: unknown } | null)?.monthlyUnits;
  const financeUnits = typeof fu === "number" && Number.isFinite(fu) && fu > 0 ? fu : null;
  const hasSaved = !!(version.engineering as unknown as EngineeringDesign | null)?.module;
  if (!groups.length || (!hasSaved && (!modules.length || !inverters.length))) {
    return <main className="mx-auto max-w-7xl px-4 pt-8 pb-16 sm:px-6">{header(!groups.length ? "No panels were found in this version's 3D model. Tag the panels first, then come back." : "The equipment list is empty. An admin can add modules and inverters in the Library.")}</main>;
  }

  const climate = siteExtremes(project.latitude, project.longitude);
  const saved = version.engineering as unknown as EngineeringDesign | null;
  let initial: EngineeringDesign;
  let same = false;
  if (saved?.module && saved.inverter) {
    // keep the saved strings, but use the panel directions of the current model
    same = saved.groups.length === groups.length && saved.groups.every((g, i) => g.id === groups[i].id && g.count === groups[i].count);
    initial = same ? saved : { ...suggestDesign(groups, { ...saved.module, id: saved.moduleId ?? undefined }, { ...saved.inverter, id: saved.inverterId ?? undefined }, saved.inverterCount, saved.site), dcRunM: saved.dcRunM, acRunM: saved.acRunM, acCable: saved.acCable, acMm2: saved.acMm2, acCores: saved.acCores, dcMm2: saved.dcMm2, site: saved.site, earthing: saved.earthing };
    // the saved battery, backup and load stay (only the keys the saved design has: an on-grid design gains none)
    if (!same) for (const k of ["systemType", "battery", "backup", "load", "exportLimitKw"] as const) if (saved[k] !== undefined) initial = { ...initial, [k]: saved[k] };
  } else {
    const targetWp = project.panelWattage ?? wp ?? 550;
    // same size as the panels drawn in the model first, then the nearest Wp
    const fits = (m: (typeof modules)[number]) => (panelSizeMatch(m.spec, panelSize).ok ? 0 : 1);
    const named = modules.find((m) => m.make === project.panelMake && m.model === project.panelModel);
    const mod = (named && fits(named) === 0 ? named : null)
      ?? [...modules].sort((a, b) => fits(a) - fits(b) || Math.abs(a.spec.wp - targetWp) - Math.abs(b.spec.wp - targetWp) || Number(b.spec.dcr) - Number(a.spec.dcr))[0];
    const kwp = (panelCount * mod.spec.wp) / 1000;
    // the system the survey asks for; hybrid / off-grid only when the Library has an inverter that takes a battery
    const asked = supply?.systemType && supply.systemType !== "ON_GRID" && inverters.some((x) => takesBattery(x.spec)) ? supply.systemType : "ON_GRID";
    // an inverter of the site's phase first (survey), then the best fit
    const ranked = rankInverters(inverters, kwp, groups.length, asked);
    const inv = (supply?.phase ? ranked.find((x) => x.spec.phase === supply.phase && x.fits) : undefined) ?? ranked[0];
    if (asked === "ON_GRID") initial = suggestDesign(groups, { ...mod.spec, id: mod.id }, { ...inv.spec, id: inv.id }, inv.count, climate);
    else {
      const bat = pickBattery(batteries, inv.spec, resolveBackup({}, supply?.backup ?? null));
      initial = suggestDesign(groups, { ...mod.spec, id: mod.id }, { ...inv.spec, id: inv.id }, inv.count, climate, { systemType: asked, battery: bat ? { ...bat.spec, id: bat.id } : null, supply });
      // the consumption the battery simulation uses: the survey's, else the savings inputs (saved with the design)
      if (initial.load && initial.load.monthlyUnits == null && financeUnits) initial = { ...initial, load: { ...initial.load, monthlyUnits: financeUnits } };
      // battery beside the inverter: the survey's distance when given
      const runM = supply?.backup?.batteryToInverterM;
      if (initial.battery && runM && runM >= 0.5 && runM <= 100) initial = { ...initial, battery: { ...initial.battery, runM } };
    }
  }

  // bifacial rear gain: mounting and panel height from the 3D model
  const lay = version.layout as unknown as Layout | null;
  const modelHeightM = lay?.frontClearM != null && lay.backClearM != null ? Math.round(((lay.frontClearM + lay.backClearM) / 2) * 10) / 10 : null;
  if (!initial.rear) initial = { ...initial, rear: { ...DEFAULT_REAR, heightM: modelHeightM } };
  if (!initial.mounting && lay?.mount) initial = { ...initial, mounting: lay.mount === "flush" ? "flush" : "elevated" };
  // panels mounted in more than one way (e.g. some on a tin shed, some on a raised structure): one set of questions per group
  const savedMounts = saved?.mounts && initial.groups.every((g) => saved.mounts![g.id]) ? saved.mounts : undefined;
  if (savedMounts) initial = { ...initial, mounts: savedMounts };
  else if (!(saved && same) && mixedMounts(groups)) initial = { ...initial, mounts: detectedMounts(groups, initial) };
  // the measured mounting of each group (newer processing), for the editor
  initial = { ...initial, groups: initial.groups.map((g) => { const f = groups.find((x) => x.id === g.id); return f?.mount ? { ...g, mount: f.mount, heightM: f.heightM ?? null } : g; }) };
  const shading = version.shadingSummary as unknown as ShadingSummary | null;
  const canEdit = user.role !== "SALES";
  return (
    <main className="mx-auto max-w-7xl px-4 pt-6 pb-16 sm:px-6 sm:pt-8">
      {header(saved ? <>Saved {saved.savedAt ? formatIST(new Date(saved.savedAt)) : ""}{saved.savedBy ? ` by ${saved.savedBy}` : ""}. Change the module, inverter or strings and save again — the PDF report updates.</> : "Suggested from the 3D model: the best-fit inverter with one MPPT per panel direction. Check it, adjust it and save to add it to the report.")}
      <EngineeringEditor
        versionId={version.id} projectId={project.id} versionNumber={version.number} locked={!!version.lockedAt} canEdit={canEdit}
        lat={project.latitude} lng={project.longitude} northOffsetDeg={project.northOffsetDeg}
        energy={energy} shadingPct={shading?.annualPct ?? null} panelsAvailable={version.detectedPanelCount ?? panelCount}
        climate={climate} supply={supply} modelPanel={panelSize} modelHeightM={modelHeightM} discom={discomFor(project.latitude, project.longitude)}
        groups={groups} initial={initial} saved={!!saved && same} shapes={shapes} of={of} shadeMoments={shadeMoments} shadeArea={shadeArea}
        modules={modules.map((m) => ({ id: m.id, make: m.make, model: m.model, spec: m.spec }))}
        inverters={inverters.map((m) => ({ id: m.id, make: m.make, model: m.model, spec: m.spec }))}
        batteries={batteries.map((m) => ({ id: m.id, make: m.make, model: m.model, spec: m.spec }))} financeUnits={financeUnits}
        title={{ code: project.code, customer: addressCustomer(project), date: formatIST(new Date(), { dateStyle: "medium" }) }}
      />
    </main>
  );
}
