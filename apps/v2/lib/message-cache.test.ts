// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeEach, expect, test } from "bun:test";

import {
  clearThreadMessageCache,
  readThreadMessageCache,
  writeThreadMessageCache,
} from "./message-cache";
import type { ChatMessage } from "./messages";

const INDEX = "thread-messages:index";
const said = (content: string): ChatMessage[] => [{ id: "1", role: "user", content, createdAt: 1 }];

let saved: Map<string, string>;
let writes: number;
const localStorage = {
  getItem: (key: string) => saved.get(key) ?? null,
  setItem: (key: string, value: string) => {
    writes += 1;
    saved.set(key, value);
  },
  removeItem: (key: string) => {
    writes += 1;
    saved.delete(key);
  },
};

const page = globalThis as { window?: unknown };
const realWindow = page.window;
page.window = { localStorage };
afterAll(() => {
  page.window = realWindow;
});

beforeEach(() => {
  saved = new Map();
  writeThreadMessageCache("locked", said("The alarm code is 4417"));
  writeThreadMessageCache("open", said("Clean the coil"));
  writes = 0;
});

test("a locked chat's messages go, and another chat keeps its own", () => {
  clearThreadMessageCache("locked");
  expect(readThreadMessageCache("locked")).toBeNull();
  expect(JSON.stringify([...saved])).not.toContain("4417");
  expect(saved.get(INDEX)).toBe('["open"]');
  expect(readThreadMessageCache("open")?.[0].content).toBe("Clean the coil");
});

test("a locked chat's messages go even when the list of saved chats misses it", () => {
  saved.set(INDEX, '["open"]');
  clearThreadMessageCache("locked");
  expect(readThreadMessageCache("locked")).toBeNull();
});

test("a chat with nothing saved costs no writes", () => {
  clearThreadMessageCache("never opened");
  expect(writes).toBe(0);
});

test("a browser that blocks storage stays quiet", () => {
  const blocked = () => {
    throw new Error("The operation is insecure.");
  };
  page.window = { localStorage: { getItem: blocked, setItem: blocked, removeItem: blocked } };
  expect(() => clearThreadMessageCache("locked")).not.toThrow();
  page.window = { localStorage };
});
