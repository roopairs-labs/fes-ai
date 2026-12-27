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
