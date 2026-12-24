// @ts-expect-error Bun's test module isn't part of the client tsconfig.
import { expect, test } from "bun:test";
import { markReceipt, unconfirmed } from "./receipt-journal";

const a = "workspace:person1";
const first = "po_1234567890ab";
const second = "po_1234567890ac";

function storage() {
  const values = new Map<string, string>();
  const store = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  } as Storage;
  return { values, store };
}

test("a reload retains only opaque keys, isolated by owner and team", () => {
  const { store, values } = storage();
  markReceipt(a, first, true, store);
  markReceipt(a, first, true, store);
  markReceipt(a, "an address or a product URL", true, store);
  expect([...values.values()]).toEqual([JSON.stringify([first])]);
  expect(unconfirmed("workspace:person2", store)).toEqual([]);
  expect(unconfirmed("elsewhere:person1", store)).toEqual([]);
  expect(unconfirmed(a, store)).toEqual([first]);
});

test("acknowledging overlapping sends out of order forgets only that receipt", () => {
  const { store, values } = storage();
  markReceipt(a, first, true, store);
  markReceipt(a, second, true, store);
  markReceipt(a, first, false, store);
  expect(unconfirmed(a, store)).toEqual([second]);
  markReceipt(a, second, false, store);
  expect(values.size).toBe(0);
});

test("a denied or malformed store can't create a request or break the form", () => {
  const { store } = storage();
  store.getItem = () => "broken";
  expect(unconfirmed(a, store)).toEqual([]);
  store.getItem = () => JSON.stringify([{}, "bad", first, 12]);
  expect(unconfirmed(a, store)).toEqual([first]);
  store.getItem = store.setItem = () => { throw new Error("blocked"); };
  expect(() => markReceipt(a, first, true, store)).not.toThrow();
  expect(unconfirmed(a, store)).toEqual([]);
  expect(unconfirmed(a, null)).toEqual([]);
});
