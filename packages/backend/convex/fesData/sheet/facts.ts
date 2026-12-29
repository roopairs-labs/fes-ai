import type { FesDataAnswer, FesDataDated, FesDataOption, FesDataRow, FesDataSource } from "./types";
import type { Answer, Condition, Dated, Source } from "./wire";
import { ASKS_ABOUT } from "./words";

/* Turns one of the contract's answers into a card's. */

/** Only a web address is ever offered as a link. */
export function link(url: string): string | null {
  return URL.canParse(url) && /^https?:$/.test(new URL(url).protocol) ? url : null;
}

const source = ({ name, url, locator }: Source): FesDataSource => ({ name, url: link(url), locator });

const dated = <T>(fact: Dated<T>, show: (value: T) => string): FesDataDated => ({
  text: show(fact.value),
  source: source(fact.source),
  checkedAt: fact.checkedAt,
});

/** An option that stands for one value says which, so "A" can be sent back as
 *  the whole model number. What it would lead to is left out: nobody picks it
 *  before the person has said. */
function toOption({ label, when }: { label: string; when: Condition[] }): FesDataOption {
  const [only] = when;
  return when.length === 1 && only!.op === "is" ? { label, ref: `send ${only!.value}` } : { label };
}

export function answer<T>(
  fact: Answer<T>,
  show: (value: T) => string,
  ref?: (value: T) => string,
): FesDataAnswer {
  if (fact.certainty === "confirmed") {
    return { certainty: "confirmed", ...dated(fact, show), ...(ref ? { ref: ref(fact.value) } : {}) };
  }
  if (fact.certainty === "depends_on") {
    return {
      certainty: "depends_on",
      on: ASKS_ABOUT[fact.askFor],
      question: fact.question,
      field: fact.askFor,
      options: fact.options.map(toOption),
    };
  }
  return {
    certainty: "unknown",
    reason: fact.reason,
    claims: (fact.claims ?? []).map((claim) => dated(claim, show)),
  };
}

export const unknown = (reason: string): FesDataAnswer => ({ certainty: "unknown", reason, claims: [] });

/** A record's own field, which is confirmed by the record's source. */
export function fact(
  text: string,
  { source: from, checkedAt }: { source: Source; checkedAt: string },
  ref?: string,
): FesDataAnswer {
  return { certainty: "confirmed", text, source: source(from), checkedAt, ...(ref ? { ref } : {}) };
}

export const row = (label: string, value: FesDataAnswer): FesDataRow => ({ label, answer: value });
