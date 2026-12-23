import { expect, test } from "bun:test";

import {
  buildSystemPrompt,
  FES_RESULTS_SYSTEM_INSTRUCTION,
  LOCATOR_SYSTEM_INSTRUCTION,
  WRITING_STYLE_SYSTEM_INSTRUCTION,
} from "../convex/prompts";

/* QA findings (December 23) the prompt has to carry. */

const prompt = buildSystemPrompt({ search: false, now: 0 });

test("Q10: a city and ZIP that disagree get one question before any search", () => {
  expect(FES_RESULTS_SYSTEM_INSTRUCTION).toMatch(/city and a ZIP/i);
  expect(FES_RESULTS_SYSTEM_INSTRUCTION).toMatch(/ask which/i);
  expect(prompt).toContain(FES_RESULTS_SYSTEM_INSTRUCTION);
});

test("sparse results: say so, give the official manufacturer contact, never imply dispatch or fees", () => {
  expect(LOCATOR_SYSTEM_INSTRUCTION).toMatch(/official/i);
  expect(LOCATOR_SYSTEM_INSTRUCTION).toMatch(/dispatch/i);
  expect(LOCATOR_SYSTEM_INSTRUCTION).toMatch(/fee/i);
  expect(LOCATOR_SYSTEM_INSTRUCTION).toMatch(/booking|book/i);
});

test("provenance: CFESA is not a manufacturer network; another brand's listing is not authorization", () => {
  expect(LOCATOR_SYSTEM_INSTRUCTION).toMatch(/CFESA[^.]*never[^.]*manufacturer/i);
  expect(FES_RESULTS_SYSTEM_INSTRUCTION).toMatch(/different brand/i);
  expect(FES_RESULTS_SYSTEM_INSTRUCTION).toMatch(/phone/i);
  // Honest label: we only know it is not confirmed for the asked brand, not that it is unauthorized.
  expect(FES_RESULTS_SYSTEM_INSTRUCTION).toContain(
    "A company listed by a different brand than the one asked about is not confirmed for the asked brand",
  );
  expect(FES_RESULTS_SYSTEM_INSTRUCTION).not.toMatch(/is not authorized/i);
  expect(FES_RESULTS_SYSTEM_INSTRUCTION).toMatch(/never call it authorized or a brand servicer/);
});

test("brevity: lead with the action, 3 to 5 checks, one question; nonsense gets only a question", () => {
  expect(WRITING_STYLE_SYSTEM_INSTRUCTION).toMatch(/3 to 5/);
  expect(WRITING_STYLE_SYSTEM_INSTRUCTION).toMatch(/one question/i);
  expect(WRITING_STYLE_SYSTEM_INSTRUCTION).toMatch(/nonsense|doesn't make sense/i);
});

test("the new rules carry no em dashes and say Service Companies, never shops", () => {
  for (const text of [FES_RESULTS_SYSTEM_INSTRUCTION, LOCATOR_SYSTEM_INSTRUCTION, WRITING_STYLE_SYSTEM_INSTRUCTION]) {
    expect(text).not.toContain("\u2014");
    expect(text).not.toMatch(/\bshops?\b/i);
  }
});
