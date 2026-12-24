import { expect, test } from "bun:test";

import { BINDING_READ_ALLOWLIST, isAuditedBindingRead } from "../convex/agentKit/policy";

/* Unattended binding reads run only audited tools: a trusted provider
   preset plus the exact tool name. Fail closed everywhere else. */

const audited = { tracker: ["list_issues"] };

test("the shipped audited list is empty, so every binding is refused", () => {
  expect(BINDING_READ_ALLOWLIST).toEqual({});
  expect(isAuditedBindingRead("tracker", "list_issues")).toBe(false);
});

test("only the exact tool on the exact preset passes", () => {
  expect(isAuditedBindingRead("tracker", "list_issues", audited)).toBe(true);
  expect(isAuditedBindingRead("TRACKER", "list_issues", audited)).toBe(true);
  expect(isAuditedBindingRead("tracker", "list_issues_and_close", audited)).toBe(false);
  expect(isAuditedBindingRead("tracker", "LIST_ISSUES", audited)).toBe(false);
  expect(isAuditedBindingRead("other", "list_issues", audited)).toBe(false);
});

test("a custom server (no preset) never passes, whatever it claims", () => {
  expect(isAuditedBindingRead(undefined, "list_issues", audited)).toBe(false);
  expect(isAuditedBindingRead("", "list_issues", audited)).toBe(false);
  expect(isAuditedBindingRead("__proto__", "list_issues", audited)).toBe(false);
});
