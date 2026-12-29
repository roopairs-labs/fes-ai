import { expect, test } from "vitest";

import { planNotice } from "./notice";
import { AI_PLAN_PROVIDERS } from "./tables";

/* The words people agree to, pinned. A change here is a new notice, which
   everyone who connects from then on has to agree to again. */
test.each(AI_PLAN_PROVIDERS)("%s: the notice and its version", (provider) => {
  expect(planNotice(provider)).toMatchSnapshot();
});

test("each notice has a version of its own", () => {
  const versions = AI_PLAN_PROVIDERS.map((provider) => planNotice(provider).version);
  expect(new Set(versions).size).toBe(AI_PLAN_PROVIDERS.length);
});

test.each(AI_PLAN_PROVIDERS)("%s: no em dashes, and it names where messages go", (provider) => {
  const { paragraphs, agreement } = planNotice(provider);
  expect([...paragraphs, agreement].join(" ")).not.toContain("\u2014");
  expect(paragraphs.join(" ")).toContain("under your own account's privacy settings.");
});
