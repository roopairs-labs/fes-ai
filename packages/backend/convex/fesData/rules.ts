import { CONTRACT } from "./check";
import type { GetOffersOutput, GetReplacementsOutput, Replacement } from "./sheet/wire";

/* The contract's rules that a JSON Schema can't hold. An answer that breaks one
   is refused like any other unknown shape. */

const DAY_MS = 86_400_000;

/** A current offer goes stale after the answer was made, and within the
 *  contract's days of being seen. */
function offers({ asOf, offers: found }: GetOffersOutput & { asOf: string }): string | null {
  const late = found.some((offer) => {
    if (offer.freshness !== "current") return false;
    const staleAfter = Date.parse(offer.staleAfter);
    const latest = Date.parse(offer.seenAt) + CONTRACT.limits.offerCurrentDays * DAY_MS;
    return !(staleAfter > Date.parse(asOf) && staleAfter <= latest);
  });
  return late ? "offers: a staleAfter outside the contract's days" : null;
}

function ordered(to: Replacement): string[] {
  if (to.kind === "none") return [];
  return to.kind === "set" ? to.parts.map((item) => item.part.id) : [to.part.id];
}

/** A confirmed replacement orders nothing its own chain doesn't lead to, and a
 *  set lists each part once. */
function replacements({ replacement, chain }: GetReplacementsOutput): string | null {
  if (replacement.certainty !== "confirmed") return null;
  const parts = ordered(replacement.value);
  if (new Set(parts).size !== parts.length) return "replacement: a part listed twice";
  if (chain.length === 0) return null;
  const reached = new Set(chain.flatMap((step) => ordered(step.to)));
  return parts.every((id) => reached.has(id)) ? null : "replacement: a part its chain doesn't lead to";
}

/** Null when `output`, already held to its schema, keeps the rules. */
export function brokenRule(tool: string, output: unknown): string | null {
  if (tool === "get_offers") return offers(output as GetOffersOutput & { asOf: string });
  if (tool === "get_replacements") return replacements(output as GetReplacementsOutput);
  return null;
}
