// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { finishInApp } from "@whirl/backend/convex/mcpOAuthFlow";

import { readSignInReturn } from "./sign-in-return";

/* /connectors/verify finishes what a provider sent back, read from its own
   address. */

const read = (address: string) => readSignInReturn(new URL(address, "https://app.example.com"));

describe("readSignInReturn", () => {
  test("reads what the custom server callback sends", () => {
    for (const iss of [[], ["https://auth.example.com/?a=1&b=2"], ["https://a.example", "https://b.example"]]) {
      const sent = { flow: "server" as const, state: "state-1", code: "a+b/c=&d#e %", iss };
      expect(read(finishInApp(sent).headers.get("Location")!)).toEqual(sent);
    }
  });

  test("reads what the tool scan's callback sends", () => {
    const sent = { flow: "scan" as const, state: "state-1", code: "code-1", iss: ["https://auth.example.com"] };
    expect(read(finishInApp(sent).headers.get("Location")!)).toEqual(sent);
  });

  test("reads what the callback for pasted keys sends", () => {
    expect(read("/connectors/verify#flow=connector&server=server-1&attempt=attempt-1")).toEqual({
      flow: "connector",
      server: "server-1",
      attempt: "attempt-1",
    });
  });

  test("reads Composio's session", () => {
    expect(read("/connectors/verify?session_uri=composio%3A%2F%2Fs%2F1")).toEqual({
      flow: "composio",
      sessionUri: "composio://s/1",
    });
  });

  test("finds nothing to finish in an address that isn't whole", () => {
    for (const address of [
      "/connectors/verify",
      "/connectors/verify#",
      "/connectors/verify#flow=server&state=state-1",
      "/connectors/verify#flow=server&code=code-1",
      "/connectors/verify#flow=scan&state=state-1",
      "/connectors/verify#flow=scan&code=code-1",
      "/connectors/verify#flow=other&state=state-1&code=code-1",
      "/connectors/verify#flow=connector&server=server-1",
      "/connectors/verify#flow=connector&attempt=attempt-1",
      "/connectors/verify?flow=connector&server=server-1&attempt=attempt-1",
      "/connectors/verify?flow=server&state=state-1&code=code-1",
    ]) {
      expect({ address, found: read(address) }).toEqual({ address, found: null });
    }
  });
});
