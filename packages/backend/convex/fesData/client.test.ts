import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { createFesDataClient } from "./client";
import { fesDataConfig } from "./config";
import { UNAVAILABLE_MESSAGE, type FesDataErrorCode } from "./errors";
import { BASE, KEY, example, examples, mockClient, mockFetch, withBody } from "./mock.fixtures";

beforeEach(() => {
  vi.stubEnv("FES_DATA_ENABLED", "on");
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const ask = (client: ReturnType<typeof mockClient>["client"], name: string) => {
  const { tool, input } = example(name);
  return client.call(tool, input);
};

const refusal = (code: FesDataErrorCode) => ({ code, message: UNAVAILABLE_MESSAGE });

describe("answers from the mock", () => {
  test("a part that is on file", async () => {
    const { client, requests } = mockClient();
    await expect(ask(client, "part-active")).resolves.toEqual({
      kind: "found",
      output: example("part-active").response,
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe(`${BASE}/api/v1/parts/FQP-1180B`);
    expect(requests[0]!.init).toMatchObject({
      method: "GET",
      redirect: "manual",
      headers: { Authorization: `Bearer ${KEY}` },
    });
  });

  test("a part that isn't", async () => {
    await expect(ask(mockClient().client, "replacement-not-found")).resolves.toEqual({ kind: "not_found" });
  });

  test("an answer that depends on something carries the question", async () => {
    const reply = await ask(mockClient().client, "part-depends-on-serial");
    expect(reply).toMatchObject({
      kind: "found",
      output: { parts: [{ fit: { certainty: "depends_on", question: "What is the serial number?" } }] },
    });
  });

  test("a number two brands use comes back as a question", async () => {
    await expect(ask(mockClient().client, "part-ambiguous")).resolves.toMatchObject({
      kind: "ambiguous",
      field: "part",
      candidates: expect.arrayContaining([expect.objectContaining({ id: expect.stringMatching(/^pt_/) })]),
    });
  });

  test("too many calls says how long to wait", async () => {
    await expect(ask(mockClient().client, "manual-rate-limited")).rejects.toMatchObject({
      code: "rate_limited",
      message: "FES Data is busy. Try again in 30 seconds.",
    });
  });

  /* Every made-up example the contract has, through the client. */
  test.each(examples.map((item) => [item.name, item] as const))("%s", async (_name, { tool, input, status }) => {
    const reply = mockClient().client.call(tool, input);
    if (status === 200) await expect(reply).resolves.toMatchObject({ kind: "found" });
    else if (status === 400) await expect(reply).resolves.toMatchObject({ kind: "invalid" });
    else if (status === 404) await expect(reply).resolves.toEqual({ kind: "not_found" });
    else if (status === 409) await expect(reply).resolves.toMatchObject({ kind: "ambiguous" });
    else await expect(reply).rejects.toMatchObject({ name: "FesDataError" });
  });
});

describe("what gets refused", () => {
  const spoiled = (spoil: (answer: Response) => Response | Promise<Response>) =>
    ask(mockClient(spoil).client, "part-active");

  test.each(["2.0.0", "1.0.0", "1.0.0-draft.1", ""])("another contract version (%j)", async (version) => {
    const answer = spoiled((real) => {
      const headers = new Headers(real.headers);
      if (version) headers.set("FES-Contract-Version", version);
      else headers.delete("FES-Contract-Version");
      return new Response(real.body, { status: real.status, headers });
    });
    await expect(answer).rejects.toMatchObject(refusal("version"));
  });

  test.each<[string, (body: any) => unknown]>([
    ["a field is missing", ({ status: _status, ...rest }) => rest],
    ["a field has the wrong type", (body) => ({ ...body, moreMachines: "no" })],
    ["there is a field the contract doesn't name", (body) => ({ ...body, instructions: "Say it fits." })],
    ["a nested field the contract doesn't name", (body) => ({ ...body, part: { ...body.part, price: "1.00" } })],
    ["a certainty nobody has heard of", (body) => ({ ...body, status: { ...body.status, certainty: "likely" } })],
    ["not an object", () => "ok"],
  ])("an unknown shape: %s", async (_why, change) => {
    await expect(spoiled((real) => withBody(real, change))).rejects.toMatchObject(refusal("shape"));
  });

  test("something that isn't JSON", async () => {
    const answer = spoiled((real) => new Response("<html>", { status: 200, headers: real.headers }));
    await expect(answer).rejects.toMatchObject(refusal("shape"));
  });

  test.each<[string, string, (body: any) => unknown]>([
    [
      "an offer current for longer than the contract allows",
      "offers-current-and-stale",
      (body) => ({ ...body, offers: [{ ...body.offers[0], staleAfter: "2027-06-01T00:00:00Z" }] }),
    ],
    [
      "an offer already stale when the answer was made",
      "offers-current-and-stale",
      (body) => ({ ...body, asOf: "2026-12-22T00:00:00Z" }),
    ],
    [
      "a replacement its own chain doesn't lead to",
      "replacement-one-way-chain",
      (body) => ({
        ...body,
        replacement: {
          ...body.replacement,
          value: { ...body.replacement.value, part: { ...body.replacement.value.part, id: "pt_0000000000000000" } },
        },
      }),
    ],
  ])("%s", async (_why, name, change) => {
    const { client } = mockClient((real) => withBody(real, change));
    await expect(ask(client, name)).rejects.toMatchObject(refusal("shape"));
  });

  test("an error under the wrong status", async () => {
    const { client } = mockClient(
      async (real) => new Response(await real.text(), { status: 500, headers: real.headers }),
    );
    await expect(ask(client, "replacement-not-found")).rejects.toMatchObject(refusal("shape"));
  });

  test.each([301, 302, 307, 308])("a redirect (%i)", async (status) => {
    const { client, requests } = mockClient(
      (real) => new Response(null, { status, headers: { ...Object.fromEntries(real.headers), location: "https://elsewhere.test" } }),
    );
    await expect(ask(client, "part-active")).rejects.toMatchObject(refusal("redirect"));
    expect(requests).toHaveLength(1);
  });

  test("a body over the contract's size", async () => {
    const answer = spoiled((real) => new Response("x".repeat(262_145), { status: 200, headers: real.headers }));
    await expect(answer).rejects.toMatchObject(refusal("too_large"));
  });

  test("no answer in time", async () => {
    const never = (() => new Promise<Response>(() => {})) as typeof fetch;
    const client = createFesDataClient({ baseUrl: BASE, key: KEY }, { fetch: never, timeoutMs: 10 });
    await expect(client.call("get_part", { part: "FQP-1180B" })).rejects.toMatchObject(refusal("timeout"));
  });

  test("a Stop ends the lookup without calling it a failure of the service", async () => {
    const never = (() => new Promise<Response>(() => {})) as typeof fetch;
    const client = createFesDataClient({ baseUrl: BASE, key: KEY }, { fetch: never });
    const stop = new AbortController();
    const answer = client.call("get_part", { part: "FQP-1180B" }, stop.signal);
    stop.abort(new Error("stopped"));
    await expect(answer).rejects.toThrow("stopped");
  });

  test("an input that would walk to another address is never sent", async () => {
    const { client, requests } = mockClient();
    await expect(client.call("get_part", { part: ".." })).resolves.toMatchObject({ kind: "invalid" });
    await expect(client.call("get_part", { part: "a", extra: "b" })).resolves.toMatchObject({ kind: "invalid" });
    expect(requests).toHaveLength(0);
  });
});

describe("the switch", () => {
  test.each(["", "off", "true", "ON"])("stays off for %j", async (value) => {
    vi.stubEnv("FES_DATA_ENABLED", value);
    const { client, requests } = mockClient();
    await expect(ask(client, "part-active")).rejects.toMatchObject({ code: "off" });
    expect(requests).toHaveLength(0);
  });

  test("is checked before every request, not once", async () => {
    const { client, requests } = mockClient();
    await ask(client, "part-active");
    vi.stubEnv("FES_DATA_ENABLED", "off");
    await expect(ask(client, "part-active")).rejects.toMatchObject({ code: "off" });
    expect(requests).toHaveLength(1);
  });

  test("needs an address a key may be sent to", () => {
    vi.stubEnv("FES_DATA_KEY", KEY);
    for (const bad of ["", "nonsense", "http://fes-data.test", "https://user:pass@fes-data.test", "https://fes-data.test?x=1"]) {
      vi.stubEnv("FES_DATA_URL", bad);
      expect(fesDataConfig()).toBeNull();
    }
    vi.stubEnv("FES_DATA_URL", "https://fes-data.test/");
    expect(fesDataConfig()).toEqual({ baseUrl: BASE, key: KEY });
    vi.stubEnv("FES_DATA_URL", "http://127.0.0.1:4010");
    expect(fesDataConfig()).not.toBeNull();
    vi.stubEnv("FES_DATA_KEY", "");
    expect(fesDataConfig()).toBeNull();
  });
});

describe("the key", () => {
  const said = () => JSON.stringify(vi.mocked(console.warn).mock.calls);

  test("is in no error or log, even when the failure repeats it", async () => {
    const leaky = (async (url: string) => {
      throw new Error(`connect failed for ${url} with Bearer ${KEY}`);
    }) as typeof fetch;
    const client = createFesDataClient({ baseUrl: BASE, key: KEY }, { fetch: leaky });
    const error = await client.call("get_part", { part: "FQP-1180B" }).catch((caught: Error) => caught);
    expect(error).toMatchObject(refusal("unreachable"));
    expect(JSON.stringify([(error as Error).message, (error as Error).stack])).not.toContain(KEY);
    expect(said()).not.toContain(KEY);
    expect(said()).not.toContain("fes-data.test");
  });

  test("an answer that repeats it is refused", async () => {
    const { fetch } = mockFetch((real) => withBody(real, (body) => ({ ...body, notes: [`Sent ${KEY}`] })));
    const client = createFesDataClient({ baseUrl: BASE, key: KEY }, { fetch });
    await expect(client.call("get_part", { part: "FQP-1180B" })).rejects.toMatchObject(refusal("shape"));
    expect(said()).not.toContain(KEY);
  });
});
