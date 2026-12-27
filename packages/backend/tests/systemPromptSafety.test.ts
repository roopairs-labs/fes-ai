import { expect, test } from "bun:test";

import { withAgentPrompt } from "../convex/agentKit/policy";
import { findStarterAgent, STARTER_AGENTS } from "../convex/agentKit/starters";
import {
  buildLockedSystemPrompt,
  buildSystemPrompt,
  EMERGENCY_SAFETY_SYSTEM_INSTRUCTION,
  WARRANTY_SYSTEM_INSTRUCTION,
} from "../convex/prompts";

/* Review: locked chats built their own prompt without the emergency rules,
   so a gas-smell question in a locked chat got none of them. Every text chat
   mode has to open with the same rules. */

const normal = () =>
  buildSystemPrompt({ search: true, now: 0, userName: "Pat", timeZone: "America/Chicago", hasLocation: true });

// stream.ts drops every personal field for an incognito turn.
const incognito = () => buildSystemPrompt({ search: false, now: 0 });

const agent = () => withAgentPrompt(normal(), STARTER_AGENTS[0]!);

const BUILDERS: Record<string, () => string> = {
  normal,
  incognito,
  locked: () => buildLockedSystemPrompt(),
  "locked with a name": () => buildLockedSystemPrompt("Pat"),
  agent,
};

for (const [mode, build] of Object.entries(BUILDERS)) {
  test(`${mode} chat: the system prompt starts with the emergency rules and carries the warranty rule`, () => {
    const prompt = build();
    expect(prompt.startsWith(EMERGENCY_SAFETY_SYSTEM_INSTRUCTION)).toBe(true);
    expect(prompt).toContain(WARRANTY_SYSTEM_INSTRUCTION);
  });

  test(`${mode} chat: a short reply never cuts a safety step, and checks stay ones an operator can do safely`, () => {
    const prompt = build();
    expect(prompt).toMatch(/never cut a safety step to fit/i);
    expect(prompt).toMatch(/only give checks an operator can safely do/i);
  });
}

/* Equipment Help listed "gas valve position" as a safe check and answered a
   gas smell with "make it safe", after the rules that say leave and touch
   nothing. An agent's own text comes last, so it has to agree with them. */
test("Equipment Help offers no gas part as a safe check and points back to the emergency rules", () => {
  const { instructions } = findStarterAgent("starter:equipment-help")!;
  const safeChecks = instructions.match(/Only suggest checks[^.]*\./)?.[0];
  expect(safeChecks).toMatch(/breaker/i);
  expect(safeChecks).not.toMatch(/\b(gas|valves?|pilots?|burners?|refrigerant)\b/i);
  expect(instructions).toMatch(/gas smell[^.]*follow the emergency safety rules above word for word/i);
  expect(instructions).not.toMatch(/make it safe/i);
});

/* It also sent the model "straight to the checks" ahead of its own safety
   step, which left out a pilot that keeps going out and a warm walk-in full of
   food. Both have an emergency rule that says what comes first. */
test("Equipment Help covers every emergency rule before any question or check", () => {
  const { instructions } = findStarterAgent("starter:equipment-help")!;
  const rules = EMERGENCY_SAFETY_SYSTEM_INSTRUCTION.split("\n").filter((line) => /^\d+\. /.test(line));
  const named = [
    /gas smell/i,
    /\bsmoke\b/i,
    /burning smell/i,
    /refrigerant leak/i,
    /pilot or burner/i,
    /running warm with food inside/i,
    /\bfire\b/i,
    /carbon monoxide alarm/i,
    /someone hurt/i,
  ];
  expect(rules).toHaveLength(named.length);
  const firstStep = instructions.split("\n").find((line) => line.startsWith("1. "))!;
  for (const emergency of named) expect(firstStep).toMatch(emergency);
  expect(firstStep).toMatch(/word for word, before any question or check/i);
});

test("Equipment Help keeps staff out of panels, safety switches, gas, refrigerant and live parts", () => {
  const { instructions } = findStarterAgent("starter:equipment-help")!;
  const never = instructions.match(/Never suggest[^.]*\./)?.[0];
  for (const work of ["opening panels", "bypassing safety switches", "gas valves", "gas lines", "refrigerant", "live electrical parts"]) {
    expect(never).toContain(work);
  }
  expect(instructions).toMatch(/water near electrical parts[^.]*keep clear of it and call a qualified technician/i);
});

test("the locked prompt still says it is locked with no tools", () => {
  const prompt = buildLockedSystemPrompt("Pat");
  expect(prompt).toMatch(/This conversation is locked/);
  expect(prompt).toContain("The user's name is Pat.");
  expect(prompt).not.toMatch(/createChart|answerQuestion/);
});

test("the locked turn handler uses the shared builder, not a private prompt", async () => {
  const source = await Bun.file(new URL("../convex/lockedInference.ts", import.meta.url)).text();
  expect(source).toContain("buildLockedSystemPrompt(");
  expect(source).not.toMatch(/function buildSystemPrompt\(/);
});
