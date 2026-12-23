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
      { toolCallId: "t", messages: [] },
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

test("the prompt lists the built-ins and tells the model when to load them", () => {
  const prompt = buildSystemPrompt({ search: false, now: 0, skills: withBuiltinSkills([]) });
  for (const name of EXPECTED_SKILLS) expect(prompt).toContain(`- ${name}: `);
  expect(prompt).toMatch(/equipment problems, warranty questions and parts[^.]*load the matching playbook/i);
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
  expect(lines[1]).toMatch(/no troubleshooting steps[^.]*before that line/i);
  expect(lines[2]).toMatch(/^2\. Electrical burning smell, smoke or sparks/);
  expect(lines[3]).toMatch(/^3\. Refrigerant leak[^.]*: the first line must be: Ventilate the area, get everyone out/);
  // The rules come before the persona's troubleshooting guidance.
  expect(prompt.indexOf("Emergency safety rules")).toBeLessThan(
    prompt.indexOf("When troubleshooting"),
  );
  expect(EMERGENCY_SAFETY_SYSTEM_INSTRUCTION.includes(EM_DASH)).toBe(false);
});
