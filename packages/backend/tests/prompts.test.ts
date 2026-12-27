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

test("the prompt asks for the named equipment and brand on repair searches, and no longer says requests can't be recorded", () => {
  const prompt = buildSystemPrompt({ search: false, now: 0 });
  expect(prompt).toMatch(/pass them as equipment and equipmentBrand/);
  expect(prompt).not.toMatch(/cannot send service requests/i);
  expect(PERSONALITY_SYSTEM_INSTRUCTION).toMatch(/cannot contact a Service Company/);
});

test("the persona states the no em dash rule outright", () => {
  expect(PERSONALITY_SYSTEM_INSTRUCTION).toMatch(/never use em dashes/i);
});

test("after FES cards, the prompt asks for a short pick instead of a recap", () => {
  const prompt = buildSystemPrompt({ search: false, now: 0 });
  expect(prompt).toMatch(/cards already show[^.]*phone[^.]*hours/i);
  expect(prompt).toMatch(/pick the best 1 to 3/i);
  expect(prompt).toMatch(/next step/i);
});

test("the persona is an AI FM for restaurant operators: short, safe, honest", () => {
  const persona = PERSONALITY_SYSTEM_INSTRUCTION;
  expect(persona).toMatch(/AI FM \(facility manager\) for restaurant equipment/);
  expect(persona).toMatch(/one clarifying question at most/i);
  expect(persona).toMatch(/gas[^.]*electrical[^.]*refrigerant[^.]*qualified technician/i);
  expect(persona).toMatch(/never guess hours, coverage areas or prices/i);
  expect(persona).toMatch(/data gaps/i);
});

test("connected apps: a tool that isn't listed is looked up by name or by search, not by listing everything", () => {
  const prompt = buildSystemPrompt({
    search: false,
    now: 0,
    mcpIntegrations: [{ name: "Gmail" }],
    mcpMentionedIntegrations: [{ server: "Gmail", toolLines: ["{}"] }],
  });
  expect(prompt).toMatch(/isn't in the list and the list says there are more, call it again with `search`/);
  expect(prompt).toMatch(/only named, call `mcp_list_tools` with its name in `tools` first/);
  expect(prompt).toMatch(/isn't there and the list says there are more, call `mcp_list_tools` with `search`/);
  expect(prompt).not.toMatch(/do not list tools/);
});

test("the record of earlier lookups stays private, except the companies on the cards", () => {
  const prompt = buildSystemPrompt({ search: false, now: 0 });
  expect(prompt).toMatch(/never quote it, restate it, answer it[^.]*\. Company results are the exception: when the user asks about the cards, answer from them\./i);
  expect(prompt).toMatch(/never give the user a link, id, or file URL that is not written verbatim/i);
});

/* Replies wrote "service companies" in lowercase. The persona names the
   term with its capitals so the model copies them. */
test("the persona says to capitalize Service Companies", () => {
  expect(PERSONALITY_SYSTEM_INSTRUCTION).toMatch(/Service Companies, always capitalized/);
});
