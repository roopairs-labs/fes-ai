// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { useTypewriter } from "./use-typewriter";

/* The first frame of a reply. Nothing here runs over time, so typing out the
   text that arrives later is checked in the browser tests. */

type Frame = ReturnType<typeof useTypewriter>;

function firstFrame(...args: Parameters<typeof useTypewriter>): Frame {
  let frame!: Frame;
  function Reply() {
    frame = useTypewriter(...args);
    return null;
  }
  renderToStaticMarkup(<Reply />);
  return frame;
}

const WRITTEN = "Check the condenser fan. Then clean the coil.";

describe("opening a chat while its reply is running", () => {
  test("shows everything written so far, from the first frame", () => {
    expect(firstFrame(WRITTEN, true)).toEqual({ text: WRITTEN, caughtUp: true });
  });

  test("shows nothing until the reply has loaded", () => {
    expect(firstFrame(undefined, true).text).toBe("");
  });
});

describe("opening a chat whose reply has ended", () => {
  test("shows a finished reply whole", () => {
    expect(firstFrame(WRITTEN, false)).toEqual({ text: WRITTEN, caughtUp: true });
  });

  test("shows a stopped reply as it was saved", () => {
    expect(firstFrame(WRITTEN, true, true)).toEqual({ text: WRITTEN, caughtUp: true });
  });
});
