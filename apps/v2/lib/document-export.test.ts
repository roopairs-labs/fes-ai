// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterEach, expect, test } from "bun:test";

import { downloadCodeFile } from "./document-export";

const real = { document: globalThis.document, create: URL.createObjectURL, revoke: URL.revokeObjectURL };

afterEach(() => {
  globalThis.document = real.document;
  URL.createObjectURL = real.create;
  URL.revokeObjectURL = real.revoke;
});

/** The name a download saves under. */
function savedAs(name: string): string {
  const link = { href: "", download: "", click() {} };
  globalThis.document = { createElement: () => link } as unknown as Document;
  URL.createObjectURL = () => "blob:file";
  URL.revokeObjectURL = () => {};
  downloadCodeFile(name, "belt,30");
  return link.download;
}

test("a file is saved under the name its chat shows", () => {
  expect(savedAs("price-list.csv")).toBe("price-list.csv");
  expect(savedAs("price\u202Elist.csv")).toBe("pricelist.csv");
  expect(savedAs("قیمت\u200Cها.csv")).toBe("قیمتها.csv");
  expect(savedAs("..")).toBe("untitled.txt");
});
