// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";
import { ConvexProvider, type ConvexReactClient } from "convex/react";
import { act } from "react";

import { useIncognitoActions } from "@/lib/incognito";
import { IncognitoToggle } from "./incognito-toggle";
import { mountInTest } from "./team/mount-in-test";

const noServer = { mutation: async () => null } as unknown as ConvexReactClient;

test("a ghost that comes back is a new one, because motion can bring the old one back invisible", async () => {
  let place: HTMLElement | null = null;
  let actions!: ReturnType<typeof useIncognitoActions>;
  function Corner() {
    actions = useIncognitoActions();
    return (
      <div
        ref={(node) => {
          place = node;
        }}
      >
        <IncognitoToggle />
      </div>
    );
  }

  const page = await mountInTest(
    <ConvexProvider client={noServer}>
      <Corner />
    </ConvexProvider>,
  );
  await act(async () => actions.enter());
  await act(async () => actions.leave());
  /* Nothing moves on this test's page, so a ghost on its way out stays:
     the first one, the filled one and the new one. */
  const [button] = place!.childNodes;
  expect(button.childNodes[0].childNodes).toHaveLength(3);
  await page.unmount();
});
