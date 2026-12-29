// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, afterEach, beforeAll, beforeEach, expect, jest, test } from "bun:test";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { SaveDocument } from "./document-sync";
import { forgetDocuments, hasUnsavedText } from "./unsaved-documents";
import { useDocumentText } from "./use-document-text";

/* FES AI and the person write in the same document, and what both write
   stays. Typing saves by itself, leaving never drops the last edit, and a save
   that fails is said out loud and can be sent again. */

type Edit = Parameters<SaveDocument>[0];
type Answer = Awaited<ReturnType<SaveDocument>>;

let edits: Edit[];
let answers: { ok: (answer: Answer) => void; fail: () => void }[];
let lost: number;
let keptAfterClosing: number;
const save: SaveDocument = (edit) => {
  edits.push(edit);
  return new Promise((resolve, reject) =>
    answers.push({ ok: resolve, fail: () => reject(new Error("Server Error")) }),
  );
};
const sent = () => edits.map(({ content }) => content);
const onUnsaved = () => {
  lost += 1;
};
const onBothKept = () => {
  keptAfterClosing += 1;
};

let seen: ReturnType<typeof useDocumentText>;
let version: number;
let documentId = "document 0";
type Props = { content?: string; streaming: boolean };
function Panel({ content, streaming }: Props) {
  const copy = content === undefined ? undefined : { text: content, version };
  const body = useDocumentText({ documentId, copy, streaming, save, onUnsaved, onBothKept });
  useEffect(() => {
    seen = body;
  });
  return null;
}

/** What the editor says. It writes bullets with a dash, whatever it is given. */
let shown: string;
const normalize = (text: string) => text.replaceAll("* ", "- ");
let isComposing: boolean;
const surface = {
  isCode: false,
  normalize,
  isComposing: () => isComposing,
  replace: (text: string) => (shown = normalize(text)),
};

/* Nothing here draws, so React only needs somewhere to hang its root. */
const container = { nodeType: 1, tagName: "DIV", ownerDocument: null, addEventListener: () => {} } as unknown as HTMLElement;
const page = globalThis as { window?: unknown; IS_REACT_ACT_ENVIRONMENT?: boolean };
const realPage = { window: page.window, IS_REACT_ACT_ENVIRONMENT: page.IS_REACT_ACT_ENVIRONMENT };
const browser = Object.assign(new EventTarget(), { HTMLIFrameElement: class {} });
let root: Root;

const server = (content?: string, streaming = false) => {
  version += 1;
  act(() => root.render(<Panel content={content} streaming={streaming} />));
};
const open = (content: string) => {
  server(content);
  act(() => seen.connect(surface));
};
const type = (text: string) => {
  shown = text;
  act(() => seen.edit(text));
};
const wait = (ms: number) => act(() => jest.advanceTimersByTime(ms));
const pause = () => wait(600);
const saved = (index: number, answer: Partial<Answer> = {}) => {
  version += 1;
  return act(async () => answers[index].ok({ version, merged: null, bothKept: false, ...answer }));
};
const refused = (index: number) => act(async () => answers[index].fail());
const leave = (how: string) => act(() => browser.dispatchEvent(new Event(how)));
const close = () => act(() => root.unmount());
const openAgain = (content: string) => {
  root = createRoot(container);
  open(content);
};

beforeAll(() => {
  jest.useFakeTimers();
  Object.assign(page, { window: browser, IS_REACT_ACT_ENVIRONMENT: true });
});
beforeEach(() => {
  [edits, answers, lost, keptAfterClosing, version, shown, isComposing] = [[], [], 0, 0, 0, "", false];
  documentId = `document ${Number(documentId.split(" ")[1]) + 1}`;
  root = createRoot(container);
});
afterEach(() => {
  close();
  forgetDocuments();
});
afterAll(() => {
  jest.useRealTimers();
  Object.assign(page, realPage);
});

test("shows the document as it is written, then its later revisions", () => {
  server(undefined);
  expect(seen.text).toBeNull();
  server("One", true);
  act(() => seen.connect(surface));
  server("One two", true);
  expect(seen.text).toBe("One two");
  server("One two three");
  expect(shown).toBe("One two three");
  server("One two four");
  expect(shown).toBe("One two four");
  expect(edits).toEqual([]);
});

test("saves once, a moment after the last key", () => {
  open("");
  type("a");
  type("ab");
  expect(sent()).toEqual([]);
  pause();
  expect(sent()).toEqual(["ab"]);
});

test("someone who never stops typing is saved every few seconds", async () => {
  open("");
  for (let key = 1; key <= 20; key += 1) {
    type("a".repeat(key));
    wait(200);
  }
  expect(edits).toHaveLength(1);
});

test("says which copy an edit was made to, and how the editor writes it", async () => {
  open("* Eggs");
  type("- Eggs and tea");
  pause();
  expect(edits[0]).toEqual({ content: "- Eggs and tea", base: "* Eggs", shownBase: "- Eggs" });
  await saved(0);
  type("- Eggs and tea, green");
  pause();
  expect(edits[1]).toEqual({ content: "- Eggs and tea, green", base: "- Eggs and tea" });
});

test("letters typed while a save is on its way are not taken back", async () => {
  open("");
  type("comp");
  pause();
  type("compressor");
  server("comp");
  expect(shown).toBe("compressor");
  await saved(0);
  expect(shown).toBe("compressor");
  pause();
  expect(sent()).toEqual(["comp", "compressor"]);
});

test("one save is on its way at a time, and the next follows it", async () => {
  open("");
  type("comp");
  pause();
  type("compressor");
  pause();
  expect(sent()).toEqual(["comp"]);
  await saved(0);
  expect(sent()).toEqual(["comp", "compressor"]);
});

test("a revision shows once the person's own edit is saved", async () => {
  open("Freezer");
  type("Freezer fine");
  pause();
  server("Freezer fine");
  await saved(0);
  server("Freezer broken");
  expect(shown).toBe("Freezer broken");
  server("Freezer fine");
  expect(shown).toBe("Freezer fine");
});

test("a revision that undoes the person's edit shows too", async () => {
  open("Freezer");
  type("Freezer fine");
  pause();
  server("Freezer fine");
  await saved(0);
  server("Freezer");
  expect(shown).toBe("Freezer");
});

test("a revision that comes in while someone types goes in around it", () => {
  open("Milk: 6. Tea: 2.");
  type("Milk: 6. Tea: 2. Green");
  server("Milk: 8. Tea: 2.");
  expect(shown).toBe("Milk: 8. Tea: 2. Green");
  pause();
  expect(edits).toEqual([{ content: "Milk: 8. Tea: 2. Green", base: "Milk: 8. Tea: 2." }]);
});

test("a revision the server put together with the person's save shows, with what they typed since", async () => {
  open("Milk: 6. Tea: 2.");
  type("Milk: 6. Tea: 2. Green");
  pause();
  type("Milk: 6. Tea: 2. Green, loose");
  server("Milk: 8. Tea: 2.");
  await saved(0, { merged: "Milk: 8. Tea: 2. Green" });
  expect(shown).toBe("Milk: 8. Tea: 2. Green, loose");
  expect(seen.bothKept).toBe(false);
});

test("a copy from before the last save is never shown", async () => {
  open("Freezer");
  type("Freezer fine");
  pause();
  await saved(0);
  version -= 2;
  server("Freezer");
  expect(shown).toBe("Freezer fine");
});

test("the same words changed twice at once are both kept, and it says so", async () => {
  open("Milk: 6");
  type("Milk: 7");
  server("Milk: 8");
  expect(shown).toBe("Milk: 8\n\nMilk: 7");
  expect(seen.bothKept).toBe(true);
  act(() => seen.dismissBothKept());
  expect(seen.bothKept).toBe(false);
  pause();
  await saved(0, { merged: "Milk: 9\n\nMilk: 8\n\nMilk: 7", bothKept: true });
  expect(seen.bothKept).toBe(true);
});

test("nothing changes while a letter is being put together", () => {
  open("Milk: 6. Tea");
  isComposing = true;
  type("Milk: 6. Tea´");
  server("Milk: 8. Tea");
  pause();
  expect(shown).toBe("Milk: 6. Tea´");
  /* It was sent with the copy it was made to. */
  expect(edits).toEqual([{ content: "Milk: 6. Tea´", base: "Milk: 6. Tea" }]);
});

test("a revision goes in once the letter is finished", () => {
  open("Milk: 6. Tea");
  isComposing = true;
  type("Milk: 6. Teá");
  server("Milk: 8. Tea");
  isComposing = false;
  wait(100);
  expect(shown).toBe("Milk: 8. Teá");
});

test("a failed save shows until it goes through", async () => {
  open("");
  type("a");
  pause();
  await refused(0);
  expect(seen.failed).toBe(true);
  act(() => seen.retry());
  await saved(1);
  expect(sent()).toEqual(["a", "a"]);
  expect(seen.failed).toBe(false);
});

test("after Try again it says so until the server has it", async () => {
  open("");
  type("a");
  pause();
  await refused(0);
  act(() => seen.retry());
  expect(seen).toMatchObject({ failed: true, retrying: true });
  await refused(1);
  expect(seen).toMatchObject({ failed: true, retrying: false });
  act(() => seen.retry());
  await saved(2);
  expect(seen).toMatchObject({ failed: false, retrying: false });
});

test("Try again has nothing to send once what was typed is taken back", async () => {
  open("");
  type("a");
  pause();
  await refused(0);
  type("");
  act(() => seen.retry());
  expect(sent()).toEqual(["a"]);
  expect(seen).toMatchObject({ failed: false, retrying: false });
});

test("the page holds unsaved text from the first key until the server has it", async () => {
  open("Freezer");
  expect(hasUnsavedText()).toBe(false);
  type("Freezer, belt ordered");
  expect(hasUnsavedText()).toBe(true);
  pause();
  expect(hasUnsavedText()).toBe(true);
  await refused(0);
  expect(hasUnsavedText()).toBe(true);
  close();
  await refused(1);
  expect(hasUnsavedText()).toBe(true);
  openAgain("Freezer");
  pause();
  await saved(2);
  expect(hasUnsavedText()).toBe(false);
});

test("the next person on the page has nothing unsaved of the last one", () => {
  open("");
  type("a");
  forgetDocuments();
  expect(hasUnsavedText()).toBe(false);
});

test("a failed edit and a newer version are put together", async () => {
  open("Freezer");
  type("Freezer, old note");
  pause();
  await refused(0);
  server("Newer work. Freezer");
  expect(shown).toBe("Newer work. Freezer, old note");
  expect(seen.failed).toBe(true);
  leave("focusout");
  expect(edits[1]).toEqual({ content: "Newer work. Freezer, old note", base: "Newer work. Freezer" });
  await saved(1);
  expect(seen.failed).toBe(false);
});

test("closing right after typing still saves", () => {
  open("");
  type("last words");
  close();
  expect(sent()).toEqual(["last words"]);
});

test.each(["focusout", "beforeunload", "pagehide"])("leaving right after typing still saves, once (%s)", (how: string) => {
  open("");
  type("last words");
  leave(how);
  leave("pagehide");
  expect(sent()).toEqual(["last words"]);
});

test("closing sends nothing twice", () => {
  open("");
  type("a");
  pause();
  close();
  expect(sent()).toEqual(["a"]);
});

test("words typed after a save that's still on its way are sent when the page goes", () => {
  open("");
  type("a");
  pause();
  type("ab");
  leave("pagehide");
  expect(edits[1]).toEqual({ content: "ab", base: "a" });
});

test("words typed after a save that's still on its way follow it when only the document closes", async () => {
  open("");
  type("a");
  pause();
  type("ab");
  close();
  expect(sent()).toEqual(["a"]);
  await saved(0, { merged: "FES AI. a" });
  expect(edits[1]).toEqual({ content: "ab", base: "a" });
  await saved(1, { bothKept: true });
  expect(keptAfterClosing).toBe(1);
});

test("typing and taking it back sends nothing", () => {
  open("old");
  type("oops");
  type("old");
  pause();
  expect(sent()).toEqual([]);
});

test("a letter taken back on a slow connection is saved too", async () => {
  open("");
  type("a");
  pause();
  type("ab");
  type("");
  await saved(0);
  pause();
  expect(sent()).toEqual(["a", ""]);
});

test("closing with a failed save tries once more, then says it isn't saved", async () => {
  open("");
  type("a");
  pause();
  await refused(0);
  close();
  expect(sent()).toEqual(["a", "a"]);
  expect(lost).toBe(0);
  await refused(1);
  expect(lost).toBe(1);
});

test("what couldn't be saved is there when the document opens again, and is saved then", async () => {
  open("Freezer");
  type("Freezer, belt ordered");
  close();
  await refused(0);
  openAgain("Freezer");
  expect(shown).toBe("Freezer, belt ordered");
  pause();
  expect(edits[1]).toEqual({ content: "Freezer, belt ordered", base: "Freezer" });
  await saved(1);
  expect(seen.failed).toBe(false);
});

test("it goes in around what changed while the document was closed", async () => {
  open("Milk: 6. Tea: 2.");
  type("Milk: 6. Tea: 2. Green");
  close();
  await refused(0);
  openAgain("Milk: 8. Tea: 2.");
  expect(shown).toBe("Milk: 8. Tea: 2. Green");
});

test("it stays through any number of failures, and then says so again", async () => {
  open("");
  type("a");
  for (let time = 0; time < 3; time += 1) {
    close();
    await refused(time);
    openAgain("");
    expect(shown).toBe("a");
  }
  pause();
  await refused(3);
  expect(seen.failed).toBe(true);
  expect(lost).toBe(3);
});

test("a save still on its way when the document opens again is not sent twice", async () => {
  open("");
  type("a");
  close();
  openAgain("");
  expect(shown).toBe("a");
  pause();
  expect(sent()).toEqual(["a"]);
  await saved(0);
  pause();
  expect(sent()).toEqual(["a"]);
});

test("a document that was saved opens with the server's copy", async () => {
  open("");
  type("a");
  close();
  await saved(0);
  openAgain("Newer");
  expect(shown).toBe("Newer");
  pause();
  expect(sent()).toEqual(["a"]);
});

/** The window narrows: the panel is drawn anew, before the old one is gone. */
const drawnAgain = (content: string) => {
  act(() => root.render(<Panel key="narrow" content={content} streaming={false} />));
  act(() => seen.connect(surface));
};

test("a panel that is drawn again still has the text", () => {
  open("Freezer");
  drawnAgain("Freezer");
  expect(seen.text).toBe("Freezer");
  expect(shown).toBe("Freezer");
  expect(edits).toEqual([]);
});

test("what couldn't be saved stays when the panel is drawn again", async () => {
  open("Freezer");
  type("Freezer, belt ordered");
  pause();
  await refused(0);
  drawnAgain("Freezer");
  expect(shown).toBe("Freezer, belt ordered");
  await refused(1);
  expect(seen.failed).toBe(true);
  expect(lost).toBe(0);
  act(() => seen.retry());
  await saved(2);
  expect(seen.failed).toBe(false);
});

