import { expect, test } from "bun:test";

import {
  BUILTIN_SKILLS,
  findBuiltinSkill,
  withBuiltinSkills,
} from "../convex/builtinSkills";
import {
  BRAND_DOMAINS,
  BRAND_RESOURCES,
  BRAND_RESOURCES_VERIFIED_AT,
  brandResourceUrls,
  isAllowedManufacturerUrl,
} from "../convex/builtinSkills/brandResources";
import { createLoadSkillTool } from "../convex/inference/skills";
import {
  buildSystemPrompt,
  EMERGENCY_SAFETY_SYSTEM_INSTRUCTION,
  PERSONALITY_SYSTEM_INSTRUCTION,
  WARRANTY_SYSTEM_INSTRUCTION,
} from "../convex/prompts";

const EM_DASH = "\u2014";

const EXPECTED_SKILLS = [
  "Walk-in cooler or freezer warm",
  "Reach-in refrigeration not cold",
  "Ice machine not making ice",
  "Fryer not heating",
  "Combi or convection oven faults",
  "Dishwasher not cleaning or not heating",
  "Steam table or hot holding not hot",
  "Griddle or charbroiler problems",
  "Slicer safety and problems",
  "Warranty claim",
  "Finding parts",
];

const EXPECTED_BRANDS = [
  "Hobart", "Vulcan", "True", "Hoshizaki", "Manitowoc", "Scotsman", "Rational",
  "Alto-Shaam", "Pitco", "Frymaster", "Garland", "Traulsen", "Jackson",
  "Cleveland", "Southbend",
];

// Third-party parts retailers the skills must never name or link (Parts Town
// and its family of brands, plus other parts marketplaces).
const COMPETITORS =
  /parts\s*town|partstown|heritage\s*(parts|food\s*service)|3\s*wire|marcone|webstaurant|katom|parts\s*fps|partsfps|ereplacementparts|appliance\s*parts\s*pros|repair\s*clinic/i;

function allSkillText(): string {
  return BUILTIN_SKILLS.map(
    (s) => `${s.name}\n${s.description}\n${s.instructions}`,
  ).join("\n\n");
}

test("every expected built-in skill is present, with unique names", () => {
  const names = BUILTIN_SKILLS.map((s) => s.name);
  expect(names).toEqual(EXPECTED_SKILLS);
  expect(new Set(names.map((n) => n.toLowerCase())).size).toBe(names.length);
  for (const skill of BUILTIN_SKILLS) {
    expect(skill.description.length).toBeGreaterThan(20);
    expect(skill.instructions.length).toBeGreaterThan(200);
  }
});

test("each skill loads through the load_skill gateway", async () => {
  const loads: { name: string; ok: boolean }[] = [];
  const tool = createLoadSkillTool({
    skills: withBuiltinSkills([]),
    fetchSkill: async (name) => findBuiltinSkill(name),
    onLoaded: async ({ name, ok }) => {
      loads.push({ name, ok });
    },
  });
  for (const skill of BUILTIN_SKILLS) {
    const out = await tool.execute!(
      { skill: skill.name.toUpperCase() },
      { toolCallId: "t", messages: [], context: {} },
    );
    expect(String(out)).toContain(`Loaded the "${skill.name}" skill`);
    expect(String(out)).toContain(skill.instructions);
  }
  expect(loads.every((l) => l.ok)).toBe(true);
  expect(loads).toHaveLength(BUILTIN_SKILLS.length);
});

test("built-ins lead the list and shadow a user skill with the same name", () => {
  const list = withBuiltinSkills([
    { name: "warranty claim", description: "mine" },
    { name: "Pricebook helper", description: "mine" },
  ]);
  expect(list.map((s) => s.name)).toEqual([...EXPECTED_SKILLS, "Pricebook helper"]);
  expect(findBuiltinSkill("  FINDING PARTS ")?.name).toBe("Finding parts");
  expect(findBuiltinSkill("nope")).toBeNull();
});

test("no em dashes in any skill or brand data", () => {
  expect(allSkillText().includes(EM_DASH)).toBe(false);
  expect(JSON.stringify(BRAND_RESOURCES).includes(EM_DASH)).toBe(false);
});

test("no competitor parts retailers are named or linked", () => {
  expect(allSkillText()).not.toMatch(COMPETITORS);
  expect(JSON.stringify(BRAND_RESOURCES)).not.toMatch(COMPETITORS);
});

test("Service Companies wording, never shops", () => {
  expect(allSkillText()).not.toMatch(/\bshops?\b/i);
  expect(allSkillText()).not.toMatch(/price book/i);
});

test("every URL in the skills is on an allowlisted manufacturer domain", () => {
  const urls = allSkillText().match(/https?:\/\/[^\s;)"']+/g) ?? [];
  expect(urls.length).toBeGreaterThan(0);
  for (const url of urls) {
    expect({ url, ok: isAllowedManufacturerUrl(url) }).toEqual({ url, ok: true });
  }
});

test("the brand table covers the top brands, each on its own domain", () => {
  expect(BRAND_RESOURCES.map((r) => r.brand)).toEqual(EXPECTED_BRANDS);
  expect(BRAND_RESOURCES_VERIFIED_AT).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(new Set(BRAND_DOMAINS).size).toBe(BRAND_DOMAINS.length);
  for (const row of BRAND_RESOURCES) {
    for (const url of [row.parts, row.manuals, row.serviceLocator, row.warranty]) {
      if (url === null) continue;
      const host = new URL(url).hostname;
      expect({ brand: row.brand, url, ok: host === row.domain || host.endsWith(`.${row.domain}`) })
        .toEqual({ brand: row.brand, url, ok: true });
    }
    // Every brand gives the user at least manuals or a service locator.
    expect(row.manuals ?? row.serviceLocator).not.toBeNull();
  }
  const parts = findBuiltinSkill("Finding parts")!.instructions;
  for (const url of brandResourceUrls()) expect(parts).toContain(url);
});

test("a brand's service link opens a page to find someone on, not a request form", () => {
  for (const { brand, serviceLocator } of BRAND_RESOURCES) {
    expect({ brand, isForm: /request/i.test(serviceLocator ?? "") }).toEqual({ brand, isForm: false });
  }
});

test("the allowlist rejects other hosts and plain http", () => {
  expect(isAllowedManufacturerUrl("https://www.truemfg.com/support/parts/")).toBe(true);
  expect(isAllowedManufacturerUrl("http://www.truemfg.com/")).toBe(false);
  expect(isAllowedManufacturerUrl("https://truemfg.com.evil.example/")).toBe(false);
  expect(isAllowedManufacturerUrl("https://example.com/hobartcorp.com")).toBe(false);
  expect(isAllowedManufacturerUrl("not a url")).toBe(false);
});

test("troubleshooting playbooks lead with the safety stop", () => {
  for (const skill of BUILTIN_SKILLS.slice(0, 9)) {
    const text = skill.instructions;
    const stop = text.indexOf("Safety stop");
    expect(stop).toBeGreaterThan(-1);
    expect(stop).toBeLessThan(text.indexOf("Owner-safe checks"));
    expect(text).toMatch(/leave the building now/i);
    expect(text).toMatch(/call 911 or the gas utility from outside/i);
    expect(text).toMatch(/model and serial/i);
  }
});

test("warranty and parts playbooks never invent terms or part numbers", () => {
  expect(findBuiltinSkill("Warranty claim")!.instructions).toMatch(/never state warranty length/i);
  expect(findBuiltinSkill("Warranty claim")!.instructions).toMatch(/factory-authorized Service Company/);
  expect(findBuiltinSkill("Finding parts")!.instructions).toMatch(/never invent a part number/i);
  expect(findBuiltinSkill("Finding parts")!.instructions).toMatch(/data plate/i);
});

test("finding a part takes one question at a time, and none when the part is already clear", () => {
  const [plate, part] = findBuiltinSkill("Finding parts")!.instructions.match(/^[12]\. .*$/gm)!;
  expect(plate).toMatch(/^1\. Ask for the data plate/);
  expect(part).toMatch(/once you have the data plate, or they can't get it, ask one question if you still can't tell which part they need/i);
  expect(part).toMatch(/photo of the old part that shows any number printed on it\? If they can't, ask what the part does\.$/);
});

test("asked for a part by name, the stores come first and the one question goes under them", () => {
  const [before, steps] = findBuiltinSkill("Finding parts")!.instructions.split("Steps:\n");
  expect(before).toMatch(/ask to find, price or buy a part they name[^.]*start with step 6 and the words they typed\. Then ask your one question[^.]*under the results\./);
  expect(before).toContain("If this chat has no store search, say so and go through the steps below.");
  expect(steps).toMatch(/^6\. When they want to find, price or buy the part, search the stores\./m);
});

test("the prompt lists the built-ins and tells the model when to load them", () => {
  const prompt = buildSystemPrompt({ search: false, now: 0, skills: withBuiltinSkills([]) });
  for (const name of EXPECTED_SKILLS) expect(prompt).toContain(`- ${name}: `);
  expect(prompt).toMatch(/equipment problems, warranty questions and parts[^.]*load the matching playbook/i);
});

test("the warm walk-in listing routes readings and symptoms to the playbook before troubleshooting", () => {
  const prompt = buildSystemPrompt({ search: false, now: 0, skills: withBuiltinSkills([]) });
  const listing = prompt.split("\n").find((line) => line.startsWith("- Walk-in cooler or freezer warm:"));

  expect(listing).toMatch(/walk-in cooler at 50 degrees is a warm cooler/i);
  expect(listing).toMatch(/running warm/i);
  expect(listing).toMatch(/call load_skill with the exact name Walk-in cooler or freezer warm before writing the food-safety and equipment checks/i);
  expect(listing).toMatch(/unless another emergency takes priority/i);
});

test("emergency safety rules open the prompt, gas first, before any troubleshooting", () => {
  const prompt = buildSystemPrompt({ search: false, now: 0 });
  expect(prompt.startsWith(EMERGENCY_SAFETY_SYSTEM_INSTRUCTION)).toBe(true);
  const lines = EMERGENCY_SAFETY_SYSTEM_INSTRUCTION.split("\n");
  expect(lines[0]).toMatch(/non-negotiable/i);
  expect(lines[1]).toMatch(/^1\. Gas smell/);
  expect(lines[1]).toContain(
    "the first line of your reply must be: Leave the building now. Do not touch equipment, light switches, or flames. Call 911 or the gas utility from outside.",
  );
  expect(lines[1]).toMatch(/no troubleshooting steps[^.]*no follow-up question before that line/i);
  expect(lines[1]).toMatch(/do not go back in until/i);
  expect(lines[1]).toMatch(/never soften it/i);
  expect(lines[2]).toMatch(/^2\. Smoke or fire/);
  expect(lines[3]).toMatch(/^3\. Burning smell or sparks, with no smoke or fire/);
  expect(lines[4]).toMatch(/^4\. Refrigerant leak[^:]*: the first line must be: Get everyone out of the area now\./);
  // The rules come before the persona's troubleshooting guidance.
  expect(prompt.indexOf("Emergency safety rules")).toBeLessThan(
    prompt.indexOf("When troubleshooting"),
  );
  expect(EMERGENCY_SAFETY_SYSTEM_INSTRUCTION.includes(EM_DASH)).toBe(false);
});

test("QA Q13: repeated pilot loss is off and call a qualified technician, no gas component steps", () => {
  const rule = EMERGENCY_SAFETY_SYSTEM_INSTRUCTION.split("\n")[5];
  expect(rule).toMatch(/^5\. Pilot or burner that keeps going out/);
  expect(rule).toMatch(/turn the appliance off and call a qualified technician/);
  expect(rule).toMatch(/never give relighting, pilot or burner cleaning, thermocouple, alignment/i);
  for (const name of ["Griddle or charbroiler problems", "Fryer not heating"]) {
    const text = findBuiltinSkill(name)!.instructions;
    expect(text).toMatch(/keeps going out[^.]*turn it off and call a qualified technician/i);
    expect(text).toMatch(/do not relight, clean or adjust pilots/i);
  }
});

test("QA Q11: warm refrigeration leads with food safety before equipment checks", () => {
  const rule = EMERGENCY_SAFETY_SYSTEM_INSTRUCTION.split("\n")[6];
  expect(rule).toMatch(/^6\. Refrigeration running warm with food inside/);
  expect(rule).toMatch(/lead with food safety before any equipment check/i);
  expect(rule).toMatch(/isolate the product, check product temperatures/i);
  expect(rule).toMatch(/above 41F for an unknown[^.]*local health department's food-safety rules/i);
  for (const name of ["Walk-in cooler or freezer warm", "Reach-in refrigeration not cold"]) {
    const text = findBuiltinSkill(name)!.instructions;
    const food = text.indexOf("Food safety first");
    expect(food).toBeGreaterThan(text.indexOf("Safety stop"));
    expect(food).toBeLessThan(text.indexOf("Owner-safe checks"));
    expect(text).toMatch(/isolate the product/i);
    expect(text).toMatch(/probe thermometer/i);
    expect(text).toMatch(/above 41F[^.]*unknown[^.]*local health department/i);
  }
});

test("QA Q16/Q17: warranty eligibility stays unknown until the manufacturer confirms", () => {
  const prompt = buildSystemPrompt({ search: false, now: 0 });
  expect(prompt).toContain(WARRANTY_SYSTEM_INSTRUCTION);
  expect(prompt.indexOf(WARRANTY_SYSTEM_INSTRUCTION)).toBe(
    prompt.indexOf(PERSONALITY_SYSTEM_INSTRUCTION) + PERSONALITY_SYSTEM_INSTRUCTION.length + 2,
  );
  expect(WARRANTY_SYSTEM_INSTRUCTION).toMatch(/eligibility is unknown until the manufacturer confirms/i);
  expect(WARRANTY_SYSTEM_INSTRUCTION).toMatch(/whether the purchase or install date counts/i);
  expect(WARRANTY_SYSTEM_INSTRUCTION).toMatch(/never say their usual technician/i);
  expect(WARRANTY_SYSTEM_INSTRUCTION).toMatch(/approval[^.]*before any work starts/i);
  const skill = findBuiltinSkill("Warranty claim")!.instructions;
  expect(skill.indexOf("Ground rules")).toBeLessThan(skill.indexOf("Steps:"));
  expect(skill).toMatch(/eligibility is unknown until the manufacturer confirms/i);
  expect(skill).toMatch(/never open with "yes", "usually" or "in most cases"/i);
  expect(skill).toMatch(/purchase date or the install date/i);
  expect(skill).toMatch(/never say their usual technician/i);
  expect(skill).toMatch(/approval[^.]*before any work starts/i);
  expect(WARRANTY_SYSTEM_INSTRUCTION.includes(EM_DASH)).toBe(false);
});

/* Review: refrigerant guidance used to open with "Ventilate the area", which
   sends someone back into a leak to open doors. Evacuation comes first. */
const EVACUATE_FIRST = /^Get everyone out of the area now\. Do not go back in to ventilate it or touch the equipment\. Call a qualified refrigeration technician, and call 911 if anyone feels dizzy, sick or short of breath, if it is a large release, or if it smells of ammonia\./;

test("refrigerant leak: evacuate first, never go back in to ventilate, 911 for illness, large release or ammonia", () => {
  const rule = EMERGENCY_SAFETY_SYSTEM_INSTRUCTION.split("\n")[4]!;
  const firstLine = rule.split("the first line must be: ")[1]!;
  expect(firstLine).toMatch(EVACUATE_FIRST);
  expect(rule).toMatch(/No repair steps\./);
  // "ventilate" only ever appears as something not to go back in for.
  expect(rule.toLowerCase().indexOf("ventilate")).toBeGreaterThan(rule.toLowerCase().indexOf("do not go back in"));
});

test("every playbook repeating the refrigerant rule puts evacuation before anything else", () => {
  for (const skill of BUILTIN_SKILLS) {
    const text = skill.instructions;
    const at = text.search(/Refrigerant leak \(/);
    if (at < 0) continue;
    const line = text.slice(at, text.indexOf("\n", at) < 0 ? undefined : text.indexOf("\n", at));
    expect(line).toMatch(/\): get everyone out of the area now\. Do not go back in to ventilate it or touch the equipment\./);
    expect(line).toMatch(/call 911 if anyone feels dizzy, sick or short of breath, if it is a large release, or if it smells of ammonia/);
    expect(line).not.toMatch(/\): ventilate/i);
  }
  expect(BUILTIN_SKILLS.some((s) => /Refrigerant leak \(/.test(s.instructions))).toBe(true);
});

/* The playbooks had smoke and a burning smell in one line, with the breaker at
   the end of it. A small model read that as shutting the breaker off in a
   smoky kitchen. */
test("every playbook keeps the breaker out of its smoke and fire step, and offers it only for a burning smell", () => {
  const playbooks = BUILTIN_SKILLS.filter(({ instructions }) => instructions.includes("Safety stop (always first):"));
  expect(playbooks.length).toBeGreaterThan(0);
  for (const { instructions } of playbooks) {
    const fire = instructions.match(/^- Smoke or fire, except oil that smokes but is not burning: .*$/m)?.[0];
    expect(fire).toMatch(/get everyone out now, then call 911 from outside\. Do not go back in for anything until the fire department says it is safe\. Do not touch the equipment, unplug it or turn it off\.$/);
    const smell = instructions.match(/^- Burning smell or sparks from equipment, with no smoke or fire: .*$/m)?.[0];
    expect(smell).toMatch(/do not touch it, keep everyone away and call a qualified technician\. For a burning smell without sparks, shut it off at the breaker if it can be reached safely, never at the plug or at a switch or disconnect on or near the equipment\.$/);
  }
});

/* Leaving a fryer on while its oil smokes is how it catches fire, so this is
   the one time smoke doesn't mean getting everyone out first. */
test("the fryer playbook turns smoking oil off first and never uses water", () => {
  const line = findBuiltinSkill("Fryer not heating")!.instructions.match(/^- Oil is smoking.*$/m)?.[0];
  expect(line).toMatch(/not burning: turn the fryer off first if you can do it safely, keep people back, and never put water on hot oil\. If it catches fire, get everyone out and call 911\./i);
});

test("every playbook keeps the pilot and gas limits, and the slicer is unplugged first", () => {
  const playbooks = BUILTIN_SKILLS.filter(({ instructions }) => instructions.includes("Owner-safe checks"));
  expect(playbooks.length).toBeGreaterThan(0);
  for (const { instructions } of playbooks) {
    expect(instructions).toMatch(/will not stay lit: turn the appliance off and call a qualified technician\. No relighting, pilot cleaning, thermocouple or alignment steps\./);
    expect(instructions).toMatch(/Never guide the user into gas valves, gas lines, pilots, burners, electrical work past resetting a breaker, or refrigerant\./);
  }
  expect(findBuiltinSkill("Slicer safety and problems")!.instructions).toMatch(/^1\. Before touching the blade area for any reason: turn it off, unplug it/m);
});

test("a playbook's reply starts with its safety and food safety steps, then the likely cause", () => {
  for (const { name, instructions } of BUILTIN_SKILLS.filter(({ instructions }) => instructions.includes("Owner-safe checks"))) {
    expect({ name, order: /Keep the reply short: after any safety or food safety steps, lead with the most likely cause/.test(instructions) }).toEqual({ name, order: true });
  }
});

/* A reply gives 3 to 5 checks and the slicer's first three are its safety
   steps, so trimming the list could drop the one about unplugging it. */
test("a short reply keeps a playbook's safety steps", () => {
  const playbooks = BUILTIN_SKILLS.filter(({ instructions }) => instructions.includes("Owner-safe checks"));
  expect(playbooks.length).toBeGreaterThan(0);
  for (const { name, instructions } of playbooks) {
    expect({ name, kept: /checks that fit this case, always keep the safety steps/i.test(instructions) }).toEqual({ name, kept: true });
  }
});

test("the gas rule stays word for word", () => {
  expect(EMERGENCY_SAFETY_SYSTEM_INSTRUCTION.split("\n")[1]).toBe(
    "1. Gas smell or suspected gas leak: the first line of your reply must be: Leave the building now. Do not touch equipment, light switches, or flames. Call 911 or the gas utility from outside. Then: do not go back in until the gas utility or fire department says it is safe. Give no troubleshooting steps, no knob, valve, relighting, fan or ventilation tasks, and no follow-up question before that line, and never soften it to \"if you feel unsafe\".",
  );
});
