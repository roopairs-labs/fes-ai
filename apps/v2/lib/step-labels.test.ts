// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";

import { completedLabel } from "./phase-activity";

/* The step of a failed call keeps our JSON about it, for the code that reads
   its error code. The line in the chat never shows it. */

test("a failed step says what happened in plain words", () => {
  const error = JSON.stringify({
    ok: false,
    error: { operation: "update_job", reason: "Job is locked", retry: { safe: false, guidance: "Tell the user." } },
  });
  const step = { kind: "mcp", server: "Acme Jobs", tool: "update_job", ok: false, error } as const;
  expect(completedLabel({ ...step, answeredError: true })).toBe("Acme Jobs answered with an error");
  expect(completedLabel(step)).toBe("Couldn't reach Acme Jobs");
  expect(completedLabel({ ...step, ended: "unconfirmed" })).toBe("Couldn't confirm the result from Acme Jobs");
  expect(completedLabel({ ...step, ended: "nothing_changed" })).toBe("Nothing changed in Acme Jobs");
});
