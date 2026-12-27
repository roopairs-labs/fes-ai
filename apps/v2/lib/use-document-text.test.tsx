// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, afterEach, beforeAll, beforeEach, expect, jest, test } from "bun:test";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useDocumentText } from "./use-document-text";

/* FES AI and the person write in the same document. Its revisions show, and
   nothing the person is typing is ever replaced by an older copy. */

let answers: (() => void)[];
const save = () => new Promise<void>((resolve) => answers.push(resolve));
const onLost = () => {};

let seen: ReturnType<typeof useDocumentText>;
function Editor({ content, streaming }: { content?: string; streaming: boolean }) {
  const body = useDocumentText({ content, streaming, save, onLost });
  useEffect(() => {
    seen = body;
  });
  return null;
}

/* Nothing here draws, so React only needs somewhere to hang its root. */
const container = { nodeType: 1, tagName: "DIV", ownerDocument: null, addEventListener: () => {} } as unknown as HTMLElement;
const page = globalThis as { window?: unknown; IS_REACT_ACT_ENVIRONMENT?: boolean };
const realPage = { window: page.window, IS_REACT_ACT_ENVIRONMENT: page.IS_REACT_ACT_ENVIRONMENT };
let root: Root;

const server = (content?: string, streaming = false) =>
  act(() => root.render(<Editor content={content} streaming={streaming} />));
const type = (text: string) => act(() => seen.edit(text));
const pause = () => act(() => jest.advanceTimersByTime(600));
const saved = (index: number) => act(async () => answers[index]());

beforeAll(() => {
  jest.useFakeTimers();
  Object.assign(page, {
    window: Object.assign(new EventTarget(), { HTMLIFrameElement: class {} }),
    IS_REACT_ACT_ENVIRONMENT: true,
  });
});
beforeEach(() => {
  answers = [];
  root = createRoot(container);
});
afterEach(() => act(() => root.unmount()));
afterAll(() => {
  jest.useRealTimers();
  Object.assign(page, realPage);
});

test("shows the document as it is written, then flashes only later revisions", () => {
  server(undefined);
  expect(seen.text).toBeNull();
  server("One", true);
  server("One two", true);
  server("One two three");
  expect(seen).toMatchObject({ text: "One two three", highlightEdits: false });
  server("One two four");
  expect(seen).toMatchObject({ text: "One two four", highlightEdits: true });
});

test("letters typed while a save is on its way are not taken back", async () => {
  server("");
  type("comp");
  pause();
  type("compressor");
  server("comp");
  await saved(0);
  expect(seen.text).toBe("");
  pause();
  server("compressor");
  await saved(1);
  expect(seen.text).toBe("");
});

test("a revision shows once the person's own edit is saved", async () => {
  server("Freezer");
  type("Freezer fine");
  pause();
  server("Freezer fine");
  await saved(0);
  server("Freezer broken");
  expect(seen.text).toBe("Freezer broken");
  server("Freezer fine");
  expect(seen.text).toBe("Freezer fine");
});

test("a revision that undoes the person's edit shows too", async () => {
  server("Freezer");
  type("Freezer fine");
  pause();
  server("Freezer fine");
  await saved(0);
  const { revision } = seen;
  server("Freezer");
  expect(seen).toMatchObject({ text: "Freezer", revision: revision + 1 });
});

test("a revision that lands together with the person's save still shows", async () => {
  server("Freezer");
  type("Freezer fine");
  pause();
  server("Freezer fine, checked by FES AI");
  expect(seen.text).toBe("Freezer");
  await saved(0);
  expect(seen.text).toBe("Freezer fine, checked by FES AI");
});
