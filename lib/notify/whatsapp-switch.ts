// The admin's switch "Send WhatsApp messages through PVERP" (Design requests → ERP connection). It writes
// WHATSAPP_PROVIDER=pverp to the runtime config file (lib/config.ts saveConfig: outside the app folder, so it survives
// redeploys, and copied into process.env at once). Off puts back the provider that was set before (or console).
// A WHATSAPP_PROVIDER set on the host itself always wins: the switch then only says so.
import { hostEnvValue, readConfig, saveConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { canSendThrough, PIN_KEY, pverpWhatsAppClient } from "./pverp-whatsapp";

const PREV_KEY = "WHATSAPP_PROVIDER_BEFORE_PVERP";

export interface WhatsAppSwitchState {
  /** The provider in force now (console when none). */
  provider: string;
  /** WhatsApp goes through PVERP now. */
  on: boolean;
  /** WHATSAPP_PROVIDER set on the host (not by this switch): it wins, and the switch cannot change it. */
  hostForced: string | null;
  /** The connection messages go through (active, not a sandbox, base URL + PVERP's token), if any. */
  client: { id: string; name: string } | null;
  /** What "off" goes back to. */
  previous: string;
}

export async function whatsappSwitchState(): Promise<WhatsAppSwitchState> {
  const provider = process.env.WHATSAPP_PROVIDER || "console";
  const c = await pverpWhatsAppClient().catch(() => null);
  const prev = readConfig()[PREV_KEY];
  return {
    provider, on: provider === "pverp", hostForced: hostEnvValue("WHATSAPP_PROVIDER"),
    client: c ? { id: c.id, name: c.name } : null, previous: prev && prev !== "pverp" ? prev : "console",
  };
}

/** On: through `clientId` (or the oldest connection that qualifies); off: back to the provider before. */
export async function setWhatsAppViaPverp(on: boolean, clientId?: string): Promise<{ ok: true; state: WhatsAppSwitchState } | { ok: false; error: string }> {
  const host = hostEnvValue("WHATSAPP_PROVIDER");
  if (host) return { ok: false, error: `WHATSAPP_PROVIDER=${host} is set on the server itself and wins over this switch. Remove it from the host's environment to use the switch.` };
  const cur = process.env.WHATSAPP_PROVIDER || "console";
  if (on) {
    const c = clientId ? await db.erpClient.findUnique({ where: { id: clientId } }) : await pverpWhatsAppClient({ anyEligible: true });
    if (!c || !canSendThrough(c)) return { ok: false, error: "First save PVERP's base URL and API token on an active (not sandbox) connection below." };
    saveConfig({ WHATSAPP_PROVIDER: "pverp", [PIN_KEY]: c.id, ...(cur !== "pverp" ? { [PREV_KEY]: cur } : {}) });
  } else if (cur === "pverp") {
    const prev = readConfig()[PREV_KEY];
    saveConfig({ WHATSAPP_PROVIDER: prev && prev !== "pverp" ? prev : "console" });
  }
  return { ok: true, state: await whatsappSwitchState() };
}
