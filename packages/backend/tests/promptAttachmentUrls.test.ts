import { expect, test } from "bun:test";

import type { Id } from "../convex/_generated/dataModel";
import { type AttachmentForPrompt, hydrateAttachmentUrls, messageContentForModel } from "../convex/inference/attachments";

/* Every URL a chat prompt carries is our storage's, so the AI SDK (which
   downloads a file part's http URL itself) and the provider never fetch an
   address a message row named. A row written before sends kept only
   storage ids may hold a client's `url` or `data`: beside a storage id the
   URL is replaced by storage's; with no storage id only inline bytes stay,
   and a file left with nothing reads as unavailable. */

const sid = (s: string) => s as Id<"_storage">;
const STORED = "https://deployment.convex.cloud/api/storage/abc";
const storage = {
  getUrl: async (id: Id<"_storage">) => (id === sid("gone") ? null : `${STORED}?id=${id}`),
  get: async () => null,
};
const pdf = { name: "manual.pdf", size: 9, type: "application/pdf" };
const image = { name: "part.png", size: 9, type: "image/png" };

function promptText(attachments: AttachmentForPrompt[]) {
  const content = messageContentForModel({ role: "user", content: "look", attachments });
  return JSON.stringify(content);
}

test("a row's url beside a storage id is replaced by storage's", async () => {
  const [a] = (await hydrateAttachmentUrls(storage, [{ ...pdf, storageId: sid("s1"), url: "http://169.254.169.254/x" }]))!;
  expect(a!.url).toBe(`${STORED}?id=s1`);
});

test("a storage id with no file left never falls back to the row's url", async () => {
  const [a] = (await hydrateAttachmentUrls(storage, [{ ...pdf, storageId: sid("gone"), url: "https://example.com/m.pdf" }]))!;
  expect(a!.url).toBeUndefined();
  expect(promptText([a!])).not.toContain("example.com");
});

test.each([
  ["a url", { url: "https://example.com/m.pdf" }],
  ["a url in data", { data: "http://10.0.0.5/m.pdf" }],
])("no storage id: %s is dropped and the file reads as unavailable", async (_label, source) => {
  for (const file of [pdf, image]) {
    const [a] = (await hydrateAttachmentUrls(storage, [{ ...file, ...source }]))!;
    expect(a!.url).toBeUndefined();
    expect(a!.data).toBeUndefined();
    const text = promptText([a!]);
    expect(text).toContain("Attachment unavailable");
    expect(text).not.toMatch(/example\.com|10\.0\.0\.5/);
  }
});

test("controls: inline bytes with no storage id still ride, as before", async () => {
  const dataUrl = "data:image/png;base64,AAAA";
  const hydrated = (await hydrateAttachmentUrls(storage, [
    { ...image, url: dataUrl },
    { ...image, data: "AAAA" },
    { ...pdf, storageId: sid("s2"), text: "hello" },
  ]))!;
  expect(hydrated[0]!.url).toBe(dataUrl);
  expect(hydrated[1]!.data).toBe("AAAA");
  expect(hydrated[2]).toMatchObject({ url: `${STORED}?id=s2`, text: "hello" });
});
