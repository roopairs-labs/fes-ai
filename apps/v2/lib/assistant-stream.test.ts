// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterEach, describe, expect, test } from "bun:test";

import {
  clearAssistantStream,
  rememberDisplayedAssistantText,
  stopAssistantStream,
} from "./assistant-stream";

/* What Stop sends as "the text that was on screen". */

afterEach(() => clearAssistantStream("run-1"));

describe("the text Stop freezes a reply at", () => {
  test("is the last frame painted", () => {
    rememberDisplayedAssistantText("run-1", "Check the");
    rememberDisplayedAssistantText("run-1", "Check the fan.");
    expect(stopAssistantStream("run-1")).toBe("Check the fan.");
  });

  test("leaves out a table that isn't drawn yet", () => {
    const heading = "Check these every week:\n\n| Check | How often |\n";
    rememberDisplayedAssistantText("run-1", heading);
    expect(stopAssistantStream("run-1")).toBe("Check these every week:\n");
    rememberDisplayedAssistantText("run-1", `${heading}|---|---|\n`);
    expect(stopAssistantStream("run-1")).toBe(`${heading}|---|---|\n`);
  });

  test("is empty when the reply had loaded but nothing was painted yet", () => {
    rememberDisplayedAssistantText("run-1", "");
    expect(stopAssistantStream("run-1")).toBe("");
  });

  test("is left out when this tab hadn't loaded the reply", () => {
    expect(stopAssistantStream("run-1")).toBeUndefined();
  });

  test("is never the text of a run before", () => {
    rememberDisplayedAssistantText("run-1", "Check the fan.");
    expect(stopAssistantStream("run-2")).toBeUndefined();
  });
});
