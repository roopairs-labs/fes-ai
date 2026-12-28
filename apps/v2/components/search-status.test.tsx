// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { act } from "react";

import { mountInTest } from "@/components/team/mount-in-test";
import { matchCount, SearchStatus } from "./search-status";

const wait = (ms: number) => act(async () => jest.advanceTimersByTime(ms));

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test("a search is read out once the typing stops, not for every letter", async () => {
  const page = await mountInTest(<SearchStatus text="9 integrations match “g”." />);
  await wait(400);
  await page.render(<SearchStatus text="3 integrations match “goo”." />);
  await wait(400);
  expect(page.text()).toBe("");

  await wait(300);
  expect(page.text()).toBe("3 integrations match “goo”.");

  await page.render(<SearchStatus text="" />);
  await wait(700);
  expect(page.text()).toBe("");
  await page.unmount();
});

test("the count is a sentence", () => {
  expect(matchCount(1, "integration", "limble")).toBe("1 integration matches “limble”.");
  expect(matchCount(3, "more app", "mail")).toBe("3 more apps match “mail”.");
});
