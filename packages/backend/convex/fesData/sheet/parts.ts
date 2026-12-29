import { answer, fact, row } from "./facts";
import type { FesDataSection, FesDataSheet } from "./types";
import type { GetPartOutput, GetReplacementsOutput, Replacement, SearchPartsOutput } from "./wire";
import { conditions, equipment, known, part, replacement } from "./words";

type Body = Omit<FesDataSheet, "tool">;

export function getPart(output: GetPartOutput): Body {
  const record = [
    row("What it is", answer(output.description, String)),
    row("Supply", answer(output.status, known)),
    ...output.specs.map((spec) => row(spec.label, answer(spec.answer, (value) => value.text))),
    ...output.otherNumbers.map((other) =>
      row("Also numbered", fact([other.number, other.owner].filter(Boolean).join(", "), other)),
    ),
    ...output.machines.map((machine) =>
      row(
        "Fits",
        fact([equipment(machine.equipment), conditions(machine.when)].filter(Boolean).join(" "), machine, machine.equipment.id),
      ),
    ),
  ];
  const more = output.moreMachines ? ["It fits more machines than are listed here."] : [];
  return {
    heading: part(output.part),
    ref: output.part.id,
    sections: [{ rows: record }],
    offers: [],
    notes: [...output.notes, ...more],
  };
}

export function searchParts({ identified, results, notes }: SearchPartsOutput): Body {
  const which = row("This part", answer(identified, part, (value) => value.id));
  const matches: FesDataSection[] = results.map((found) => ({
    title: part(found.part),
    ref: found.part.id,
    rows: [row("Match", fact(found.why, found)), row("Supply", answer(found.status, known))],
  }));
  return { heading: "Part search", sections: [{ rows: [which] }, ...matches], offers: [], notes };
}

/** A kit says what's in it with an answer of its own. */
function kitRows(to: Replacement) {
  if (to.kind !== "kit") return [];
  const list = answer(to.contents, (items) =>
    items.map((item) => [item.quantity, item.name, item.partNumber].filter(Boolean).join(" ")).join("; "),
  );
  return [row("In the kit", list)];
}

export function getReplacements(output: GetReplacementsOutput): Body {
  const today = output.replacement;
  const summary = [
    row("Supply", answer(output.status, known)),
    row("Order today", answer(today, replacement)),
    ...(today.certainty === "confirmed" ? kitRows(today.value) : []),
    ...output.chain.map((step) =>
      row(`After ${step.from.partNumber}`, fact(replacement(step.to), step)),
    ),
    ...output.replaces.map((old) =>
      row(
        "Replaces",
        fact([part(old.from), conditions(old.when), replacement(old.to)].filter(Boolean).join(". "), old),
      ),
    ),
  ];
  return {
    heading: `Replacing ${part(output.part)}`,
    ref: output.part.id,
    sections: [{ rows: summary }],
    offers: [],
    notes: output.notes,
  };
}
