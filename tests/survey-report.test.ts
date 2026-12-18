import test from "node:test";
import assert from "node:assert/strict";
import { feetOf, leafPaths, normKey, surveyReport, unitFlag, unitOf, LIMITS, type SurveyReport } from "@/lib/erp/survey-report";
import { surveySchema } from "@/lib/erp/schema";

// Invented sample shaped like what PVERP now sends: close to the agreed format, but parapet converted from
// "800 (mm) entered as feet", no obstacles, extra people and the rest of PVERP's report under `additional`.
const sample = () => ({
  designId: "DR-2026-000099",
  erpSurveyId: "SV-TEST-01",
  generatedAt: "2026-12-18T15:55:00+05:30",
  customer: { name: "Sample Customer", mobile: "9800000001", email: "sample@example.com", address: "12 Test Lane, Sampletown 700001", lat: 22.51, lng: 88.31 },
  system: { type: "ON_GRID", capacityKw: 3.72, structureRequired: "ELEVATED" },
  roof: { type: "RCC", floors: 2, floorHeightM: 2.44, parapetHeightM: 243.84, slopeDeg: null, edges: [], diagonals: [] },
  obstacles: [],
  survey: {
    scheduledAt: "2026-12-15T05:30:00+05:30",
    completedAt: "2026-12-15T11:42:00+05:30",
    engineer: { erpUserId: "u-0001", name: "Asha Engineer", mobile: "9800000002" },
  },
  electrical: { earthingSurface: "SOIL", lightningArrester: "STANDARD", discom: "WBSEDCL", connectionPhase: "SINGLE" },
  additional: {
    "Requested on": "2026-12-14",
    "Preferred date": "2026-12-15",
    "Site incharge": "Asha Engineer",
    "Survey team": ["Asha Engineer", "Ravi Helper"],
    "Report submitted by": "Asha Engineer",
    "Sales person": { erpUserId: "s-77", name: "Sunil Sales", mobile: "9800000003" },
    "Roof type": "RCC (WITH ROOF THICKNESS)",
    "Capacity in enquiry": 3.72,
    "Shadow notes": "no shadow",
    Measurements: { "Parapet wall": "800 ft high x 150 ft wide", "Water tank": { height: 1.5, width: 1.25, unit: "ft" }, Staircase: { heightFt: 2.5, widthFt: 2.9 } },
    "Earthing type": "Cable",
    Cabling: { "AC cable length": 20, "DC cable length": 38, "AC/DC earthing cable": 34, "Lightning arrester earthing cable": 19 },
    "Survey location": { text: "Sample place, West Bengal", plusCode: "AB12+CD", lat: 22.51, lng: 88.31 },
    Contacts: [{ name: "Asha Engineer", roles: ["Site incharge", "Site engineer", "Report submitted by"], mobile: "9800000002" }],
    "Customer type": "Residential",
  },
  files: [
    { slot: "PANEL_INSTALLATION_AREA", type: "PHOTO", url: "https://pverp.example.com/f/1.jpg", mimeType: "image/jpeg", sizeBytes: 1000 },
    { slot: "INVERTER_POSITION", type: "PHOTO", url: "https://pverp.example.com/f/2.jpg", mimeType: "image/jpeg", sizeBytes: 1000 },
    { slot: "SKETCH", type: "SKETCH", label: "Back view", url: "https://pverp.example.com/f/3.jpg", mimeType: "image/jpeg", sizeBytes: 1000 },
    { slot: "ELECTRICITY_BILL", type: "DOCUMENT", url: "https://pverp.example.com/f/4.jpg", mimeType: "image/jpeg", sizeBytes: 1000 },
    { slot: "VOICE_REMARK_1", type: "AUDIO", url: "https://pverp.example.com/f/5.m4a", mimeType: "audio/mp4", sizeBytes: 1000 },
    { slot: "WALKAROUND", type: "VIDEO", url: "https://pverp.example.com/f/6.mp4", mimeType: "video/mp4", sizeBytes: 1000 },
  ],
});

const row = (rep: SurveyReport, label: string) => [...rep.survey, ...rep.sections.flatMap((s) => s.rows)].find((r) => r.label === label);

test("the sample does not pass the agreed format (so the page uses this report)", () => {
  assert.equal(surveySchema.safeParse(sample()).success, false);
});

test("unit check: 243.84 m parapet is 800 mm entered as feet", () => {
  assert.equal(unitFlag("Parapet height", 243.84, LIMITS.parapet), "Parapet height: 243.84 m looks like 800 entered as feet; 800 mm = 0.80 m is likely — check with PVERP");
  assert.equal(unitFlag("Parapet height", 0.9, LIMITS.parapet), null);
  assert.equal(unitFlag("Floor height", 2.44, LIMITS.floorHeight), null); // 8 ft, correctly converted
  assert.match(unitFlag("Floor height", 10, LIMITS.floorHeight)!, /may be 10 ft \(= 3\.05 m\) sent as metres/);
  assert.match(unitFlag("Floor height", 1.2, LIMITS.floorHeight)!, /less than the usual 2 m/);
  assert.match(unitFlag("Water tank width", 1250, LIMITS.tankOrStair)!, /may be 1250 mm \(= 1\.25 m\)/);
});

test("the sample reads into PVERP's report order, with flags and nothing changed", () => {
  const rep = surveyReport(sample());
  assert.equal(rep.head.name, "Sample Customer");
  assert.equal(rep.head.address, "12 Test Lane, Sampletown 700001");
  assert.equal(rep.head.reference, "SV-TEST-01");
  assert.deepEqual(rep.sections.map((s) => s.key), ["system", "roof", "measurements", "earthing", "electrical", "cabling"]);
  // survey dates (from survey and from additional)
  assert.equal(row(rep, "Requested on")?.value, "14 Dec 2026");
  assert.equal(row(rep, "Preferred date")?.value, "15 Dec 2026");
  assert.match(row(rep, "Scheduled for")!.value, /15 Dec 2026/);
  assert.match(row(rep, "Completed on")!.value, /15 Dec 2026, 11:42/);
  // people: merged, each with every role
  const asha = rep.people.find((p) => p.name === "Asha Engineer")!;
  assert.deepEqual(asha.roles, ["Site engineer", "Site incharge", "Survey team", "Report submitted by"]);
  assert.equal(asha.mobile, "9800000002");
  assert.equal(asha.erpUserId, "u-0001");
  const sales = rep.people.find((p) => p.name === "Sunil Sales")!;
  assert.deepEqual(sales.roles, ["Sales person"]);
  assert.equal(sales.mobile, "9800000003");
  assert.ok(rep.people.some((p) => p.name === "Ravi Helper" && p.roles.includes("Survey team")));
  // location
  assert.equal(rep.location?.text, "Sample place, West Bengal · AB12+CD");
  assert.equal(rep.location?.mapUrl, "https://www.google.com/maps?q=22.51,88.31");
  // system and roof
  assert.equal(row(rep, "System type")?.value, "On grid");
  assert.equal(row(rep, "Required capacity")?.value, "3.72 kW");
  assert.equal(row(rep, "Capacity in enquiry")?.value, "3.72 kW");
  assert.equal(row(rep, "Structure required")?.value, "Elevated");
  assert.equal(row(rep, "Roof type")?.value, "RCC");
  assert.equal(row(rep, "Roof type (as in PVERP)")?.value, "RCC (WITH ROOF THICKNESS)");
  assert.equal(row(rep, "Roof slope")?.value, "—");
  assert.equal(row(rep, "Floor height")?.value, "8 ft (2.44 m)"); // feet first, as PVERP's report shows it
  assert.equal(row(rep, "Floor height")?.flag, undefined);
  assert.equal(row(rep, "Parapet height")?.value, "800 ft (243.84 m)"); // metres as sent, feet as typed
  assert.match(row(rep, "Parapet height")!.flag!, /800 ft \(= 243\.84 m\) looks like 800 mm written as feet; 800 mm = 0\.80 m is likely — check with PVERP/);
  assert.equal(row(rep, "Shadow notes")?.value, "no shadow");
  // measurements: as PVERP's surveyor wrote them, flagged; tank and staircase missing from obstacles
  assert.equal(row(rep, "Parapet wall")?.value, "800 ft high x 150 ft wide");
  assert.match(row(rep, "Parapet wall")!.flag!, /800 mm = 0\.80 m/);
  assert.equal(row(rep, "Water tank")?.value, "1.5 ft high × 1.25 ft wide");
  assert.equal(row(rep, "Staircase")?.value, "2.5 ft high × 2.9 ft wide");
  assert.match(row(rep, "Staircase")!.flag!, /Staircase height: 2\.5 ft \(= 0\.76 m\) is less than the usual 1\.8 m; 2\.5 m may have been meant — check with PVERP/);
  assert.equal(row(rep, "Obstacles")?.value, "None sent (obstacles is empty)");
  assert.match(rep.sections.find((s) => s.key === "measurements")!.notes[0], /water tank and staircase are in PVERP's measurements but not in obstacles\[\]/);
  // earthing, electrical, cabling
  assert.equal(row(rep, "Earthing surface")?.value, "Soil");
  assert.equal(row(rep, "Earthing type")?.value, "Cable");
  assert.equal(row(rep, "Lightning arrester")?.value, "Standard");
  assert.equal(row(rep, "DISCOM")?.value, "WBSEDCL");
  assert.equal(row(rep, "Phase")?.value, "Single");
  assert.deepEqual(["AC cable length", "DC cable length", "AC/DC earthing cable", "Lightning arrester earthing cable"].map((l) => row(rep, l)?.value), ["20", "38", "34", "19"]);
  // flags: parapet height, parapet wall (height and thickness), obstacles missing
  assert.ok(rep.flags.length >= 3);
  assert.ok(rep.flags.some((f) => f.path === "roof.parapetHeightM"));
  // media in PVERP's groups and labels
  const g = Object.fromEntries(rep.media.map((m) => [m.key, m.items.map((i) => `${i.label}|${i.kind}`)]));
  assert.deepEqual(g.photos, ["Panel installation area|image", "Inverter position|image"]);
  assert.deepEqual(g.drawings, ["Back view|image"]);
  assert.deepEqual(g.documents, ["Electricity bill|image"]);
  assert.deepEqual(g.voice, ["Voice remark 1|audio"]);
  assert.deepEqual(g.videos, ["Walk-around video|video"]);
  // only what is not shown above is left in "other"
  assert.deepEqual(rep.other, { additional: { "Customer type": "Residential" } });
});

test("every field PVERP sent is either in the report or under other fields", () => {
  const raw = sample();
  const rep = surveyReport(raw);
  const read = (p: string) => rep.consumed.some((u) => p === u || p.startsWith(`${u}.`) || p.startsWith(`${u}[`));
  const all = leafPaths(raw);
  const notRead = all.filter((p) => !read(p));
  assert.deepEqual(notRead, rep.other === undefined ? [] : leafPaths(rep.other));
  // and something not understood at all goes to "other", never lost
  // a list that lost some entries keeps each one's place as "#n"
  const placed = (paths: string[]) => paths.map((p) => p.replace(/\.#(\d+)/g, (_, n) => `[${Number(n) - 1}]`)).sort();
  const odd = {
    ...raw, weird: { nested: [1, 2, { deep: "x" }] }, roof: { ...raw.roof, mystery: "y" },
    files: [...raw.files, { slot: "EXTRA_X", note: "no link yet" }, { ...raw.files[0], takenAt: "2026-12-15T10:00:00+05:30" }],
  };
  const rep2 = surveyReport(odd);
  assert.deepEqual((rep2.other as Record<string, unknown>).weird, { nested: [1, 2, { deep: "x" }] });
  assert.deepEqual((rep2.other as { roof: unknown }).roof, { mystery: "y" });
  const read2 = (p: string) => rep2.consumed.some((u) => p === u || p.startsWith(`${u}.`) || p.startsWith(`${u}[`));
  assert.deepEqual(leafPaths(odd).filter((p) => !read2(p)).sort(), placed(leafPaths(rep2.other)));
  assert.deepEqual((rep2.other as { files: unknown }).files, { "#7": { slot: "EXTRA_X", note: "no link yet" }, "#8": { takenAt: "2026-12-15T10:00:00+05:30" } });
});

test("key names: case, snake_case and synonyms; people as text or objects; under data", () => {
  assert.equal(normKey("sales_person"), normKey("SalesPerson"));
  for (const k of ["salesPerson", "salesperson", "sales_person", "salesExecutive", "assignedSales"]) {
    const rep = surveyReport({ customer: { name: "X" }, survey: { [k]: { name: "Sample Seller", mobile: "9800000009" } } });
    assert.deepEqual(rep.people.map((p) => [p.name, p.roles]), [["Sample Seller", ["Sales person"]]], k);
    assert.equal(rep.other, undefined, k);
  }
  const rep = surveyReport({
    data: {
      erp_survey_id: "S-2", customer: { name: "Y" },
      site_incharge: "Inch Arge", survey_team: [{ name: "Tea Member", role: "Helper" }], submitted_by: { name: "Sub Mitter" },
      requested_by: { erpUserId: "r1", name: "Ree Quester" }, created_by: "Cree Ator",
      scheduled_date: "2026-12-01", completed_on: "2026-12-02T10:00:00+05:30", preferred_date: "2026-11-30", requested_at: "2026-11-28",
      roof: { roof_type: "TIN_SHED", floor_height_m: 3, parapet_height_m: null },
      electrical: { ac_cable_run_m: 12, dc_cable_length: 30 },
    },
  });
  const roles = Object.fromEntries(rep.people.map((p) => [p.name, p.roles]));
  assert.deepEqual(roles, { "Inch Arge": ["Site incharge"], "Tea Member": ["Helper", "Survey team"], "Sub Mitter": ["Report submitted by"], "Ree Quester": ["Requested by"], "Cree Ator": ["Requested by"] });
  assert.equal(row(rep, "Scheduled for")?.value, "1 Dec 2026");
  assert.match(row(rep, "Completed on")!.value, /2 Dec 2026/);
  assert.equal(row(rep, "Preferred date")?.value, "30 Nov 2026");
  assert.equal(row(rep, "Requested on")?.value, "28 Nov 2026");
  assert.equal(row(rep, "Roof type")?.value, "Tin shed");
  assert.equal(row(rep, "Floor height")?.value, "3 m");
  assert.equal(row(rep, "Parapet height")?.value, "—");
  assert.equal(row(rep, "AC cable length")?.value, "12 m");
  assert.equal(row(rep, "DC cable length")?.value, "30");
  assert.equal(rep.head.reference, "S-2");
});

test("units from key endings and from labels", () => {
  assert.deepEqual(["floorHeightM", "capacityKw", "averageMonthlyUnitsKwh", "slopeDeg", "parapetHeightMm", "heightFt", "Parapet thickness (m)", "DC cable length (m)", "Capacity in enquiry (kW)", "acLength"].map(unitOf),
    ["m", "kW", "kWh", "°", "mm", "ft", "m", "m", "kW", null]);
});

test("obstacles in the agreed shape are listed, and a staircase 25 m high is flagged", () => {
  const raw = { ...sample(), obstacles: [
    { kind: "STAIR", name: "Stair room", widthM: 3, depthM: 2.5, heightM: 25, heightSource: "MEASURED" },
    { kind: "TANK", name: "Tank", widthM: 1.1, depthM: 1.1, heightM: 1.4, heightSource: "ESTIMATED", distanceFromCornerM: { corner: "A", alongEdgeM: 1, inwardM: 0.5 } },
  ] };
  const rep = surveyReport(raw);
  assert.match(row(rep, "Obstacle 1")!.value, /Stair room \(stair\) · 3 × 2.5 m · h 25 m · height measured/);
  assert.match(row(rep, "Obstacle 1")!.flag!, /Obstacle 1 height: 25 m may be 25 ft \(= 7\.62 m\) sent as metres/);
  assert.match(row(rep, "Obstacle 2")!.value, /from corner A: 1 m along, 0.5 m in/);
  assert.equal(row(rep, "Obstacle 2")!.flag, undefined);
  assert.equal(rep.sections.find((s) => s.key === "measurements")!.notes.length, 0); // tank and stair sent as obstacles
});

test("PVERP media lists (media.sitePhotos etc.) and plain link lists are grouped", () => {
  const rep = surveyReport({
    customer: { name: "Z" },
    media: {
      sitePhotos: [{ label: "Main switch area", url: "https://pverp.example.com/a.jpg" }],
      drawings: ["https://pverp.example.com/d.png"],
      voiceRemarks: [{ name: "Remark", url: "https://pverp.example.com/v.m4a" }],
      documents: [{ title: "Electricity bill", url: "https://pverp.example.com/b.pdf" }],
    },
  });
  const g = Object.fromEntries(rep.media.map((m) => [m.key, m.items.map((i) => `${i.label}|${i.kind}`)]));
  assert.deepEqual(g, { photos: ["Main switch area|image"], drawings: ["Drawing 1|image"], voice: ["Remark|audio"], documents: ["Electricity bill|file"] });
  assert.equal(rep.other, undefined);
});

test("the parapet as the surveyor wrote it: height and thickness both checked, in the unit written", () => {
  const rep = surveyReport(sample());
  const f = row(rep, "Parapet wall")!.flag!;
  assert.match(f, /Parapet wall height: 800 ft \(= 243\.84 m\) looks like 800 mm written as feet; 800 mm = 0\.80 m is likely — check with PVERP/);
  assert.match(f, /Parapet wall thickness: 150 ft \(= 45\.72 m\) looks like 150 mm written as feet; 150 mm = 0\.15 m is likely — check with PVERP/);
  // a sensible one is not flagged
  const ok = surveyReport({ ...sample(), additional: { Measurements: { "Parapet wall": "0.9 m high x 0.15 m wide" } } });
  assert.equal(row(ok, "Parapet wall")!.flag, undefined);
  // sent in feet: no "sent as metres" guess, only the range
  assert.equal(unitFlag("Floor height", 15 * 0.3048, LIMITS.floorHeight, { n: 15, unit: "ft" }), null);
  assert.equal(unitFlag("Floor height", 25 * 0.3048, LIMITS.floorHeight, { n: 25, unit: "ft" }), "Floor height: 25 ft (= 7.62 m) is more than the usual 6 m — check with PVERP");
});

test("numbers are shown exactly as sent (not rounded)", () => {
  const rep = surveyReport({ ...sample(), system: { type: "ON_GRID", capacityKw: 3.725, structureRequired: "STANDARD" }, roof: { ...sample().roof, floorHeightM: 3.048 } });
  assert.equal(row(rep, "Required capacity")?.value, "3.725 kW");
  assert.equal(row(rep, "Floor height")?.value, "10 ft (3.048 m)");
});

test("people: first and last name, extra fields kept, namesakes with different mobiles kept apart", () => {
  const rep = surveyReport({
    customer: { name: "C" },
    survey: {
      siteIncharge: { firstName: "Sam", lastName: "Sample", mobile: "9800000011", id: 17, erpUserId: "E-17", joinedOn: "2020-01-01" },
      surveyTeam: [{ name: "Ravi Helper", mobile: "9800000012" }, { name: "Ravi Helper", mobile: "9800000013" }],
      salesPerson: { name: "Sunil Sales", role: "Sales", designation: "Executive" },
    },
  });
  const sam = rep.people.find((p) => p.name === "Sam Sample")!;
  assert.deepEqual([sam.mobile, sam.erpUserId, sam.roles], ["9800000011", "E-17", ["Site incharge"]]);
  assert.equal(rep.people.filter((p) => p.name === "Ravi Helper").length, 2);
  assert.deepEqual(rep.people.find((p) => p.name === "Sunil Sales")!.roles, ["Sales", "Executive", "Sales person"]);
  // what was not shown (a second id, a date) is under "other fields"
  assert.deepEqual(rep.other, { survey: { siteIncharge: { id: 17, joinedOn: "2020-01-01" } } });
});

test("media: extra file fields stay visible; a single bill link is found after an empty list", () => {
  const rep = surveyReport({
    customer: { name: "M" },
    files: [{ slot: "SKETCH", type: "SKETCH", url: "https://pverp.example.com/s.jpg", mimeType: "image/jpeg", sizeBytes: 9, takenAt: "2026-12-15T10:00:00+05:30" }],
    documents: [],
    additional: { electricityBill: "https://pverp.example.com/bill.pdf" },
  });
  const g = Object.fromEntries(rep.media.map((m) => [m.key, m.items.map((i) => i.url)]));
  assert.deepEqual(g, { drawings: ["https://pverp.example.com/s.jpg"], documents: ["https://pverp.example.com/bill.pdf"] });
  assert.deepEqual(rep.other, { files: [{ takenAt: "2026-12-15T10:00:00+05:30" }], documents: [] });
});

test("tank and staircase measured but no obstacles[] at all: still noted; address as parts", () => {
  const rep = surveyReport({
    customer: { name: "N", address: { line1: "1 Sample Road", city: "Sampletown", pin: "700001" } },
    measurements: { waterTank: "1.5 x 1.25", staircase: { heightM: 2.5, widthM: 2.9 } },
  });
  assert.equal(rep.head.address, "1 Sample Road, Sampletown, 700001");
  assert.match(rep.sections.find((s) => s.key === "measurements")!.notes[0], /^The water tank and staircase are in PVERP's measurements but not in obstacles\[\]/);
  assert.equal(rep.other, undefined);
});

test("lengths sent in metres are shown in the feet PVERP's surveyor typed, with the metres as sent", () => {
  // PVERP turns feet into metres rounded to the centimetre: 8 ft → 2.44, 1.5 → 0.46, 1.25 → 0.38, 2.5 → 0.76, 2.9 → 0.88
  for (const [m, ft] of [[2.44, 8], [0.46, 1.5], [0.38, 1.25], [0.76, 2.5], [0.88, 2.9], [243.84, 800], [45.72, 150], [3.05, 10]] as const) assert.equal(feetOf(m), ft);
  assert.equal(feetOf(3), null); // 9.84 ft: not something typed in feet, stays in metres
  assert.equal(feetOf(0), null);
  const s = sample();
  const rep = surveyReport({ ...s, additional: { ...s.additional, Measurements: { "Water tank": { heightM: 0.46, widthM: 0.38 }, Staircase: { heightM: 0.76, widthM: 0.88 } } } });
  assert.equal(row(rep, "Water tank")?.value, "1.5 ft high × 1.25 ft wide (0.46 × 0.38 m)");
  assert.equal(row(rep, "Water tank")?.flag, undefined);
  assert.equal(row(rep, "Staircase")?.value, "2.5 ft high × 2.9 ft wide (0.76 × 0.88 m)");
  assert.match(row(rep, "Staircase")!.flag!, /2\.5 ft \(= 0\.76 m\) is less than the usual 1\.8 m; 2\.5 m may have been meant/);
});
