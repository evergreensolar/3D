// Survey file slots with their state and short-lived links, for the team and engineer screens.
import type { SurveyFile } from "@prisma/client";
import { storage } from "@/lib/storage";
import { expectedSlots, slotLabel, slotType, type SurveyPayload } from "./schema";

export interface SlotView {
  slot: string; label: string; type: string; required: boolean;
  state: "stored" | "downloading" | "awaiting" | "failed" | "missing";
  url: string | null; mimeType: string | null; error: string | null; by: string | null; bytes: number | null;
}

export async function slotViews(payload: SurveyPayload, files: SurveyFile[]): Promise<SlotView[]> {
  const st = storage();
  return Promise.all(expectedSlots(payload, files.map((f) => f.slot)).map(async ({ slot, required }) => {
    const f = files.find((x) => x.slot === slot);
    const state: SlotView["state"] = !f ? "missing" : f.status === "STORED" ? "stored" : f.status === "PENDING" ? "downloading" : f.status === "AWAITING" ? "awaiting" : "failed";
    return {
      slot, label: slotLabel(slot), type: f?.type ?? slotType(slot), required, state,
      url: f?.storageKey ? await st.getUrl(f.storageKey, { expiresInSec: 3600 }) : null,
      mimeType: f?.mimeType ?? null, error: f?.error ?? null, by: f?.uploadedBy ?? null, bytes: f?.storedBytes ?? null,
    };
  }));
}

/** Required slots that have no stored file. */
export const missingRequired = (v: SlotView[]) => v.filter((s) => s.required && s.state !== "stored" && s.state !== "downloading");
