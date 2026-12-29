import type { FesDataAnswer, FesDataSheet } from "./types";

/* An option's own answer is kept only for a question that no input of the tool
   can take, such as the colour of a label: no call would settle it, so the
   person matches theirs to the list. Everywhere else nobody picks before the
   person has said. Offers never keep one, since a figure inside an option would
   skip the age check (freshness.ts). */
function trim(answer: FesDataAnswer, takes: (field: string) => boolean): FesDataAnswer {
  if (answer.certainty !== "depends_on" || !answer.field) return answer;
  const askable = takes(answer.field);
  return {
    ...answer,
    options: answer.options.map(({ label, ref, answer: own }) =>
      askable ? { label, ...(ref ? { ref } : {}) } : { label, answer: own },
    ),
  };
}

export function askOrList(
  body: Omit<FesDataSheet, "tool">,
  takes: (field: string) => boolean,
): Omit<FesDataSheet, "tool"> {
  return {
    ...body,
    sections: body.sections.map((section) => ({
      ...section,
      rows: section.rows.map((row) => ({ ...row, answer: trim(row.answer, takes) })),
    })),
    offers: body.offers.map((offer) => ({
      ...offer,
      price: trim(offer.price, () => true),
      availability: trim(offer.availability, () => true),
    })),
  };
}
