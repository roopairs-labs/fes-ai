// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import type { MessageAttachment } from "@/lib/messages";
import { MessageAttachments } from "./message-attachments";

/** The words on one chip. */
const chip = (attachment: MessageAttachment) =>
  renderToStaticMarkup(<MessageAttachments attachments={[attachment]} />)
    .replace(/<[^>]+>/g, "\n")
    .split("\n")
    .filter(Boolean);

test("a file says its kind and size", () => {
  expect(chip({ id: "a", name: "manual.pdf", type: "application/pdf", size: 7_702 })).toEqual(["manual.pdf", "PDF · 7.5 KB"]);
});

test("one hidden in a shared chat says so instead", () => {
  const hidden = { size: 0, skippedReason: "Hidden in shared chats" };
  expect(chip({ id: "a", name: "Photo", type: "image/*", ...hidden })).toEqual(["Photo", "Hidden in shared chats"]);
  expect(chip({ id: "b", name: "File", type: "", ...hidden })).toEqual(["File", "Hidden in shared chats"]);
});
