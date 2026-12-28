// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";

import { buildThreadTranscript, type SharedThreadPayload } from "./thread-transcript";

const message = (
  role: "user" | "assistant",
  content: string,
  attachments: { name: string; type: string }[] = [],
): SharedThreadPayload["messages"][number] => ({
  id: content,
  role,
  content,
  createdAt: 1,
  artifacts: [],
  images: [],
  attachments: attachments.map((file, index) => ({
    ...file,
    id: `hidden-${index + 1}`,
    size: 0,
    skippedReason: "Hidden in shared chats",
  })),
});

test("the plain text says where a photo or file was sent", () => {
  const thread: SharedThreadPayload = {
    title: "Nameplate",
    messages: [
      message("user", "", [{ name: "Photo", type: "image/*" }]),
      message("assistant", "That is a Model 5."),
      message("user", "Is it still under warranty?", [{ name: "File", type: "" }]),
    ],
    documents: {},
    visualizations: {},
  };

  expect(buildThreadTranscript(thread)).toBe(
    [
      "# Nameplate",
      "## User",
      "*Photo. Hidden in shared chats.*",
      "## FES AI",
      "That is a Model 5.",
      "## User",
      "*File. Hidden in shared chats.*",
      "Is it still under warranty?\n",
    ].join("\n\n"),
  );
});

test("a document or visual without a link of its own has no address, and one with a link does", () => {
  const before = "It is a Model 5:\n\n*Photo. Hidden in shared chats.*";
  const after = "The rest is below.";
  const card = (kind: "document" | "html", refId: string, contentOffset: number, op: "create" | "edit" = "create") => ({
    kind,
    refId,
    op,
    editCount: null,
    contentOffset,
  });
  const document = { content: "Row two.", format: "markdown" as const, fileName: null, language: null };
  const visual = { content: "<p>Row two.</p>", kind: "inline" as const, runtime: "html" as const, dataLocked: false };
  const content = `${before}\n\n${after}`;
  const thread: SharedThreadPayload = {
    title: "Nameplate",
    messages: [
      {
        ...message("assistant", content),
        artifacts: [
          card("document", "d1", before.length),
          card("html", "v1", before.length),
          card("document", "d1", before.length, "edit"),
          card("html", "v1", before.length, "edit"),
          card("document", "d2", content.length),
          card("html", "v2", content.length),
        ],
      },
    ],
    documents: {
      d1: { ...document, title: "Unit card", shortId: null },
      d2: { ...document, title: "Checklist", shortId: "doc2" },
    },
    visualizations: {
      v1: { ...visual, title: "Unit board", shortId: null },
      v2: { ...visual, title: "Timer", shortId: "visual2" },
    },
  };

  expect(buildThreadTranscript(thread, { origin: "https://app.test" })).toBe(
    [
      "# Nameplate",
      "## FES AI",
      before,
      "**Document: Unit card**",
      "Row two.",
      "**Visual: Unit board**",
      '*Updated document "Unit card"*',
      '*Updated visual "Unit board"*',
      after,
      "**Document: Checklist** · [open](https://app.test/doc/doc2)",
      "Row two.",
      "**Visual: Timer** · [view](https://app.test/visual/visual2)\n",
    ].join("\n\n"),
  );
});
