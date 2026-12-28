import { expect, test } from "bun:test";
import { assistantHistoryEvents, messageContentForModel, toContentParts } from "../convex/inference/attachments";

const image = { name: "plate.jpg", type: "image/jpeg", size: 12, url: "https://files.example/plate" };
const file = { name: "guide.pdf", type: "application/pdf", size: 20, url: "https://files.example/guide" };

test.each([
  ["an image", "Put this in a document.", image],
  ["a named image", "Put @plate.jpg in a document.", image],
  ["a native file", "Link to the guide.", file],
  ["an extracted file", "Link to the guide.", { ...file, text: "Clean the coil." }],
])("the model reads an address without trailing punctuation for %s", (_kind, content, attachment) => {
  const parts = toContentParts(messageContentForModel({ role: "user", content, attachments: [attachment] }));
  const addressPart = parts.find((part) => part.type === "text" && part.text.includes(attachment.url));
  expect(addressPart?.type === "text" && addressPart.text.split("\n").some((line) => line.endsWith(attachment.url))).toBe(true);
});

test("an image generated on an earlier turn also has an address without trailing punctuation", () => {
  const events = assistantHistoryEvents({ attachments: [image] });
  expect(events.join("\n").split("\n").some((line) => line.endsWith(image.url))).toBe(true);
});
