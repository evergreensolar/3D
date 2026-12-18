import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { feetOf, leafPaths, normKey, quotationHint, surveyReport, teamLookupIds, unitFlag, unitOf, withTeamNames, LIMITS, type SurveyReport } from "@/lib/erp/survey-report";
import { crossCheck, slotLabel, surveySchema } from "@/lib/erp/schema";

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
  assert.deepEqual(rep.sections.map((s) => s.key), ["customer", "system", "roof", "measurements", "earthing", "electrical", "cabling"]);
  assert.equal(row(rep, "Customer type")?.value, "Residential");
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
  // PVERP's parapet box is in mm but PVERP converts it as feet: shown in mm, with a quiet note, no warning
  assert.equal(row(rep, "Parapet height")?.value, "800 mm (0.8 m)");
  assert.equal(row(rep, "Parapet height")?.flag, undefined);
  assert.equal(row(rep, "Parapet height")?.note, "PVERP sent 243.84 m (800 read as feet); PVERP's parapet box is in mm, so shown as 800 mm");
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
  // flags: parapet wall written as "800 ft high x 150 ft wide" (free text: still flagged), obstacles missing;
  // roof.parapetHeightM is shown in mm with a note instead of a warning
  assert.ok(rep.flags.length >= 2);
  assert.ok(!rep.flags.some((f) => f.path === "roof.parapetHeightM"));
  // media in PVERP's groups and labels
  const g = Object.fromEntries(rep.media.map((m) => [m.key, m.items.map((i) => `${i.label}|${i.kind}`)]));
  assert.deepEqual(g.photos, ["Panel installation area|image", "Inverter position|image"]);
  assert.deepEqual(g.drawings, ["Back view|image"]);
  assert.deepEqual(g.documents, ["Electricity bill|image"]);
  assert.deepEqual(g.voice, ["Voice remark 1|audio"]);
  assert.deepEqual(g.videos, ["Walk-around video|video"]);
  // everything is shown above: nothing left in "other"
  assert.equal(rep.other, undefined);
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

// ------------------------------------------------------------------ PVERP's real answer (anonymised copy)

// The keys and numbers of a real PVERP site-survey answer; names, mobiles, emails and file links are invented.
const shape = () => JSON.parse(readFileSync(new URL("./fixtures/pverp-survey-shape.json", import.meta.url), "utf8")) as Record<string, unknown>;

test("PVERP's real answer: the agreed format fails only on slope, north bearing and DB-to-roof distance", () => {
  const p = surveySchema.safeParse(shape());
  assert.equal(p.success, false);
  assert.deepEqual(p.error!.issues.map((i) => i.path.join(".")).sort(), ["electrical.dbToRoofDistanceM", "roof.northBearingDeg", "roof.slopeDeg"]);
});

test("PVERP's real answer: every section and row in PVERP's report order", () => {
  const rep = surveyReport(shape());
  const sec = (k: string) => rep.sections.find((s) => s.key === k)!;
  const rowsOf = (k: string) => sec(k).rows.map((r) => `${r.label}: ${r.value}`);
  assert.deepEqual(rep.sections.map((s) => s.key), ["customer", "system", "roof", "measurements", "earthing", "electrical", "cabling"]);
  assert.equal(rep.head.name, "SAMPLE CUSTOMER");
  assert.equal(rep.head.reference, "SV-TEST-04");
  // scheduledAt "2026-12-15T00:00:00.000Z" is a date without a time: the date, not "5:30 am IST"
  assert.deepEqual(rep.survey.map((r) => `${r.label}: ${r.value}`), ["PVERP survey: SV-TEST-04", "Scheduled for: 15 Dec 2026", "Completed on: 15 Dec 2026, 11:42 am IST"]);
  assert.deepEqual(rowsOf("customer"), [
    "Customer type: Domestic",
    "Monthly electricity bill: ₹2,000",
    "Subsidy applied: No",
    "Site address (as surveyed): SAMPLETOWN, Sample District, West Bengal",
    "Request reference: ENQ-00001",
    "Request status: In progress",
    "Design requested on: 15 Dec 2026, 12:11 pm IST",
    "Note with the request: —",
    "Original request: On grid · 3.72 kW · RCC · 2 floors — 1 value differs from the survey (below)",
    "Customer address (in the request): SAMPLETOWN, Sample District, West Bengal",
  ]);
  assert.deepEqual(rowsOf("system"), ["System type: On grid", "Required capacity: 3.72 kW", "Structure required: Elevated", "Structure required (as surveyed): Man height"]);
  assert.deepEqual(rowsOf("roof"), [
    "Roof type: RCC", "Roof type (as surveyed): RCC (WITH ROOF THICKNESS)", "Number of floors: 2", "Floor height: 8 ft (2.44 m)",
    "Parapet height: 800 mm (0.8 m)", "Shadow notes: no shadow", "Roof edges: None sent", "Diagonals: None sent",
  ]);
  assert.match(row(rep, "Parapet height")!.note!, /PVERP sent 243\.84 m \(800 read as feet\)/);
  // the parapet wall's "width" is its thickness: 45.72 m is 150 (mm) read as feet
  assert.deepEqual(rowsOf("measurements"), [
    "Parapet wall: 150 mm thick (0.15 m)", "Water tank: 1.5 ft high × 1.25 ft wide (0.46 × 0.38 m)",
    "Staircase: 2.5 ft high × 2.9 ft wide (0.76 × 0.88 m)", "Obstacles: None sent (obstacles is empty)",
  ]);
  assert.equal(row(rep, "Parapet wall")!.flag, undefined);
  assert.match(row(rep, "Parapet wall")!.note!, /PVERP sent 45\.72 m \(150 read as feet\)/);
  assert.match(sec("measurements").notes[0], /water tank and staircase are in PVERP's measurements but not in obstacles\[\]/);
  assert.deepEqual(rowsOf("earthing"), ["Earthing surface: Soil", "Earthing type: Cable", "Lightning arrester: Standard"]);
  assert.deepEqual(rowsOf("electrical"), ["DISCOM: WBSEDCL", "Phase: Single"]);
  // AC cable length sent twice (electrical.acCableRunM and "AC cable length (m)"): one row; keys carry (m): no "without a unit" note
  assert.deepEqual(rowsOf("cabling"), ["AC cable length: 20 ft (6.1 m)", "DC cable length: 38 ft (11.58 m)", "AC/DC earthing cable: 34 ft (10.36 m)", "Lightning arrester earthing cable: 19 ft (5.79 m)"]);
  assert.deepEqual(sec("cabling").notes, []);
  assert.deepEqual(rep.flags.map((f) => f.path), ["additional.Staircase room.Height (m)", "obstacles"]);
});

test("PVERP's real answer: the sales person who requested is one person with name and PVERP id", () => {
  const rep = surveyReport(shape());
  assert.deepEqual(rep.people, [
    { name: "Asha Engineer", mobile: "9800000002", email: null, erpUserId: "e0000000-0000-4000-8000-000000000001", roles: ["Site engineer"] },
    { name: "Sunil Sales", mobile: null, email: null, erpUserId: "s0000000-0000-4000-8000-000000000077", roles: ["Sales person (requested by)"] },
  ]);
  // the page looks the id up in the synced team, which adds the mobile (the name stays PVERP's)
  assert.deepEqual(teamLookupIds(rep.people), ["s0000000-0000-4000-8000-000000000077"]);
  const named = withTeamNames(rep.people, new Map([["s0000000-0000-4000-8000-000000000077", { name: "Team Name", phone: "+919800000013" }]]));
  assert.deepEqual([named[1].name, named[1].mobile, named[1].mobileFromTeam, named[1].fromTeam], ["Sunil Sales", "+919800000013", true, undefined]);
  assert.equal(named[0], rep.people[0]);
  // a sales person sent as their own entry with the same id is merged with the request's
  const raw = shape();
  (raw.additional as Record<string, unknown>)["Sales person"] = { erpUserId: "s0000000-0000-4000-8000-000000000077", name: "Sunil Sales", mobile: "9800000003" };
  const two = surveyReport(raw).people.filter((p) => p.name === "Sunil Sales");
  assert.equal(two.length, 1);
  assert.deepEqual([two[0].roles, two[0].mobile], [["Sales person", "Sales person (requested by)"], "9800000003"]);
});

test("PVERP's real answer: the quotation, with the panels and inverter read from the item names", () => {
  const q = surveyReport(shape()).quotation!;
  assert.deepEqual(q.rows.map((r) => `${r.label}: ${r.value}`), ["Quotation no.: QT00000000001", "Date: 16 Dec 2026, 10:07 am IST", "Warranty: 5 years"]); // nulls left out
  assert.equal(q.hint, "Panels: 6 × 620 Wp = 3.72 kWp · Inverter: 3.6 kW");
  assert.deepEqual(q.notes, []); // 3.72 kWp = the survey's 3.72 kW
  assert.equal(q.items.length, 7);
  assert.deepEqual(q.items.map((i) => [i.category, i.quantity, i.warranty]), [
    ["DCR Solar Module", "6 Nos", null], ["On-Grid Solar Inverter", "1 Nos", null], ["Solar Module Mounting Structure", "90 KG", "12 months"],
    ["DC Solar Cable", "25 Mtr", "12 months"], ["AC Power Cable", "20 Mtr", "12 months"], ["Earthing System", "3 Nos", "12 months"], ["Miscellaneous Items", "1 SET", "12 months"],
  ]);
  assert.equal(q.items[0].specification, "620Wp N-Type TOPCon Bifacial | 132 Half-Cut Cells | 22.95% Efficiency");
  // another capacity in the survey: a neutral note
  const raw = shape();
  (raw.system as Record<string, unknown>).capacityKw = 4;
  assert.deepEqual(surveyReport(raw).quotation!.notes, ["The quotation's panels add up to 3.72 kWp; the survey's required capacity is 4 kW."]);
});

test("quotation hint: left out when a module or inverter line cannot be read with certainty", () => {
  const l = (name: string, category: string, qty: number | null, uom: string | null = "Nos") => ({ name, text: name, category, qty, uom });
  assert.equal(quotationHint([l("Module 550 Wp", "Solar Module", 8), l("Inverter 5 kW", "Inverter", 1)], 4.4).hint, "Panels: 8 × 550 Wp = 4.4 kWp · Inverter: 5 kW");
  assert.equal(quotationHint([l("Module 540/550 Wp", "Solar Module", 8), l("Inverter 5 kW", "Inverter", 1)], null).hint, "Inverter: 5 kW"); // "540/550 Wp": unsure
  assert.equal(quotationHint([l("Module 550 Wp or 545 Wp", "Solar Module", 8)], null).hint, null);
  assert.equal(quotationHint([l("Module 550 Wp", "Solar Module", 8, "KG")], null).hint, null); // not counted in pieces
  assert.equal(quotationHint([l("Module", "Solar Module", 8)], null).hint, null); // no Wp
  assert.equal(quotationHint([l("Module 550 Wp", "Solar Module", 4), l("Module 400 Wp", "Solar Module", 2), l("Inverter 3 kW", "Inverter", 2)], null).hint, "Panels: 4 × 550 Wp + 2 × 400 Wp = 3 kWp · Inverters: 2 × 3 kW = 6 kW");
  assert.equal(quotationHint([l("Module Mounting Structure 550 Wp", "Solar Module Mounting Structure", 90, "KG"), l("Inverter stand", "Inverter accessories", 1)], null).hint, null);
  assert.deepEqual(quotationHint([l("Module 550 Wp", "Solar Module", 8)], 4.4, 5).notes, ["The quotation's panels add up to 4.4 kWp; the quotation itself says 5 kW."]);
  // lines that only go with the inverter or panels are not counted as one
  assert.equal(quotationHint([l("Module 550 Wp", "Solar Module", 8), l("Inverter 5 kW", "Inverter", 1), l("ACDB for 5 kW inverter", "ACDB", 1), l("ACDB panel 1-phase", "Electrical panel", 1)], null).hint, "Panels: 8 × 550 Wp = 4.4 kWp · Inverter: 5 kW");
  // a kVA rating is not kW; a module line with the array's kWp is not one module
  assert.equal(quotationHint([l("Inverter 5 kVA", "Inverter", 1)], null).hint, null);
  assert.equal(quotationHint([l("Solar PV module 3.72 kWp (6 × 620 Wp)", "Solar Module", 1)], null).hint, null);
  assert.equal(quotationHint([l("Solar panel 540 Wp mono PERC", "Solar PV Panel", 10)], null).hint, "Panels: 10 × 540 Wp = 5.4 kWp");
  // one year of warranty, not "1 years"
  const raw = shape();
  (raw.quotation as Record<string, unknown>).warrantyYears = 1;
  assert.equal(surveyReport(raw).quotation!.rows.find((r) => r.label === "Warranty")!.value, "1 year");
});

test("PVERP's real answer: photos, drawing, videos and bill under PVERP's labels and in its order", () => {
  const rep = surveyReport(shape());
  const g = Object.fromEntries(rep.media.map((m) => [m.key, m.items.map((i) => `${i.label}|${i.kind}`)]));
  assert.deepEqual(g, {
    photos: ["Panel installation area|image", "Inverter position|image", "Main switch area / DB & meter|image", "Earthing installation|image", "Lightning arrester position|image",
      "Additional photo 1|image", "Additional photo 2|image", "Additional photo 3|image", "Additional photo 4|image"],
    drawings: ["Drawing|image"],
    videos: ["Walk-around video|video", "Video 2|video", "Video 3|video"],
    documents: ["Electricity bill|image"],
  });
  assert.equal(slotLabel("EXTRA_SITE_12"), "Additional photo 12");
  assert.equal(slotLabel("EXTRA_PANEL_INSTALLATION_AREA"), "Panel installation area");
  assert.equal(slotLabel("EXTRA_SOMETHING_ELSE"), "Extra: something else");
});

test("PVERP's real answer: nothing hidden — every leaf is in the report", () => {
  const raw = shape();
  const rep = surveyReport(raw);
  const read = (p: string) => rep.consumed.some((u) => p === u || p.startsWith(`${u}.`) || p.startsWith(`${u}[`));
  assert.deepEqual(leafPaths(raw).filter((p) => !read(p)), []);
  assert.equal(rep.other, undefined);
  // a field PVERP adds later is never lost: it goes to "other fields"
  const more = { ...raw, quotation: { ...(raw.quotation as object), discount: 500 }, request: { ...(raw.request as object), requested: { ...((raw.request as { requested: object }).requested), note: "call first" } } };
  const rep2 = surveyReport(more);
  assert.deepEqual(rep2.other, { quotation: { discount: 500 } });
  assert.ok(rep2.sections[0].rows.some((r) => r.label === "Note (in the request)" && r.value === "call first"));
});

test("cabling: the 'without a unit' note only when a length came without one", () => {
  const rep = surveyReport({ customer: { name: "U" }, electrical: { acCableRunM: 6.1 }, additional: { "DC cable length": 38 } });
  assert.deepEqual(rep.sections.find((s) => s.key === "cabling")!.notes, ["PVERP sent these lengths without a unit; PVERP's own report shows them the same way."]);
  const two = surveyReport({ customer: { name: "U" }, electrical: { acCableRunM: 6.1 }, additional: { "AC cable length (m)": 7.01 } });
  assert.deepEqual(two.sections.find((s) => s.key === "cabling")!.rows.map((r) => `${r.label}: ${r.value}`), ["AC cable length: 20 ft (6.1 m)", "AC cable length (also sent): 23 ft (7.01 m)"]);
  assert.deepEqual(two.sections.find((s) => s.key === "cabling")!.notes, []);
});

test("parapet: mm read as feet by PVERP is shown in mm; a sensible parapet in metres is left alone", async () => {
  const { parapetMm, parapetText } = await import("@/lib/erp/survey-report");
  assert.deepEqual(parapetMm(243.84), { mm: 800, m: 0.8, note: "PVERP sent 243.84 m (800 read as feet); PVERP's parapet box is in mm, so shown as 800 mm" });
  assert.equal(parapetMm(304.8)?.mm, 1000); // 1000 mm read as feet
  assert.equal(parapetMm(0.9), null); // already metres
  assert.equal(parapetMm(3.2), null); // too high, but 10.5 ft is not a whole number of mm
  assert.equal(parapetMm(914.4), null); // 3000 mm is not a parapet: left to the usual warning
  assert.equal(parapetText(243.84), "800 mm (0.8 m)");
  assert.equal(parapetText(0.91), "3 ft (0.91 m)");
  assert.equal(parapetMm(45.72, LIMITS.wallThickness)?.mm, 150);
});

test("SURVEY-GAPS.md: the corrected example for PVERP passes the agreed format and reads without warnings", () => {
  const doc = readFileSync("docs/pverp/SURVEY-GAPS.md", "utf8");
  const sec = doc.slice(doc.indexOf("## 6. Example"), doc.indexOf("## 7. Checklist"));
  const block = sec.match(/```json\n([\s\S]*?)\n```/);
  assert.ok(block, "section 6 has a json block");
  const ex = JSON.parse(block![1]);
  const parsed = surveySchema.safeParse(ex);
  assert.ok(parsed.success, JSON.stringify(parsed.success ? null : parsed.error.issues));
  assert.deepEqual(crossCheck(parsed.data!).errors, []);
  assert.equal(ex.roof.parapetHeightM, 0.8);
  assert.equal(ex.request.requestedBy.name, "Sunil Sales");
  const rep = surveyReport(ex);
  assert.equal(row(rep, "Parapet height")!.value, "0.8 m");
  assert.ok(!rep.flags.some((f) => /parapet/i.test(f.path)), JSON.stringify(rep.flags));
});
