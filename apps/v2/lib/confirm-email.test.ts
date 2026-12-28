// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterEach, beforeEach, expect, jest, test } from "bun:test";

import { sendOnceConfirmed, STILL_CONFIRMING } from "./confirm-email";

const realFetch = globalThis.fetch;
/** What our server was asked, and when. */
let asked: unknown[][];

beforeEach(() => {
  jest.useFakeTimers();
  asked = [];
  globalThis.fetch = (async (input: string, init: RequestInit) => {
    asked.push([init.method, input]);
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch;
});
afterEach(() => {
  jest.useRealTimers();
  globalThis.fetch = realFetch;
});

const refusal = (code: string) => Object.assign(new Error(code), { data: { code, message: "From our server." } });
/** Refuses this many times, then lets it through. */
const refusing = (times: number, code = "EMAIL_NOT_CONFIRMED") =>
  jest.fn(async () => {
    if (times-- > 0) throw refusal(code);
    return "sent";
  });
const pass = async (ms: number) => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
  jest.advanceTimersByTime(ms);
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

test("something that goes through asks for nothing", async () => {
  const send = refusing(0);
  expect(await sendOnceConfirmed(send)).toBe("sent");
  expect(send).toHaveBeenCalledTimes(1);
  expect(asked).toEqual([]);
});

test("any other refusal is the person's to read at once", async () => {
  const send = refusing(1, "TOO_MANY_REQUESTS");
  expect(await sendOnceConfirmed(send).catch((error) => error.data.code)).toBe("TOO_MANY_REQUESTS");
  expect(send).toHaveBeenCalledTimes(1);
  expect(asked).toEqual([]);
});

test("without an address it asks once and goes through when the address is there", async () => {
  const send = refusing(2);
  const sent = sendOnceConfirmed(send);
  await pass(1_000);
  expect(send).toHaveBeenCalledTimes(2);
  await pass(2_000);
  expect(await sent).toBe("sent");
  expect(asked).toEqual([["POST", "/api/confirm-email"]]);
});

test("when it never comes, they read what to do after seven seconds, even with our server out of reach", async () => {
  globalThis.fetch = (async () => {
    throw new TypeError("Failed to fetch");
  }) as unknown as typeof fetch;
  const send = refusing(Infinity);
  const failure = sendOnceConfirmed(send).catch((error) => error.data.message);
  await pass(1_000);
  await pass(2_000);
  await pass(4_000);
  expect(await failure).toBe(STILL_CONFIRMING);
  expect(send).toHaveBeenCalledTimes(4);
});
