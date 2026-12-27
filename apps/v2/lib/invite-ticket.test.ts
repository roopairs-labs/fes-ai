// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterEach, expect, test } from "bun:test";

import { requestInviteTicket } from "./invite-ticket";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Stands in for our server, and keeps what it was asked. */
function answer(reply: () => Response | Promise<Response>) {
  const asked: Request[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    asked.push(new Request(new URL(url, "https://fes.test"), init));
    return reply();
  }) as unknown as typeof fetch;
  return asked;
}

test("asks with the invite's token in the body, never in the address", async () => {
  const asked = answer(() => Response.json({ ticket: "the-ticket" }));
  expect(await requestInviteTicket("the-token")).toBe("the-ticket");
  expect(asked.map(({ method, url }) => [method, url])).toEqual([["POST", "https://fes.test/invite/ticket"]]);
  expect(await asked[0].json()).toEqual({ token: "the-token" });
});

test("anything but a ticket means there is none", async () => {
  for (const reply of [
    () => Response.json({ ticket: null }),
    () => new Response("<html>Bad gateway</html>", { status: 502 }),
    () => Promise.reject(new TypeError("Failed to fetch")),
  ]) {
    answer(reply);
    expect(await requestInviteTicket("the-token")).toBeNull();
  }
});
