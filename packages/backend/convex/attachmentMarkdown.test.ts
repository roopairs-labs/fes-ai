/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";

import { api, internal } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const ANN = { subject: "ann", issuer: ISSUER, tokenIdentifier: `${ISSUER}|ann` };

/** What comes back for a file that Ann attached. */
async function convert(name: string, contents: string) {
  const t = convexTest(schema, modules);
  streaming.register(t);
  const storageId = await t.run((ctx) => ctx.storage.store(new Blob([contents])));
  await t.mutation(internal.uploads.ownership.recordUpload, { storageId, userId: ANN.subject });
  return await t.withIdentity(ANN).action(api.attachmentMarkdown.convert, { storageId, name });
}

afterEach(() => {
  vi.restoreAllMocks();
});

test("a document it can't read is logged by its format and what was wrong, not its name", async () => {
  const log = vi.spyOn(console, "warn").mockImplementation(() => {});

  const read = await convert("Fremont walk-in quote.docx", "not a Word document");

  expect(read).toEqual({ kind: "skipped", reason: "This document is damaged, so its text couldn't be read." });
  expect(log.mock.calls).toEqual([["document_not_read", { format: "docx", reason: "malformed" }]]);
});

test("a long document is cut without leaving half an emoji", async () => {
  // Rich text writes an emoji as its two halves. The cut is at 200,000 characters.
  const read = await convert("menu.rtf", String.raw`{\rtf1\ansi ${"a".repeat(199_999)}\u-10180?\u-8333? for two}`);

  const text = read.kind === "text" ? read.text : "";
  expect(text.slice(199_990)).toBe("aaaaaaaaa\n\n...[truncated - document was too long to include in full]");
});
