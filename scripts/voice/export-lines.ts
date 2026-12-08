// Prints the voice-guide lines as JSON for generate.py: npx tsx scripts/voice/export-lines.ts > lines.json
import { VOICE_SCRIPTS } from "../../modules/configurator-quote/voice/scripts";

const out: Record<string, { en: string; bn: string }> = {};
for (const [k, v] of Object.entries(VOICE_SCRIPTS)) out[k] = { en: v.sayEn ?? v.en, bn: v.sayBn ?? v.bn };
process.stdout.write(JSON.stringify(out, null, 1));
