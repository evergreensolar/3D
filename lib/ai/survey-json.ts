// What the AI returns for one survey ("Survey JSON"): the roof outline in metres, the obstacles with their
// heights, the north bearing and the questions for the site engineer. The same schema is used for all
// three providers. Every field is required (null where unknown) so it also works with OpenAI's strict mode.
// The prompt carries the survey form WITHOUT the customer's name, mobile or address.
import { createHash } from "node:crypto";
import { z } from "zod";
import type { SurveyPayload } from "@/lib/erp/schema";
import { OBSTACLE_KINDS, canonical } from "@/lib/erp/schema";

export const PROMPT_VERSION = "survey-json-v1";

const CONF = z.enum(["HIGH", "MEDIUM", "LOW"]);

export const surveyJsonSchema = z.object({
  roofOutline: z.array(z.object({
    label: z.string().describe("Corner label from the sketch (A, B, C …)"),
    x: z.number().describe("metres, east-west in sketch frame; first corner at 0,0"),
    z: z.number().describe("metres, north-south in sketch frame (sketch 'up' = negative z)"),
  })).describe("Roof corners in order around the roof"),
  edges: z.array(z.object({
    from: z.string(), to: z.string(),
    lengthM: z.number(),
    source: z.enum(["FORM", "SKETCH", "PHOTO_ESTIMATE"]),
    confidence: CONF,
  })),
  obstacles: z.array(z.object({
    formIndex: z.number().int().nullable().describe("Position in the form's obstacle list (1-based), null if only seen in photos"),
    kind: z.enum(OBSTACLE_KINDS),
    name: z.string(),
    x: z.number().describe("centre, metres, same frame as roofOutline"),
    z: z.number(),
    widthM: z.number(), depthM: z.number(), heightM: z.number(),
    heightSource: z.enum(["MEASURED", "MARKER_PHOTO", "READ_FROM_SKETCH", "ESTIMATED_FROM_PHOTO", "DEFAULT"]),
    confidence: CONF,
    onRoof: z.boolean(),
  })),
  northBearingDeg: z.number().describe("Clockwise angle from sketch 'up' to true north"),
  parapetHeightM: z.number().nullable(),
  usableAreaM2: z.number().nullable().describe("Roof area minus obstacles and a 0.6 m edge set-back"),
  notes: z.array(z.string()).describe("Short observations a designer should know"),
  questions: z.array(z.object({
    type: z.enum(["CONFIRM", "MEASURE", "PHOTO"]),
    text: z.string().describe("One short question for the site engineer, plain English"),
    about: z.string().describe("What it is about: an edge label, obstacle name or 'north'"),
  })).describe("Only what cannot be read from the form, sketch or photos"),
});

export type SurveyJson = z.infer<typeof surveyJsonSchema>;

/** JSON schema for providers that take one (OpenAI strict mode needs every key required, no extra keys). */
export function strictJsonSchema(): Record<string, unknown> {
  const raw = z.toJSONSchema(surveyJsonSchema, { target: "draft-7" }) as Record<string, unknown>;
  const walk = (n: unknown): unknown => {
    if (Array.isArray(n)) return n.map(walk);
    if (!n || typeof n !== "object") return n;
    const o: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(n)) {
      if (["$schema", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "format", "pattern", "minItems", "maxItems", "minLength", "maxLength"].includes(k)) continue;
      o[k] = walk(v);
    }
    if (o.type === "object" && o.properties) { o.additionalProperties = false; o.required = Object.keys(o.properties as object); }
    return o;
  };
  return walk(raw) as Record<string, unknown>;
}

/** The survey form with the customer's personal details removed. */
export function formForAi(p: SurveyPayload) {
  return {
    system: p.system,
    roof: p.roof,
    obstacles: p.obstacles.map((o, i) => ({ index: i + 1, ...o })),
    electrical: p.electrical,
    location: { lat: Math.round(p.customer.lat * 100) / 100, lng: Math.round(p.customer.lng * 100) / 100 },
  };
}

export const SYSTEM_PROMPT = `You are a solar rooftop survey assistant for an Indian EPC company. From a site engineer's survey form,
hand sketch and photos of one flat RCC roof, you produce the roof geometry a designer will use to place panels.

Rules:
- Lengths in metres, angles in degrees. Put the first corner at x=0, z=0. Sketch "up" is negative z, sketch "right" is positive x.
- Measured numbers in the form win over anything you read from the sketch; the sketch wins over photo estimates.
- Close the outline: the edges must join back to the first corner. If the form's lengths do not close, say so in notes and ask.
- Every obstacle needs a height. Use the form's height when given; else read the 1 m marker in its photo (MARKER_PHOTO);
  else estimate from the photo (ESTIMATED_FROM_PHOTO, LOW confidence) and ask a MEASURE question.
- Neighbouring buildings and trees are onRoof=false; place them where the photos and sketch show, outside the outline if so.
- Ask at most 6 questions, only for what really changes the design. Do not ask about anything the form already answers.
- Never invent a roof that is not supported by the inputs. If the inputs are unusable, return an empty outline and explain in notes.`;

export function userPrompt(p: SurveyPayload, slots: string[]): string {
  return `Survey form (JSON):\n${JSON.stringify(formForAi(p), null, 1)}\n\nImages attached, in this order: ${slots.join(", ")}.\n` +
    `OBSTACLE_n photos show the form's obstacle number n. HORIZON_* photos look outwards from the roof centre.\n` +
    `Return the Survey JSON.`;
}

/** Text appended for providers without schema-enforced output (Gemini): the shape to follow. */
export const schemaHint = () => `\n\nReply with JSON only, matching this JSON schema:\n${JSON.stringify(strictJsonSchema())}`;

export const inputHash = (p: SurveyPayload, images: { slot: string; sha: string }[]) =>
  createHash("sha256").update(PROMPT_VERSION + canonical(formForAi(p)) + canonical(images)).digest("hex");

export interface DraftCheck { ok: boolean; text: string }

/** Code checks on what came back, shown next to the draft. */
export function checkDraft(d: SurveyJson, p: SurveyPayload): DraftCheck[] {
  const out: DraftCheck[] = [];
  const pts = d.roofOutline;
  out.push({ ok: pts.length >= 3, text: pts.length >= 3 ? `Roof outline has ${pts.length} corners` : "Roof outline is missing" });
  if (pts.length >= 3) {
    let perim = 0;
    let area = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      perim += Math.hypot(b.x - a.x, b.z - a.z);
      area += a.x * b.z - b.x * a.z;
    }
    area = Math.abs(area) / 2;
    out.push({ ok: area > 4, text: `Roof area ≈ ${area.toFixed(1)} m², perimeter ≈ ${perim.toFixed(1)} m` });
    const edgeSum = d.edges.reduce((s, e) => s + e.lengthM, 0);
    if (d.edges.length) {
      const gap = Math.abs(edgeSum - perim) / Math.max(perim, 1);
      out.push({ ok: gap < 0.05, text: gap < 0.05 ? "Edges and outline agree" : `Edges add up to ${edgeSum.toFixed(1)} m but the outline is ${perim.toFixed(1)} m` });
    }
    for (const e of p.roof.edges) {
      const m = d.edges.find((x) => `${x.from}${x.to}` === e.label || `${x.from}-${x.to}` === e.label);
      if (m && Math.abs(m.lengthM - e.lengthM) > 0.15) out.push({ ok: false, text: `Edge ${e.label}: form says ${e.lengthM} m, draft has ${m.lengthM} m` });
    }
  }
  const noHeight = d.obstacles.filter((o) => !(o.heightM > 0));
  out.push({ ok: !noHeight.length, text: noHeight.length ? `${noHeight.length} obstacle(s) without a height` : "Every obstacle has a height" });
  const missing = p.obstacles.map((_, i) => i + 1).filter((n) => !d.obstacles.some((o) => o.formIndex === n));
  out.push({ ok: !missing.length, text: missing.length ? `Form obstacle(s) ${missing.join(", ")} not in the draft` : `All ${p.obstacles.length} form obstacle(s) placed` });
  const guessed = d.obstacles.filter((o) => o.heightSource === "ESTIMATED_FROM_PHOTO" || o.heightSource === "DEFAULT").length;
  if (guessed) out.push({ ok: false, text: `${guessed} obstacle height(s) estimated — check before use` });
  const nb = Math.abs(((d.northBearingDeg - p.roof.northBearingDeg + 540) % 360) - 180);
  out.push({ ok: nb <= 10, text: nb <= 10 ? `North bearing ${Math.round(d.northBearingDeg)}°` : `North bearing ${Math.round(d.northBearingDeg)}° differs from the form (${p.roof.northBearingDeg}°)` });
  return out;
}
