import type {
  FesDataAnswer,
  FesDataDated,
  FesDataOption,
  FesDataRow,
  FesDataSettled,
  FesDataSource,
} from "./types";
import type { Answer, Dated, Option, Settled, Source } from "./wire";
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

function settled<T>(fact: Settled<T>, show: (value: T) => string): FesDataSettled {
  if (fact.certainty === "confirmed") return { certainty: "confirmed", ...dated(fact, show) };
  return {
    certainty: "unknown",
    reason: fact.reason,
    claims: (fact.claims ?? []).map((claim) => dated(claim, show)),
  };
}

/** An option that stands for one value says which, so "A" can be sent back as
 *  the whole model number. Its answer comes along here and buildSheet drops it
 *  wherever a later call can settle the question. */
function toOption<T>({ label, when, answer: own }: Option<T>, show: (value: T) => string): FesDataOption {
  const [only] = when;
  const ref = when.length === 1 && only!.op === "is" ? { ref: `send ${only!.value}` } : {};
  return { label, ...ref, answer: settled(own, show) };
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
      options: fact.options.map((option) => toOption(option, show)),
    };
  }
  return settled(fact, show);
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
