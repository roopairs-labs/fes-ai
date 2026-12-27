// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { draftFor, dropDraft, keepDraft } from "./request-drafts";
import { initialFields, RequestServiceForm, type RequestFields } from "./request-service-form";

const company = { name: "Bay Cold Service", phone: "(415) 555-0100", source: "fes" as const, slug: "bay-cold" };
const typed: RequestFields = {
  ...initialFields({ equipment: "Walk-in cooler", zip: "94122" }, "Jo"),
  problem: "Warm box since 6am",
  urgency: "today",
};

describe("a form closed before it was sent", () => {
  test("opens again with what was typed, not with the card's own details", () => {
    const form = renderToStaticMarkup(
      <RequestServiceForm
        company={company}
        prefill={{ equipment: "Ice machine", brand: "True" }}
        defaultContactName="Alex"
        draft={typed}
        onSubmit={async () => {}}
        onCancel={() => {}}
      />,
    );
    for (const words of ['value="Walk-in cooler"', 'value="94122"', 'value="Jo"', "Warm box since 6am"])
      expect(form).toContain(words);
    expect(form).toMatch(/<input[^>]*value="today"[^>]*checked=""|<input[^>]*checked=""[^>]*value="today"/);
    for (const words of ["Ice machine", 'value="True"', 'value="Alex"']) expect(form).not.toContain(words);
  });

  test("each card keeps its own, until it is recorded or cancelled", () => {
    keepDraft("card a", typed);
    keepDraft("card a", { ...typed, brand: "True" });
    expect(draftFor("card a")).toEqual({ ...typed, brand: "True" });
    expect(draftFor("card b")).toBeUndefined();
    dropDraft("card a");
    expect(draftFor("card a")).toBeUndefined();
  });

  test("only the last 20 cards typed in are kept", () => {
    for (let card = 1; card <= 20; card++) keepDraft(`card ${card}`, typed);
    keepDraft("card 1", typed);
    keepDraft("card 21", typed);
    expect(draftFor("card 2")).toBeUndefined();
    for (const card of ["card 1", "card 3", "card 21"]) expect(draftFor(card)).toEqual(typed);
  });
});
