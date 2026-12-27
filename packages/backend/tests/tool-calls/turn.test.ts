import { expect, test } from "bun:test";
import { stepCountIs, streamText } from "ai";
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";

import type { FesToolName } from "../../convex/fes/schemas";
import { cardsOf, recordedDirectory } from "./replay";

/* Whole turns through the AI SDK's own tool loop: a scripted model writes the
   calls, and the real tools run against the recorded directory. Nothing in the
   SDK checks the arguments against the advertised schema, which is why the
   tools do. */

type Call = { tool: FesToolName; input: unknown };
/** One model step: the tool calls it makes at once, or its closing text. */
type Step = Call[] | string;

async function playTurn(steps: Step[]) {
  const directory = recordedDirectory();
  let id = 0;
  const model = new MockLanguageModelV4({
    doStream: steps.map((step) => ({
      stream: convertArrayToReadableStream([
        { type: "stream-start" as const, warnings: [] },
        ...(typeof step === "string"
          ? [
              { type: "text-start" as const, id: "text" },
              { type: "text-delta" as const, id: "text", delta: step },
              { type: "text-end" as const, id: "text" },
            ]
          : step.map(({ tool, input }) => ({
              type: "tool-call" as const,
              toolCallId: `model-${++id}`,
              toolName: tool,
              input: JSON.stringify(input),
            }))),
        {
          type: "finish" as const,
          finishReason: { unified: typeof step === "string" ? ("stop" as const) : ("tool-calls" as const), raw: undefined },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 1, text: 1, reasoning: 0 },
          },
        },
      ]),
    })),
  });
  const turn = streamText({ model, tools: directory.tools, stopWhen: stepCountIs(16), prompt: "Who fixes Hobart near 94539?" });
  const text = await turn.text;
  /** What each call told the model, in the order it made them. */
  const told = (await turn.steps).flatMap((step) => step.toolResults.map((result) => String(result.output)));
  return { ...directory, text, told };
}

test("one question asked twice at once, in two spellings, draws one nearest-first list", async () => {
  const { requests, onScreen, told, text } = await playTurn([
    [
      { tool: "find_by_brand", input: { brand: "Hobart", relation: "services", zip: 94539, state: "" } },
      { tool: "find_by_brand", input: { brand: "hobart", relation: "Services", near: { zip: "94539" } } },
    ],
    [{ tool: "find_by_brand", input: { brand: "Hobart", relation: "services", zip: "94539", limit: 3 } }],
    "Bay Master is closest.",
  ]);

  expect(requests).toHaveLength(1);
  expect(onScreen()).toHaveLength(1);
  const miles = cardsOf(onScreen()[0]).map((card) => card.miles ?? Infinity);
  expect(miles).toEqual([...miles].sort((a, b) => a - b));
  expect(told[0]).toContain("1. Bay Master Appliance Services");
  expect(told[1]).toContain("Same lookup as call model-1");
  expect(told[2]).toContain("Same lookup as call model-1");
  expect(text).toBe("Bay Master is closest.");
});

test("a call that can't be used leaves no card, and the corrected call answers", async () => {
  const { requests, onScreen, told } = await playTurn([
    [{ tool: "nearby", input: { place: "Fremont, CA" } }],
    [{ tool: "search_companies", input: { type: "service-companies", place: "Fremont, CA" } }],
    "Here is who is close.",
  ]);

  expect(told[0]).toContain("Nothing was searched");
  expect(requests).toEqual([
    { tool: "search_companies", args: { type: "service-companies", near: { place: "Fremont, CA" } } },
  ]);
  expect(onScreen()).toMatchObject([{ tool: "search_companies" }]);
});
