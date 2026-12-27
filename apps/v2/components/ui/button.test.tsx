// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";

import { mountInTest } from "@/components/team/mount-in-test";
import { Button } from "./button";

test("pressing a button that has turned off does nothing until it's back on", async () => {
  let presses = 0;
  const button = (disabled: boolean) => (
    <Button disabled={disabled} onClick={() => (presses += 1)}>
      Save
    </Button>
  );
  const page = await mountInTest(button(false));
  await page.press("Save");
  await page.render(button(true));
  await page.press("Save");
  expect(presses).toBe(1);

  await page.render(button(false));
  await page.press("Save");
  expect(presses).toBe(2);
  await page.unmount();
});
