import { expect, test } from "bun:test";

import { buildLockedSystemPrompt, buildSystemPrompt, PERSONALITY_SYSTEM_INSTRUCTION } from "../convex/prompts";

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

/* Two lines that disagree leave a small model to pick one. These pairs did. */
test("no line in the prompt argues with another one, or with the tool it names", () => {
  const prompt = buildSystemPrompt({
    search: false,
    webEnabled: true,
    now: 0,
    mcpIntegrations: [{ name: "Notes" }],
    skills: [{ name: "Fryer not heating" }],
    threadDocuments: [{ id: "d1", title: "Plan", content: "Wipe the hood." }],
  });

  // The app store is searched first and shows a card only on the second call.
  expect(prompt).not.toMatch(/`suggestIntegrations` once/);
  expect(prompt).toMatch(/`suggestIntegrations`[^.]*, then call it again with the `integrationId`/);

  // A live chart still gets the numbers, as the chart rules say.
  expect(prompt).toContain("still write the numbers you already have into the chart");
  expect(prompt).toMatch(/A live chart still gets the numbers you fetched/);
  expect(prompt).not.toMatch(/instead of pasting values/);

  // Documents, playbooks and searches have links to give that the record of past tools doesn't.
  expect(prompt).toContain("share public links when asked");
  expect(prompt).toMatch(/Never give the user a link, id, or file URL that is not written verbatim in this chat, a tool's result or these instructions\./);

  // Someone who smells gas doesn't wait for a playbook. A warm walk-in gets its checks, so it still does.
  expect(prompt).toMatch(
    /load the matching playbook first\. When an emergency safety rule applies, other than warm refrigeration, write that reply right away and load nothing first\./,
  );
  expect(prompt).toContain("The one exception is refrigeration running warm, once the food is taken care of.");

  // With web search off, the directory, the stores and a shared link still work.
  expect(prompt).toMatch(/Web search is off\.[^.]*\. Your other tools still work, so use them first\. If none of them has the current or sourced information that's needed, suggest enabling search/);

  // Cards say "Hours not confirmed" when the directory has none, which is often.
  expect(prompt).toMatch(/cards already show[^.]*phone, Listed by and coverage, and its hours when they're on file\./);
});

test("a locked chat says who can look things up, and doesn't ask for a ZIP it can't use", () => {
  expect(buildLockedSystemPrompt()).toMatch(
    /Finding a Service Company, a part or a price takes a lookup: say that a chat that isn't locked can do it, and don't ask for a ZIP first\./,
  );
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
