// PVERP's own design-request answer (request, customer, system, siteSurvey.report, siteSurvey.media) read into
// named fields for the designer's survey view. Anything missing stays null; the full JSON is still shown below it.
// Measurements are as PVERP's surveyors enter them (feet; areas in sq ft).

type O = Record<string, unknown>;
const obj = (v: unknown): O => (v && typeof v === "object" && !Array.isArray(v) ? (v as O) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" ? String(v) : null);
const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
const bool = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);
const size = (v: unknown) => { const o = obj(v); return { h: num(o.height), w: num(o.width) }; };

export interface MediaItem { label: string; url: string; kind: "image" | "video" | "audio" | "file" }
export type MediaGroup = "photos" | "drawings" | "videos" | "documents" | "audio" | "requestPhotos";

export interface PverpView {
  designId: string | null; erpSurveyId: string | null; generatedAt: string | null; filesNote: string | null;
  request: { reference: string | null; status: string | null; requestedAt: string | null; note: string | null; requestedBy: string | null };
  customer: { name: string | null; mobile: string | null; email: string | null; type: string | null; discom: string | null; monthlyBill: number | null; subsidy: boolean | null; info: string | null; site: string | null; billing: string | null };
  system: { type: string | null; kw: number | null; connection: string | null };
  survey: { reference: string | null; type: string | null; status: string | null; scheduled: string | null; completed: string | null; incharge: string | null; notes: string | null; lat: number | null; lng: number | null; place: string | null };
  report: {
    roofType: string | null; slope: number | null; floors: number | null; floorHeight: number | null; shadowFreeArea: number | null; shadowDetails: string | null; structure: string | null; remarks: string | null;
    parapet: { h: number | null; w: number | null }; tank: { h: number | null; w: number | null }; stair: { h: number | null; w: number | null };
    earthing: { surface: string | null; type: string | null; length: number | null; strip: string | null };
    la: { required: string | null; extend: string | null; cable: number | null; extra: number | null };
    cable: { ac: number | null; dc: number | null; extra: number | null };
  };
  media: Record<MediaGroup, MediaItem[]>;
}

const kindOf = (o: O, url: string): MediaItem["kind"] => {
  const c = String(o.category ?? o.mimeType ?? o.type ?? "").toLowerCase();
  if (c.includes("video") || /\.(mp4|mov|webm|m4v)(\?|$)/i.test(url)) return "video";
  if (c.includes("audio") || /\.(mp3|m4a|aac|wav|ogg)(\?|$)/i.test(url)) return "audio";
  if (c.includes("image") || c.includes("photo") || /\.(jpe?g|png|webp|gif|heic)(\?|$)/i.test(url)) return "image";
  return "file";
};

function mediaList(v: unknown, fallback: string): MediaItem[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((x, i) => {
    const o = typeof x === "string" ? { url: x } : obj(x);
    const url = [o.url, o.fileUrl, o.downloadUrl, o.link, o.src].find((u) => typeof u === "string" && /^https?:\/\//i.test(u)) as string | undefined;
    if (!url) return [];
    return [{ url, label: str(o.label) ?? str(o.name) ?? str(o.title) ?? `${fallback} ${i + 1}`, kind: kindOf(o, url) }];
  });
}

/** PVERP's layout, or null when the answer is something else. */
export function pverpView(raw: unknown): PverpView | null {
  const r = obj(raw);
  const root = obj(r.data).siteSurvey ? obj(r.data) : r;
  const ss = obj(root.siteSurvey);
  if (!Object.keys(ss).length || (!ss.report && !ss.media)) return null;
  const rep = obj(ss.report), med = obj(ss.media), req = obj(root.request), cu = obj(root.customer), sy = obj(root.system), loc = obj(ss.location);
  const addr = obj(cu.address);
  const reqBy = req.requestedBy;
  return {
    designId: str(root.designId), erpSurveyId: str(root.erpSurveyId), generatedAt: str(root.generatedAt), filesNote: str(root.filesNote),
    request: { reference: str(req.reference), status: str(req.status), requestedAt: str(req.requestedAt), note: str(req.note), requestedBy: str(reqBy) ?? str(obj(reqBy).name) },
    customer: {
      name: str(cu.name), mobile: str(cu.mobile), email: str(cu.email), type: str(cu.type), discom: str(cu.discom), monthlyBill: num(cu.monthlyBillRupees),
      subsidy: bool(cu.subsidyApplied), info: str(cu.additionalInfo), site: str(addr.site) ?? str(cu.address), billing: str(addr.billing),
    },
    system: { type: str(sy.type), kw: num(sy.requestedCapacityKw) ?? num(sy.capacityKw), connection: str(sy.customerConnection) },
    survey: {
      reference: str(ss.reference), type: str(ss.type), status: str(ss.status), scheduled: str(ss.scheduledDate), completed: str(ss.completedAt), incharge: str(ss.siteIncharge),
      notes: str(ss.notes), lat: num(loc.lat), lng: num(loc.lng), place: str(loc.text),
    },
    report: {
      roofType: str(rep.roofType), slope: num(rep.roofSlopeDegrees), floors: num(rep.numberOfFloors), floorHeight: num(rep.floorHeight), shadowFreeArea: num(rep.shadowFreeArea),
      shadowDetails: str(rep.shadowDetails), structure: str(rep.structureRequired), remarks: str(rep.remarks),
      parapet: size(rep.parapetWall), tank: size(rep.waterTank), stair: size(rep.staircase),
      earthing: { surface: str(obj(rep.earthing).surface), type: str(obj(rep.earthing).type), length: num(obj(rep.earthing).acDcEarthingLength), strip: str(obj(rep.earthing).stripMeasurement) },
      la: { required: str(obj(rep.lightningArrester).required), extend: str(obj(rep.lightningArrester).needToExtend), cable: num(obj(rep.lightningArrester).earthingCableLength), extra: num(obj(rep.lightningArrester).extraCableLength) },
      cable: { ac: num(obj(rep.cable).acLength), dc: num(obj(rep.cable).dcLength), extra: num(obj(rep.cable).extraLengthSystem) },
    },
    media: {
      photos: mediaList(med.sitePhotos, "Photo"), drawings: mediaList(med.drawings, "Drawing"), videos: mediaList(med.videos, "Video"),
      documents: mediaList(med.documents, "Document"), audio: mediaList(med.audio, "Audio"), requestPhotos: mediaList(med.requestPhotos, "Photo"),
    },
  };
}
