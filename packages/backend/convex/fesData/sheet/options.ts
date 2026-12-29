import type { FesDataAnswer, FesDataSheet } from "./types";

/* An option's own answer is kept only for a question that no input of the tool
   can take, such as the colour of a label: no call would settle it, so the
   person matches theirs to the list. Everywhere else nobody picks before the
   person has said.

   Offers and replacements never keep one. A figure inside an option would skip
   the age check (freshness.ts), and an order inside one has no chain behind it
   (chain.ts). */

type Rules = {
  /** Whether a later call has an input for the reply. */
  takes: (field: string) => boolean;
  /** Whether an option's answer may be shown when none does. */
  lists: boolean;
};

function trim(answer: FesDataAnswer, { takes, lists }: Rules): FesDataAnswer {
  if (answer.certainty !== "depends_on" || !answer.field) return answer;
  const askable = takes(answer.field);
  return {
    ...answer,
    /* "other" is the contract's word for a reply no input takes. */
    ...(askable ? {} : { field: "other" }),
    options: answer.options.map(({ label, ref, answer: own }) => {
      if (askable) return ref ? { label, ref } : { label };
      return lists ? { label, answer: own } : { label };
    }),
  };
}

export function askOrList(body: Omit<FesDataSheet, "tool">, rules: Rules): Omit<FesDataSheet, "tool"> {
  const unlisted = { ...rules, lists: false };
  return {
    ...body,
    sections: body.sections.map((section) => ({
      ...section,
      rows: section.rows.map((row) => ({ ...row, answer: trim(row.answer, rules) })),
    })),
    offers: body.offers.map((offer) => ({
      ...offer,
      price: trim(offer.price, unlisted),
      availability: trim(offer.availability, unlisted),
    })),
  };
}
