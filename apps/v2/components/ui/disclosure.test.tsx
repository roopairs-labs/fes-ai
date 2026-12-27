// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { Disclosure } from "./disclosure";

const render = (open: boolean) =>
  renderToStaticMarkup(
    <Disclosure
      title="Advanced"
      description="Use your own OpenRouter key"
      open={open}
      onOpenChange={() => {}}
    >
      <input aria-label="OpenRouter API key" />
    </Disclosure>,
  );

test("closed, it says what's inside without rendering it", () => {
  const html = render(false);
  expect(html).toContain('aria-expanded="false"');
  expect(html).toContain("Use your own OpenRouter key");
  expect(html).not.toContain("<input");
  expect(html).not.toContain("aria-controls");
});

test("open, its button points at the contents", () => {
  const html = render(true);
  expect(html).toContain('aria-expanded="true"');
  expect(html).toContain("<input");
  const [, controls] = html.match(/aria-controls="([^"]+)"/) ?? [];
  expect(controls).toBeTruthy();
  expect(html).toContain(`id="${controls}"`);
});
