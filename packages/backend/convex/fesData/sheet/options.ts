import type { FesDataAnswer, FesDataSheet } from "./types";

/* An option's own answer is listed only for a question that no input of the
   tool can take, such as the colour of a label: no call would settle it, so the
   person is told what each choice would mean. Where a call can, nobody picks
   before the person has said. */
function trim(answer: FesDataAnswer, takes: (field: string) => boolean): FesDataAnswer {
  if (answer.certainty !== "depends_on" || !answer.field) return answer;
  const askable = takes(answer.field);
  return {
    ...answer,
    options: answer.options.map(({ label, ref, answer: own }) => {
      if (!askable) return { label, answer: own };
      return ref ? { label, ref } : { label };
    }),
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
    /* A figure in an option is read under its offer's day, like any other. */
    offers: body.offers.map((offer) => ({
      ...offer,
      price: trim(offer.price, takes),
      availability: trim(offer.availability, takes),
    })),
  };
}
