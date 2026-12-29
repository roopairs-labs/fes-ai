/* The FES Data tools a chat gets, and the phase kind their cards are saved as.
   Kept free of zod and of the contract file so validators.ts and the web app
   can import it cheaply. The contract also has company tools. A chat keeps the
   FES Directory ones it already has (convex/fes), which share their names. */

export const FES_DATA_PHASE_KIND = "fes_data" as const;

export const FES_DATA_TOOL_NAMES = [
  "find_equipment",
  "get_equipment",
  "get_equipment_parts",
  "get_part",
  "search_parts",
  "get_replacements",
  "search_manual",
  "get_manual_page",
  "get_offers",
] as const;

export type FesDataToolName = (typeof FES_DATA_TOOL_NAMES)[number];

export function isFesDataToolName(name: string): name is FesDataToolName {
  return (FES_DATA_TOOL_NAMES as readonly string[]).includes(name);
}
