import { brokenChain } from "./chain";
import { CONTRACT } from "./check";
import { deadEnd } from "./questions";
import type { GetOffersOutput, GetReplacementsOutput } from "./sheet/wire";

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

/** Null when `output`, already held to its schema, keeps the rules. */
export function brokenRule(tool: string, output: unknown): string | null {
  const stuck = deadEnd(tool, output);
  if (stuck) return stuck;
  if (tool === "get_offers") return offers(output as GetOffersOutput & { asOf: string });
  if (tool === "get_replacements") return brokenChain(output as GetReplacementsOutput);
  return null;
}
