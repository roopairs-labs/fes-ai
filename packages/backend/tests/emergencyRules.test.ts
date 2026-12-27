import { expect, test } from "bun:test";

import { withAgentPrompt } from "../convex/agentKit/policy";
import { STARTER_AGENTS } from "../convex/agentKit/starters";
import { buildLockedSystemPrompt, buildSystemPrompt } from "../convex/prompts";

/* A grease fire, a carbon monoxide alarm and a badly cut hand had no rule of
   their own, and a grease fire could pick up the electrical one ("do not touch
   the equipment"). The steps come from the sources listed in prompts.ts, and
   every chat mode has to carry them. */

const signedIn = buildSystemPrompt({
  search: true,
  now: 0,
  userName: "Pat",
  timeZone: "America/Chicago",
  hasLocation: true,
});

const MODES: Record<string, string> = {
  "signed in": signedIn,
  incognito: buildSystemPrompt({ search: false, now: 0 }),
  locked: buildLockedSystemPrompt(),
  ...Object.fromEntries(
    STARTER_AGENTS.map((agent) => [`${agent.name} agent`, withAgentPrompt(signedIn, agent)]),
  ),
};

/** The numbered emergency rule that opens with these words. */
function rule(prompt: string, opening: string): string {
  const line = prompt.split("\n").find((text) => text.replace(/^\d+\. /, "").startsWith(opening));
  expect({ opening, found: line !== undefined }).toEqual({ opening, found: true });
  return line!;
}

for (const [mode, prompt] of Object.entries(MODES)) {
  test(`${mode}: a grease fire gets no water, everyone out and 911, then the hood system`, () => {
    const text = rule(prompt, "Grease or oil fire");
    expect(text).toContain("the first line must be: Do not put water on it. Get everyone out and call 911.");
    expect(text).toMatch(/instead of rule 2/i);
    expect(text).toMatch(/manual pull station safely, pull it.*Class K extinguisher comes only after that, and only for someone trained/i);
    expect(text).toMatch(/never move a fryer or pan/i);
    expect(text).toMatch(/do not go back in until the fire department/i);
  });

  test(`${mode}: a carbon monoxide alarm sends everyone outside, with no hunt for the source`, () => {
    const text = rule(prompt, "Carbon monoxide alarm");
    expect(text).toContain("the first line must be: Get everyone outside to fresh air now and call 911.");
    expect(text).toMatch(/do not look for the source/i);
    expect(text).toMatch(/do not go back in until the fire department/i);
  });

  test(`${mode}: a badly injured person gets 911 first, then only basic first aid`, () => {
    const text = rule(prompt, "Someone is badly injured");
    expect(text).toContain("the first line must be: Call 911 now.");
    expect(text).toMatch(/follow the 911 operator/i);
    expect(text).toMatch(/bleeding: press firmly with a clean cloth/i);
    expect(text).toMatch(/burn: cool running water, never ice/i);
    expect(text).toMatch(/electric shock: turn the power off[^.]*do not touch the person until it is off/i);
    expect(text).toMatch(/no other medical advice/i);
  });

  test(`${mode}: no troubleshooting after any emergency first line`, () => {
    expect(prompt).toMatch(/do not troubleshoot the cause yourself for rules 1 to 4 and 6 to 8/i);
  });

  test(`${mode}: error codes, specs and places outside the US are never guessed`, () => {
    expect(prompt).toMatch(/never guess what an error code means, or an equipment's specs or dimensions/i);
    expect(prompt).toMatch(/company search only takes US ZIPs and cities/i);
  });
}
