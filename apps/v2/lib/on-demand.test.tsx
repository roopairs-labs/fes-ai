// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { onDemand, useOnDemand } from "./on-demand";

/* This test runner has no DOM: the hook's wait, failure and retry are tested
   in a browser, in e2e/message-code.e2e.ts. */

describe("code loaded on demand", () => {
  test("loads once, however many ask for it", async () => {
    let loads = 0;
    const code = onDemand(async () => ({ version: ++loads }));

    code.warm();
    const [first, second] = await Promise.all([code.load(), code.load()]);

    expect(first).toBe(second);
    expect(await code.load()).toBe(first);
    expect(loads).toBe(1);
  });

  test("is there at once after a warm-up, with nothing left to wait for", async () => {
    const code = onDemand(async () => ({ version: 1 }));
    expect(code.current()).toBeNull();
    code.warm();
    await code.load();
    expect(code.current()).toEqual({ version: 1 });
  });

  test("tells those still waiting when it arrives, and nobody who left", async () => {
    const code = onDemand(async () => ({ version: 1 }));
    const told: string[] = [];
    code.subscribe(() => told.push(`stayed ${code.current()?.version}`));
    code.subscribe(() => told.push("left"))();
    await code.load();
    expect(told).toEqual(["stayed 1"]);
  });

  test("a failed warm-up stays quiet, and the next ask tries again", async () => {
    let online = false;
    const code = onDemand(async () => {
      if (!online) throw new Error("offline");
      return { version: 1 };
    });

    // Nobody else asks here: an unhandled failure would fail the run.
    code.warm();
    await new Promise((done) => setTimeout(done));
    await expect(code.load()).rejects.toThrow("offline");
    expect(code.current()).toBeNull();

    online = true;
    expect(await code.load()).toEqual({ version: 1 });
  });

  test("a server render never loads it", () => {
    let loads = 0;
    const code = onDemand(async () => ({ version: ++loads }));
    function Chat() {
      return <p>{useOnDemand(code) ? "chat" : "waiting"}</p>;
    }
    expect(renderToStaticMarkup(<Chat />)).toBe("<p>waiting</p>");
    expect(loads).toBe(0);
  });
});
