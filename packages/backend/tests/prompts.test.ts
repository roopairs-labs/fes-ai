import { expect, test } from "bun:test";

import { buildSystemPrompt, PERSONALITY_SYSTEM_INSTRUCTION } from "../convex/prompts";

const EM_DASH = "\u2014";

/* Models copy the punctuation they're shown, so the prompt that forbids em
   dashes can't be full of them. */
test("the system prompt has no em dashes on any path", () => {
  for (const search of [true, false]) {
    const prompt = buildSystemPrompt({
      search,
      now: 0,
      hasLocation: false,
      htmlEnabled: true,
      imageToolEnabled: true,
      memoryContext: { staticFacts: [], dynamicFacts: [], memories: [] },
      mcpIntegrations: [{ name: "Linear" }],
      mcpMentionedIntegrations: [{ server: "Linear", toolLines: ["{}"] }],
      skills: [{ name: "pricebook" }],
      mentionedSkills: [{ name: "pricebook", instructions: "Use it." }],
      threadDocuments: [{ id: "d1", title: "Notes", content: "hi" }],
      threadHtmlArtifacts: [{ id: "h1", title: "Page", mode: "page", content: "<p></p>" }],
    });
    const lines = prompt.split("\n").filter((line) => line.includes(EM_DASH));
    expect(lines).toEqual([]);
  }
});

test("the persona states the no em dash rule outright", () => {
  expect(PERSONALITY_SYSTEM_INSTRUCTION).toMatch(/never use em dashes/i);
});
