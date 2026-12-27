import { sharedWords } from "@whirl/backend/convex/sharing/hiddenFiles";
// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";

import { serializeAnswers } from "./questions";

test("a shared chat leaves out the file names a form writes", () => {
  const content = serializeAnswers(
    [
      { id: "place", type: "text", prompt: "Where is it?", header: "Where is it" },
      { id: "plate", type: "attachment", prompt: "Can you attach a photo of the rating plate?", header: "Rating plate" },
    ],
    [
      { id: "place", text: "On the roof (north side)" },
      { id: "plate", attachments: ["plate (2).jpg", "receipt-88.pdf"] },
    ],
  );
  const attachments = [{ id: "att_1", name: "plate (2).jpg", size: 1, type: "image/jpeg" }];

  expect(content).toContain("plate (2).jpg");
  expect(sharedWords({ role: "user", content, attachments })).toBe("Where is it: On the roof (north side)\nRating plate: (attached)");
});
