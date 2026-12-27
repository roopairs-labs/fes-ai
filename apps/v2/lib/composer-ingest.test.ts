// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterEach, expect, test } from "bun:test";

import { addDocumentSelection, quoted, registerQuoteInsert } from "./composer-ingest";

afterEach(() => registerQuoteInsert(null));

test.each([
  ["a new line", "\n"],
  ["a carriage return", "\r"],
  ["both", "\r\n"],
  ["U+2028", "\u2028"],
  ["U+2029", "\u2029"],
])("a quote is marked again after %s", (_name: string, lineBreak: string) => {
  expect(quoted(`Clean the condenser.${lineBreak}Check the fan.`)).toBe("> Clean the condenser.\n> Check the fan.");
});

test("a document selection names the document and quotes every line", () => {
  let inserted = "";
  registerQuoteInsert((quote) => {
    inserted = quote;
    return true;
  });

  addDocumentSelection({ documentId: "k17abc", title: "Ice machine care", selectedText: "Clean it weekly.\n\nUse nickel-safe cleaner.\n" });

  expect(inserted).toBe(
    'Selection from the document "Ice machine care" (document id: k17abc):\n\n> Clean it weekly.\n> \n> Use nickel-safe cleaner.\n\n',
  );
});
