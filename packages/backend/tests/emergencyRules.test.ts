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
  test(`${mode}: smoke or fire gets everyone out and 911, and the rule never mentions a breaker`, () => {
    const text = rule(prompt, "Smoke or fire");
    expect(text).toContain("the first line must be: Get everyone out now, then call 911 from outside. Then: stay out until the fire department says it is safe, and do not go back in for anything.");
    expect(text).toContain("Do not touch the equipment, unplug it, turn it off or look for the cause.");
    expect(text).toContain("If someone is still inside, tell the 911 operator where they are.");
    expect(text).not.toMatch(/nobody (?:shuts|touches|unplugs)|not even|on the way out/i);
    expect(text).not.toMatch(/breaker|panel|switch|if (?:it can be reached|you can do it|they can do it) safely/i);
    expect(text).toContain("Once the fire department clears it, do not use the equipment until a qualified technician has checked it.");
  });

  test(`${mode}: a figure of speech isn't a fire, and when in doubt it is one`, () => {
    const text = rule(prompt, "Smoke or fire");
    expect(text).toMatch(/"on fire" is a figure of speech: answer what they meant\. If it could be a real fire, treat it as one\.$/i);
  });

  /* The live Free model repeats the rules nearly word for word, and told someone
     to "follow the fire rule". */
  test(`${mode}: no emergency rule names another`, () => {
    const start = prompt.indexOf("Emergency safety rules");
    const rules = prompt.slice(start, prompt.indexOf("\n\n", start));
    expect(rules).toContain("9. Someone is badly injured");
    expect(rules.split("\n").slice(1).join("\n")).not.toMatch(/\brules? \d|\b(?:that|this|the \w+) rule\b|\brule applies\b/i);
  });

  test(`${mode}: a burning smell or sparks without smoke keeps people away, and only the smell gets the breaker`, () => {
    const text = rule(prompt, "Burning smell or sparks, with no smoke or fire");
    expect(text).toContain("the first line must be: Do not touch the equipment. Then: keep everyone away from it and call a qualified technician.");
    expect(text.match(/[^.:]*breaker[^.]*\./gi)).toEqual([
      " For a burning smell without sparks, shut the power off at the breaker if it can be reached safely, never at the plug or at a switch or disconnect on or near the equipment.",
    ]);
    expect(text).toMatch(/if smoke or fire starts, get everyone out, then call 911 from outside\.$/i);
  });

  test(`${mode}: a grease fire gets no water, everyone out and 911, then the hood system`, () => {
    const text = rule(prompt, "Grease or oil fire");
    expect(text).toContain("the first line must be: Do not put water on the fire. Get everyone out and call 911.");
    expect(rule(prompt, "Smoke or fire")).toMatch(/^\d\. [^:]*, except oil or grease: /);
    expect(text).toMatch(/manual pull station safely, pull it.*Class K extinguisher comes only after that, and only for someone trained/i);
    expect(text).toMatch(/never move a fryer or pan/i);
    expect(text).toMatch(/do not go back in until the fire department/i);
  });

  test(`${mode}: hot oil that smokes but isn't burning is turned off first, and gets no water`, () => {
    const text = rule(prompt, "Grease or oil fire");
    expect(text).toMatch(/smokes but is not burning: the first line must be: Turn the fryer or burner off now if you can do it safely, and keep everyone back\./);
    expect(text).toMatch(/never put water on hot oil, leave it off, and call a qualified technician\. If it catches fire, get everyone out and call 911\.$/i);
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
    expect(text).toMatch(/burn: cool running water for 15 to 20 minutes, never ice/i);
    expect(text).toMatch(/electric shock: turn the power off[^.]*do not touch the person until it is off, then check that they are breathing/i);
    expect(text).toMatch(/no other medical advice/i);
  });

  test(`${mode}: someone who isn't breathing gets CPR and an AED, and a choking person gets back blows first`, () => {
    const text = rule(prompt, "Someone is badly injured");
    expect(text).toMatch(/not responding and not breathing, or only gasping: start CPR and send someone for an AED/i);
    expect(text).toMatch(/choking[^.]*: 5 back blows, then 5 abdominal thrusts, and repeat\. Use chest thrusts instead of abdominal thrusts for a baby under 1, or for someone who is pregnant or too large to reach around/i);
  });

  test(`${mode}: when the air or a fire could hurt the helper too, everyone gets out before first aid`, () => {
    const text = rule(prompt, "Someone is badly injured");
    expect(text).toMatch(/if there is a sign that gas, refrigerant, fire or carbon monoxide is still a danger there[^.]*first aid waits until everyone is out\. Otherwise the first line must be: Call 911 now\./i);
  });

  test(`${mode}: a collapse with no sign of gas gets 911 and CPR at once, and is told when to get out first`, () => {
    const text = rule(prompt, "Someone is badly injured");
    expect(text).toMatch(/no such sign mentioned: add that if they smell gas, hear hissing or an alarm, or anyone else feels ill, everyone gets out first\. Not responding and not breathing, or only gasping: start CPR/i);
  });

  test(`${mode}: no troubleshooting after any emergency first line`, () => {
    expect(prompt).toMatch(/do not troubleshoot the cause yourself\. The one exception is refrigeration running warm, once the food is taken care of\./i);
  });

  test(`${mode}: error codes, specs and places outside the US are never guessed`, () => {
    expect(prompt).toMatch(/never guess what an error code means, or an equipment's specs or dimensions/i);
    expect(prompt).toMatch(/company search only takes US ZIPs and cities/i);
  });
}
