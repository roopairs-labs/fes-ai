import type { FesDataToolName } from "../names";

/* What a FES Data card draws, and what the model is told is built from the
   same thing. Every fact is one of three kinds: confirmed (with its source and
   the day it was checked), depends on something (with the question to ask), or
   unknown (with why). The web app imports these types. */

export type FesDataSource = { name: string; url: string | null; locator: string | null };

export type FesDataDated = { text: string; source: FesDataSource; checkedAt: string };

/** An answer with nothing left to ask. */
export type FesDataSettled =
  | ({ certainty: "confirmed" } & FesDataDated)
  | { certainty: "unknown"; reason: string; claims: FesDataDated[] };

/** `ref` is what a later call takes, such as a machine id. The card never shows
 *  it. `answer` is there only when no later call could settle the question. */
export type FesDataOption = { label: string; ref?: string; answer?: FesDataSettled };

export type FesDataAnswer =
  | (FesDataSettled & { ref?: string })
  | {
      certainty: "depends_on";
      on: string;
      question: string;
      options: FesDataOption[];
      /** The input the reply goes back in. The card never shows it. */
      field?: string;
    };

/** `quoted`: the text is a document's own words. */
export type FesDataRow = { label: string; answer: FesDataAnswer; quoted?: boolean };

export type FesDataSection = {
  title?: string;
  ref?: string;
  rows: FesDataRow[];
  link?: { label: string; url: string };
};

/** A seller's offer. Its figures are only current before `staleAfter`, and
 *  never when it is null: see freshness.ts. */
export type FesDataOffer = {
  seller: string;
  condition: string;
  url: string | null;
  seenAt: string;
  staleAfter: string | null;
  price: FesDataAnswer;
  availability: FesDataAnswer;
};

export type FesDataSheet = {
  tool: FesDataToolName;
  heading: string;
  ref?: string;
  sections: FesDataSection[];
  offers: FesDataOffer[];
  notes: string[];
};
