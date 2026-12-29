import { answer, fact, row } from "./facts";
import type { FesDataSheet } from "./types";
import type { FindEquipmentOutput, GetEquipmentOutput, GetEquipmentPartsOutput } from "./wire";
import { equipment, fitted, known, yesNo } from "./words";

type Body = Omit<FesDataSheet, "tool">;

export function findEquipment({ identified, candidates, notes }: FindEquipmentOutput): Body {
  const which = row("This machine", answer(identified, equipment, (value) => value.id));
  const possible =
    identified.certainty === "confirmed"
      ? []
      : candidates.map((found) =>
          row("Could be", fact(`${equipment(found.equipment)}. ${found.why}`, found, found.equipment.id)),
        );
  return { heading: "Machine lookup", sections: [{ rows: [which, ...possible] }], offers: [], notes };
}

export function getEquipment(output: GetEquipmentOutput): Body {
  const record = [
    row("Availability", answer(output.status, known)),
    row("Built", answer(output.manufacturedOn, String)),
    row("Revision", answer(output.revision, String)),
    ...output.specs.map((spec) => row(spec.label, answer(spec.answer, (value) => value.text))),
    ...output.configurations.map((sold) =>
      row("Sold as", fact([sold.configuration, sold.label].filter(Boolean).join(", "), sold)),
    ),
    ...output.otherNames.map((other) => row("Also sold as", fact(other.name, other))),
  ];
  const manuals = output.documents.map(({ document, applies }) => ({
    title: document.title,
    ref: `document ${document.id}`,
    rows: [row("Covers this machine", answer(applies, yesNo))],
  }));
  return {
    heading: equipment(output.equipment),
    ref: output.equipment.id,
    sections: [{ rows: record }, ...manuals],
    offers: [],
    notes: output.notes,
  };
}

export function getEquipmentParts(output: GetEquipmentPartsOutput): Body {
  const fits = output.partFits ? [row("Fits this machine", answer(output.partFits, yesNo))] : [];
  const parts = output.parts.map(({ item, position, fit }) =>
    row([item, position].filter(Boolean).join(", "), answer(fit, fitted, (value) => value.part.id)),
  );
  return {
    heading: `Parts for ${equipment(output.equipment)}`,
    ref: output.equipment.id,
    sections: [{ rows: [...fits, ...parts] }],
    offers: [],
    notes: output.notes,
  };
}
