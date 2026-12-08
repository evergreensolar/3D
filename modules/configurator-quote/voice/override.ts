// The admin changes of a voice clip as stored (rule type VOICE) and as the browser gets them.
import type { VoiceOverride } from "../ui/types";

export type { VoiceOverride };

export interface VoiceRuleData { files?: { en?: { key: string; at: string; type?: string }; bn?: { key: string; at: string; type?: string } }; caption?: { en?: string; bn?: string } }
/** What the browser gets of a VOICE rule: a version tag per uploaded file (not the storage key) and the captions. */
export function voiceOverrideOf(data: unknown): VoiceOverride {
  const d = (data ?? {}) as VoiceRuleData;
  const files: VoiceOverride["files"] = {};
  for (const l of ["en", "bn"] as const) if (d.files?.[l]?.key) files[l] = d.files[l]!.at;
  return { files, caption: d.caption ?? {} };
}

