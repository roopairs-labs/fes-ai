// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterEach, expect, spyOn, test } from "bun:test";

import { makeInvitedAccount } from "./invited-account";

const FORM = { password: "correct horse battery", firstName: "Dana", lastName: "Ortiz" };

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

test("the invite and what they typed go in the body, never in the address", async () => {
  const account = { userId: "user_dana", ticket: "the-ticket" };
  const asked = answer(() => Response.json(account));
  expect(await makeInvitedAccount("the-token", FORM)).toEqual(account);
  expect(asked.map(({ method, url }) => [method, url])).toEqual([["POST", "https://fes.test/invite/account"]]);
  expect(await asked[0].json()).toEqual({ token: "the-token", ...FORM });
});

test("no answer from our server means the code has to do", async () => {
  for (const reply of [
    () => Response.json(null),
    () => Response.json({ error: "oops" }, { status: 500 }),
    () => new Response("<html>Bad gateway</html>", { status: 502 }),
    () => new Response("<html>One moment</html>"),
    () => Promise.reject(new TypeError("Failed to fetch")),
  ]) {
    answer(reply);
    expect(await makeInvitedAccount("the-token", FORM)).toBeNull();
  }
});

test("15 seconds without an answer count as none", async () => {
  const limit = spyOn(AbortSignal, "timeout").mockImplementation(() => AbortSignal.abort());
  globalThis.fetch = (async (_url: string, { signal }: RequestInit) => {
    signal?.throwIfAborted();
    return Response.json({ userId: "user_dana", ticket: null });
  }) as unknown as typeof fetch;
  expect(await makeInvitedAccount("the-token", FORM)).toBeNull();
  expect(limit).toHaveBeenCalledWith(15_000);
  limit.mockRestore();
});
