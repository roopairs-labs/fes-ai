import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { passesFireGuard } from "../inference/fireGuard";
import { FES_DATA_TOOL_NAMES } from "./names";
import { createFesDataTools, type FesDataPhaseWrite } from "./tools";
import { createFesDataTurn } from "./turn";
import { BASE, KEY, mockClient, mockFetch, withBody } from "./mock.fixtures";

beforeEach(() => {
  vi.stubEnv("FES_DATA_ENABLED", "on");
  vi.stubEnv("FES_DATA_URL", BASE);
  vi.stubEnv("FES_DATA_KEY", KEY);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const runMutation = vi.fn();

const turn = (isAgent = false, said = ["Which valve does my ice machine take?"]) =>
  createFesDataTurn({
    isAgent,
    attempt: { assistantId: "message" as never, streamId: "stream" },
    runMutation,
    said,
    contentOffset: () => 7,
    isStopped: () => false,
  });

const options = { toolCallId: "call-1", messages: [], context: undefined } as never;

describe("a chat turn", () => {
  test.each(["", "off"])("gets nothing while the switch is %j", async (value) => {
    vi.stubEnv("FES_DATA_ENABLED", value);
    const off = await turn();
    expect(off.tools).toEqual({});
    expect(off.instructions).toBe("");
    expect(off.pendingPhase("get_part", "call-1", 0)).toBeNull();
  });

  test("gets nothing in an agent's chat", async () => {
    expect((await turn(true)).tools).toEqual({});
  });

  test("gets the machine, part, manual and offer tools when on", async () => {
    const on = await turn();
    expect(Object.keys(on.tools)).toEqual([...FES_DATA_TOOL_NAMES]);
    expect(on.instructions).toContain("Never state, estimate or repeat a price");
    expect(on.pendingPhase("get_part", "call-1", 3)).toEqual({
      kind: "fes_data",
      contentOffset: 3,
      pending: true,
      toolCallId: "call-1",
    });
    expect(on.pendingPhase("search_companies", "call-2", 3)).toBeNull();
  });

  test("saves the card for a lookup and never puts the key in it", async () => {
    vi.stubGlobal("fetch", mockFetch().fetch);
    runMutation.mockClear();
    const result = await (await turn()).tools.get_part!.execute!({ part: "FQP-1180B" }, options);
    expect(result).toMatch(/^<fes_data>/);
    expect(runMutation).toHaveBeenCalledTimes(1);
    const [, saved] = runMutation.mock.calls[0]!;
    expect(saved).toMatchObject({ toolCallId: "call-1", contentOffset: 7, sheet: { tool: "get_part" } });
    expect(JSON.stringify([saved, result])).not.toContain(KEY);
  });
});

describe("a tool call", () => {
  function tools(spoil?: Parameters<typeof mockClient>[0], said: string[] = []) {
    const writes: FesDataPhaseWrite[] = [];
    const { client, requests } = mockClient(spoil);
    const made = createFesDataTools({
      client,
      onPhase: async (write) => void writes.push(write),
      mayShow: (words) => passesFireGuard(said, words),
    });
    return { made, writes, requests };
  }

  test("drops what a model leaves empty and reads a number sent as text", async () => {
    const { made, requests } = tools();
    await made.search_parts.execute!({ query: " FQP-700 ", brand: null, cursor: "", limit: "2" }, options);
    expect(requests[0]!.url).toBe(`${BASE}/api/v1/parts?query=FQP-700&limit=2`);
  });

  test("a bad input is sent back to the model with no card", async () => {
    const { made, writes } = tools();
    const result = await made.get_manual_page.execute!({ document: "doc_cftw0mam7a6d8est", page: 0 }, options);
    expect(result).toContain("Nothing was looked up");
    expect(writes).toEqual([{ toolCallId: "call-1", skipped: true }]);
  });

  test("a refused answer is a card that says the data isn't available", async () => {
    const { made, writes } = tools((real) => withBody(real, () => ({ surprise: true })));
    const result = await made.get_part.execute!({ part: "FQP-1180B" }, options);
    expect(writes).toEqual([{ toolCallId: "call-1", error: "FES Data isn't available right now." }]);
    expect(result).toContain("FES Data isn't available right now.");
    expect(result).not.toContain("surprise");
  });

  test("a chat about a fire gets no card that sends someone to the panel", async () => {
    const reset = tools(
      (real) => withBody(real, (body) => ({ ...body, notes: ["Reset the breaker at the panel."] })),
      ["There was smoke coming from my ice machine this morning"],
    );
    const result = await reset.made.get_part.execute!({ part: "FQP-1180B" }, options);
    expect(reset.writes).toEqual([{ toolCallId: "call-1", skipped: true }]);
    expect(result).not.toContain("breaker");
  });
});
