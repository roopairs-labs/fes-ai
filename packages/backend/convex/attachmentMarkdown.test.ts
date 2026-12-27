/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";

import { api, internal } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const ANN = { subject: "ann", issuer: ISSUER, tokenIdentifier: `${ISSUER}|ann` };

afterEach(() => {
  vi.restoreAllMocks();
});

test("a document it can't read is logged by its format and what was wrong, not its name", async () => {
  const log = vi.spyOn(console, "warn").mockImplementation(() => {});
  const t = convexTest(schema, modules);
  streaming.register(t);
  const storageId = await t.run((ctx) => ctx.storage.store(new Blob(["not a Word document"])));
  await t.mutation(internal.uploads.ownership.recordUpload, { storageId, userId: ANN.subject });

  const read = await t
    .withIdentity(ANN)
    .action(api.attachmentMarkdown.convert, { storageId, name: "Fremont walk-in quote.docx" });

  expect(read).toEqual({ kind: "skipped", reason: "This document is damaged, so its text couldn't be read." });
  expect(log.mock.calls).toEqual([["document_not_read", { format: "docx", reason: "malformed" }]]);
});
