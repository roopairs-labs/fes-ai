// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";

import { SendButton, type SendButtonState } from "./send-button";
import { mountInTest } from "./team/mount-in-test";

test("an icon that comes back is a new one, because motion can bring the old one back invisible", async () => {
  let place: HTMLElement | null = null;
  const buttonIn = (state: SendButtonState) => (
    <div
      ref={(node) => {
        place = node;
      }}
    >
      <SendButton state={state} canSend onSend={() => {}} />
    </div>
  );

  const page = await mountInTest(buttonIn("voice"));
  await page.render(buttonIn("send"));
  await page.render(buttonIn("voice"));
  /* Nothing moves on this test's page, so an icon on its way out stays:
     the first microphone, the arrow and the new microphone. */
  expect(place!.childNodes[0].childNodes).toHaveLength(3);
  await page.unmount();
});
