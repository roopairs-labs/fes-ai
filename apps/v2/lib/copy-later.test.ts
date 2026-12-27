// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { copyLater } from "./copy-later";

/* The clipboard is a stand-in. What matters is when it is asked: Safari turns
   down a copy that starts after the press that asked for it is over. */

type Item = { data: Record<string, Promise<Blob>> };
const globals = globalThis as { ClipboardItem?: unknown };
const real = { clipboard: Object.getOwnPropertyDescriptor(navigator, "clipboard"), ClipboardItem: globals.ClipboardItem };
let copied: string[] = [];
let asked = 0;

beforeEach(() => {
  copied = [];
  asked = 0;
  globals.ClipboardItem = class {
    constructor(readonly data: Record<string, Promise<Blob>>) {}
  };
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      write: async ([item]: [Item]) => {
        asked++;
        copied.push(await (await item.data["text/plain"]!).text());
      },
      writeText: async (text: string) => {
        asked++;
        copied.push(text);
      },
    },
  });
});

afterEach(() => {
  globals.ClipboardItem = real.ClipboardItem;
  if (real.clipboard) Object.defineProperty(navigator, "clipboard", real.clipboard);
  else delete (navigator as { clipboard?: unknown }).clipboard;
});

describe("copyLater", () => {
  test("asks for the clipboard at once, before the text is there", async () => {
    let finish!: (text: string) => void;
    const done = copyLater(new Promise((resolve) => (finish = resolve)));
    expect(asked).toBe(1);
    finish("https://fes.test/invite/abc");
    await done;
    expect(copied).toEqual(["https://fes.test/invite/abc"]);
  });

  test("waits for the text where a browser can't take a promise", async () => {
    globals.ClipboardItem = undefined;
    await copyLater(Promise.resolve("https://fes.test/invite/abc"));
    expect(copied).toEqual(["https://fes.test/invite/abc"]);
  });

  test("fails when the text never comes, and copies nothing", async () => {
    await expect(copyLater(Promise.reject(new Error("refused")))).rejects.toThrow("refused");
    expect(copied).toEqual([]);
  });
});
