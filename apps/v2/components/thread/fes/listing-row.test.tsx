// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { FES_FIXTURES } from "@/test/fixtures/fes";
import { LOCATOR_FIXTURES } from "@/test/fixtures/fes-locator";
import { FES_RENDERERS } from "./renderers";

function render(id: string) {
  const { phase } = [...FES_FIXTURES, ...LOCATOR_FIXTURES].find((entry) => entry.id === id)!;
  const renderer = FES_RENDERERS[phase.kind as keyof typeof FES_RENDERERS];
  return renderToStaticMarkup(<>{renderer({ phase, key: 0, animate: false, order: 0, messageTerminal: true })}</>);
}

/** Every link and button that is one icon, with the name a screen reader
 *  says and the one a phone or tablet shows next to the icon. */
function actions(html: string) {
  return [...html.matchAll(/<(a|button)[^>]*aria-label="([^"]+)"[^>]*>(.*?)<\/\1>/g)].map(([, , spoken, inside]) => ({
    spoken,
    shown: inside.match(/<span class="sr-only">([^<]+)<\/span>/)?.[1] ?? null,
  }));
}

/* An icon's name only appears on hover, which a phone doesn't have. */
describe("actions on a results row", () => {
  for (const [id, names] of [
    ["listings-many", ["Call", "Profile"]],
    ["locator-bay-area", ["Call", "Source"]],
  ] as const) {
    test(`${id}: each one has a name to show, and it is part of what a screen reader says`, () => {
      const found = actions(render(id));
      expect([...new Set(found.map(({ shown }) => shown))].sort()).toEqual([...names]);
      for (const { spoken, shown } of found) expect(spoken.toLowerCase()).toContain(shown!.toLowerCase());
    });
  }
});
