// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, afterEach, beforeAll, beforeEach, expect, jest, test } from "bun:test";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useDocumentText } from "./use-document-text";

/* FES AI and the person write in the same document. Its revisions show, and
   nothing the person is typing is ever replaced by an older copy. */

let sent: string[];
let answers: { ok: () => void; fail: () => void }[];
let lost: number;
const save = (text: string) => {
  sent.push(text);
  return new Promise<void>((resolve, reject) =>
    answers.push({ ok: resolve, fail: () => reject(new Error("Server Error")) }),
  );
};
const onLost = () => {
  lost += 1;
};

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
const browser = Object.assign(new EventTarget(), { HTMLIFrameElement: class {} });
let root: Root;

const server = (content?: string, streaming = false) =>
  act(() => root.render(<Editor content={content} streaming={streaming} />));
const type = (text: string) => act(() => seen.edit(text));
const pause = () => act(() => jest.advanceTimersByTime(600));
const saved = (index: number) => act(async () => answers[index].ok());
const refused = (index: number) => act(async () => answers[index].fail());
const leave = () => act(() => browser.dispatchEvent(new Event("focusout")));
const close = () => act(() => root.unmount());

beforeAll(() => {
  jest.useFakeTimers();
  Object.assign(page, { window: browser, IS_REACT_ACT_ENVIRONMENT: true });
});
beforeEach(() => {
  [sent, answers, lost] = [[], [], 0];
  root = createRoot(container);
});
afterEach(close);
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

/* A save failed, and the document has since changed in another tab or by FES AI. */
const failThenChange = async () => {
  server("Freezer");
  type("Freezer, old note");
  pause();
  await refused(0);
  expect(seen).toMatchObject({ failed: true, outdated: false });
  server("Freezer, an hour of newer work");
  expect(seen).toMatchObject({ failed: true, outdated: true });
};

test("a failed edit never replaces a newer version by itself", async () => {
  await failThenChange();
  leave();
  type("Freezer, old note and more");
  pause();
  leave();
  close();
  expect(sent).toEqual(["Freezer, old note"]);
  expect(lost).toBe(1);
});

test("the person can keep their own text over a newer version", async () => {
  await failThenChange();
  type("Freezer, old note and more");
  act(() => seen.retry());
  expect(sent).toEqual(["Freezer, old note", "Freezer, old note and more"]);
  server("Freezer, old note and more");
  await saved(1);
  expect(seen).toMatchObject({ failed: false, outdated: false });
});

test("the person can switch to the newer version", async () => {
  await failThenChange();
  const { revision } = seen;
  act(() => seen.showNewer());
  expect(seen).toMatchObject({
    text: "Freezer, an hour of newer work",
    revision: revision + 1,
    failed: false,
    outdated: false,
  });
  leave();
  close();
  expect(sent).toEqual(["Freezer, old note"]);
  expect(lost).toBe(0);
});

test("the person's own earlier save is not a newer version", async () => {
  server("");
  type("comp");
  pause();
  type("compressor");
  server("comp");
  await saved(0);
  pause();
  await refused(1);
  expect(seen).toMatchObject({ failed: true, outdated: false });
  leave();
  expect(sent).toEqual(["comp", "compressor", "compressor"]);
});

test("typing on while a retry is on its way never replaces a newer version", async () => {
  server("Freezer");
  type("Freezer, old note");
  pause();
  await refused(0);
  leave();
  server("Freezer, an hour of newer work");
  type("Freezer, old note and more");
  pause();
  expect(sent).toEqual(["Freezer, old note", "Freezer, old note"]);
  await refused(1);
  expect(seen).toMatchObject({ failed: true, outdated: true });
});

test("the newer version can be chosen once no save is on its way", async () => {
  server("Freezer");
  type("Freezer, old note");
  pause();
  await refused(0);
  leave();
  server("Freezer, an hour of newer work");
  expect(seen).toMatchObject({ outdated: true, saving: true });
  await refused(1);
  expect(seen).toMatchObject({ outdated: true, saving: false });
});

test("a failed edit still shows when the save before it is answered later", async () => {
  server("");
  type("comp");
  pause();
  type("compressor");
  pause();
  await refused(1);
  server("comp");
  await saved(0);
  expect(seen).toMatchObject({ failed: true, outdated: false });
  server("comp, checked by FES AI");
  expect(seen).toMatchObject({ failed: true, outdated: true });
});
