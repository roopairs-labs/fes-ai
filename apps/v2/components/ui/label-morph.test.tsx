// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";

import { mountInTest } from "../team/mount-in-test";
import { LabelMorph } from "./label-morph";

test("a label that comes back is a new one, because motion can bring the old one back invisible", async () => {
  const page = await mountInTest(<LabelMorph text="Writing" />);
  await page.render(<LabelMorph text="Wrote" />);
  await page.render(<LabelMorph text="Writing" />);
  expect(page.text()).toBe("Writing Wrote Writing");
  await page.unmount();
});
