import { describe, expect, test } from "bun:test";

import { openApp, streamed, type ModelRequest } from "./answer-quality/chat";

/* Two tools can price a part: the store search, and get_offers from FES Data.
   While FES Data is on, a repair part named by its number is get_offers's. Whole
   turns, so what is read here is what the model is sent. */

const BY_NUMBER = "How much is a Frostquill FQP-1180B?";
const BY_NAME = "How much is a Vulcan fryer thermostat?";

const ON = { FES_DATA_ENABLED: "on", FES_DATA_URL: "https://fes-data.test", FES_DATA_KEY: "made-up-key-0000" };

type Sent = Omit<ModelRequest, "tools"> & {
  tool_choice?: unknown;
  tools?: { function: { name: string; description?: string } }[];
};

/** The first thing the model is sent for a message. */
async function firstRequest(ask: string, env: Record<string, string> = {}): Promise<Sent> {
  const fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch")!;
  const app = openApp();
  /* The app starts from its own settings and puts ours back on close. */
  Object.assign(process.env, env);
  let first: Sent | undefined;
  try {
    await app.ask({ ask }, async (request) => {
      first ??= request as unknown as Sent;
      return streamed("Which unit is it for?");
    });
  } finally {
    app.close();
    Object.defineProperty(globalThis, "fetch", fetchDescriptor);
  }
  return first!;
}

const toolNamed = (request: Sent, name: string) => request.tools?.find((tool) => tool.function.name === name)?.function;
const system = (request: Sent) => JSON.stringify(request.messages.find(({ role }) => role === "system")?.content);
const forced = { type: "function", function: { name: "search_stores" } };

describe("with FES Data off", () => {
  test("the store search is described and forced as before", async () => {
    const request = await firstRequest(BY_NUMBER);
    expect(toolNamed(request, "search_stores")?.description).toEndWith("Call once per product.");
    expect(toolNamed(request, "get_offers")).toBeUndefined();
    expect(request.tool_choice).toEqual(forced);
    expect(system(request)).not.toContain("get_offers");
  }, 60_000);
});

describe("with FES Data on", () => {
  test("the store search leaves a part named by its number to get_offers", async () => {
    const request = await firstRequest(BY_NUMBER, ON);
    expect(toolNamed(request, "get_offers")).toBeDefined();
    expect(toolNamed(request, "search_stores")?.description).toContain(
      "Except a repair part named by its part number: look that up with get_offers",
    );
    expect(request.tool_choice).not.toEqual(forced);
    expect(system(request)).toContain("even where other instructions say to search the stores first");
  }, 60_000);

  test("a product named in words still goes to the stores first", async () => {
    expect((await firstRequest(BY_NAME, ON)).tool_choice).toEqual(forced);
  }, 60_000);
});
