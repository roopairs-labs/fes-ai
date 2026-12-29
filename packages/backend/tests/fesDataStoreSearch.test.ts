import { describe, expect, test } from "bun:test";

import { example, mockFetch, withBody } from "../convex/fesData/mock.fixtures";
import { openApp, scripted, streamed, type ModelRequest } from "./answer-quality/chat";

/* Two tools can price a part: the store search, and get_offers from FES Data.
   While FES Data is on, a repair part named by its number is asked of get_offers
   first, and the stores only when that has nothing to offer. Whole turns, so
   what is read here is what the model is sent. */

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

/** A turn that asks get_offers, then the stores with the number the person
 *  typed, with FES Data answering from the contract's mock. */
async function offersThenStores(part: string, spoil?: (answer: Response) => Promise<Response>) {
  const fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch")!;
  const app = openApp();
  Object.assign(process.env, ON);
  const appFetch = globalThis.fetch;
  const fesData = mockFetch(spoil);
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) =>
    String(input).startsWith(ON.FES_DATA_URL) ? fesData.fetch(input, init) : appFetch(input, init)) as typeof fetch;
  const model = scripted({
    calls: [
      { tool: "get_offers", args: { part } },
      { tool: "search_stores", args: { product: "Frostquill FQP-1180B" } },
    ],
    reply: "The stores list it. That says nothing about fit.",
  });
  const sent: Sent[] = [];
  try {
    const answer = await app.ask({ ask: BY_NUMBER }, (request, init) => {
      sent.push(request as unknown as Sent);
      return model(request, init);
    });
    return { answer, sent, asked: fesData.requests };
  } finally {
    app.close();
    Object.defineProperty(globalThis, "fetch", fetchDescriptor);
  }
}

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
  test("a part named by its number is asked of get_offers first", async () => {
    const request = await firstRequest(BY_NUMBER, ON);
    expect(toolNamed(request, "get_offers")).toBeDefined();
    expect(toolNamed(request, "search_stores")?.description).toContain(
      "For a repair part named by its part number, call get_offers first.",
    );
    expect(request.tool_choice).not.toEqual(forced);
    expect(system(request)).toContain("even where other instructions say to search the stores first");
    expect(system(request)).toContain("you may then search the stores with that exact part number");
  }, 60_000);

  const KNOWN = "pt_6tzt14pqpeqz3s5c";
  const notFound = async (answer: Response) =>
    Response.json(example("replacement-not-found").response, { status: 404, headers: answer.headers });

  test.each<[string, string, string, ((answer: Response) => Promise<Response>)?]>([
    ["has no offer", KNOWN, "Nothing is on file", (answer) => withBody(answer, (body) => ({ ...body, offers: [] }))],
    ["has nothing on file", KNOWN, "Nothing on file matches", notFound],
    /* The fourth place is filled, or bun hands the test its `done` callback. */
    ["can't be reached", "EXAMPLE-INTERNAL", "FES Data isn't available", undefined],
  ])("the stores are still searched when get_offers %s", async (_case, part, told, spoil) => {
    const { answer, sent, asked } = await offersThenStores(part, spoil);
    expect(asked).toHaveLength(1);
    expect(JSON.stringify(sent[1]!.messages.filter(({ role }) => role === "tool"))).toContain(told);
    expect(answer.lookups.map(({ tool }) => tool)).toEqual(["get_offers", "search_stores"]);
    /* The stores' listings are their own card, with the number as typed. */
    expect(answer.saved).toEqual([
      expect.objectContaining({
        tool: "search_stores",
        input: expect.objectContaining({ term: "Frostquill FQP-1180B" }),
        output: expect.objectContaining({ status: "searched" }),
      }),
    ]);
  }, 60_000);

  test("a product named in words still goes to the stores first", async () => {
    expect((await firstRequest(BY_NAME, ON)).tool_choice).toEqual(forced);
  }, 60_000);
});
