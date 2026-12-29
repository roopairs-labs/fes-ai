import { definition } from "../check";
import type { FesDataReply } from "../client";
import type { FesDataToolName } from "../names";
import { row, unknown } from "./facts";
import { findEquipment, getEquipment, getEquipmentParts } from "./machines";
import { getManualPage, searchManual } from "./manuals";
import { getOffers } from "./offers";
import { askOrList } from "./options";
import { getPart, getReplacements, searchParts } from "./parts";
import type { FesDataSheet } from "./types";

/* One card per answer. */

type Body = Omit<FesDataSheet, "tool">;

/* check.ts has already held each output to its tool's schema. */
const FOUND: Record<FesDataToolName, (output: never) => Body> = {
  find_equipment: findEquipment,
  get_equipment: getEquipment,
  get_equipment_parts: getEquipmentParts,
  get_part: getPart,
  search_parts: searchParts,
  get_replacements: getReplacements,
  search_manual: searchManual,
  get_manual_page: getManualPage,
  get_offers: getOffers,
};

const ASKED: Record<FesDataToolName, string> = {
  find_equipment: "Machine lookup",
  get_equipment: "Machine record",
  get_equipment_parts: "Parts for this machine",
  get_part: "Part record",
  search_parts: "Part search",
  get_replacements: "Replacements",
  search_manual: "Manual search",
  get_manual_page: "Manual page",
  get_offers: "Offers",
};

export const NOT_ON_FILE =
  "Nothing on file matches. That doesn't mean the machine or part doesn't exist, or doesn't fit.";

const NOTHING_LISTED = "Nothing is on file for this.";

export function buildSheet(
  tool: FesDataToolName,
  reply: Exclude<FesDataReply, { kind: "invalid" }>,
): FesDataSheet {
  if (reply.kind === "found") {
    const inputs = (definition(`${tool}_input`).properties ?? {}) as Record<string, unknown>;
    const body = askOrList(FOUND[tool](reply.output as never), {
      takes: (field) => field in inputs,
      lists: tool !== "get_replacements",
    });
    const empty = body.offers.length === 0 && body.sections.every((section) => section.rows.length === 0);
    return { tool, ...body, ...(empty ? { sections: [{ rows: [row("On file", unknown(NOTHING_LISTED))] }] } : {}) };
  }
  const answer =
    reply.kind === "not_found"
      ? unknown(NOT_ON_FILE)
      : {
          certainty: "depends_on" as const,
          on: "which one you mean",
          question: reply.question,
          options: reply.candidates.map(({ id, label }) => ({ label, ref: id })),
        };
  return { tool, heading: ASKED[tool], sections: [{ rows: [row("On file", answer)] }], offers: [], notes: [] };
}
