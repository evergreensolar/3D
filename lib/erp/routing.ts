// Which path a survey takes, decided from the form (roof type first). Pure — see tests/erp.test.ts.
//   Tin shed                         → designer (climbing risk, slope and purlins are complex)
//   Other non-RCC (asbestos, tiles…) → designer (AI not tested on these)
//   RCC, simple                      → AI first, questions to the engineer
//   RCC + neighbour / tree / levels  → AI draft + mandatory designer review
// AI drafting is not built yet (build order step 4). Until it is, AI-eligible surveys go to the designer
// queue too, and keep `aiEligible` so they can be counted and switched over later.
import type { SurveyPayload } from "./schema";

export const AI_DRAFTING_ENABLED = false;

export interface RouteDecision {
  route: "AI" | "HUMAN";
  reason: "TIN_SHED" | "ROOF_NOT_SUPPORTED" | "RCC_SIMPLE" | "RCC_COMPLEX";
  note: string;
  aiEligible: boolean;
  mandatoryReview: boolean;
}

export function routeSurvey(p: Pick<SurveyPayload, "roof" | "obstacles">, aiEnabled = AI_DRAFTING_ENABLED): RouteDecision {
  const t = p.roof.type;
  if (t === "TIN_SHED") return { route: "HUMAN", reason: "TIN_SHED", note: "Tin shed roof — goes straight to a designer", aiEligible: false, mandatoryReview: true };
  if (t !== "RCC") return { route: "HUMAN", reason: "ROOF_NOT_SUPPORTED", note: `${t.replace(/_/g, " ").toLowerCase()} roof — goes straight to a designer`, aiEligible: false, mandatoryReview: true };
  const big = p.obstacles.filter((o) => o.kind === "NEIGHBOUR" || o.kind === "TREE");
  const complex = big.length > 0 || !!p.roof.multiLevel;
  const why = complex
    ? `RCC roof with ${[big.some((o) => o.kind === "NEIGHBOUR") && "a neighbouring building", big.some((o) => o.kind === "TREE") && "a tree", p.roof.multiLevel && "more than one level"].filter(Boolean).join(", ")} — designer review is mandatory`
    : "RCC roof, simple shape";
  return {
    route: aiEnabled ? "AI" : "HUMAN",
    reason: complex ? "RCC_COMPLEX" : "RCC_SIMPLE",
    note: aiEnabled ? why : `${why}. AI drafting is not switched on yet, so it goes to the designer queue.`,
    aiEligible: true,
    mandatoryReview: complex,
  };
}
