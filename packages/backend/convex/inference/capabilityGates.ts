/* Which capabilities need a paid plan once billing is configured. Each has
   its own switch, off unless it says "on", so configuring billing takes
   nothing away by itself. Without billing nobody is asked for a plan.

   An open capability is not a free one: the free tier's forced model and
   daily caps, message and usage balances, provider limits, workspace access
   and the rest all still apply. */

export const CAPABILITY_GATE_ENV = {
  thinking: "FES_GATE_THINKING",
  search: "FES_GATE_SEARCH",
  images: "FES_GATE_IMAGES",
  largeModels: "FES_GATE_LARGE_MODELS",
  largeUploads: "FES_GATE_LARGE_UPLOADS",
  compaction: "FES_GATE_COMPACTION",
} as const;

export type Capability = keyof typeof CAPABILITY_GATE_ENV;

/** True where the capability is for paid plans only. */
export type CapabilityGates = Record<Capability, boolean>;

type Env = Record<string, string | undefined>;

/** "on" asks for a paid plan, "off" or unset leaves it open. Anything else is
 *  a mistake: it stays open and the log names the variable. */
function isOn(env: Env, capability: Capability): boolean {
  const name = CAPABILITY_GATE_ENV[capability];
  const value = env[name]?.trim().toLowerCase();
  if (value === "on") return true;
  if (value && value !== "off") {
    console.warn("capability_gate_unknown_value", { name });
  }
  return false;
}

export function readCapabilityGates(env: Env = process.env): CapabilityGates {
  return {
    thinking: isOn(env, "thinking"),
    search: isOn(env, "search"),
    images: isOn(env, "images"),
    largeModels: isOn(env, "largeModels"),
    largeUploads: isOn(env, "largeUploads"),
    compaction: isOn(env, "compaction"),
  };
}
