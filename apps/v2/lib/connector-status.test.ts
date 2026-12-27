// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import {
  connectorStatusLine,
  disconnectToast,
  isWideStatus,
  offersRevoke,
  reminderDismissable,
  reminderLine,
  reminderWhen,
  hiddenRemindersText,
} from "./connector-status";

const base = { name: "Gmail", fallback: "Email" };

describe("connector status line", () => {
  test("an unpinned connection reads Finishing setup, not Connected", () => {
    expect(
      connectorStatusLine({ ...base, connection: { status: "finishing", error: null } }),
    ).toEqual({ kind: "finishing", text: "Finishing setup…" });
  });

  test("a pin that ran out of retries reads Needs reconnect", () => {
    expect(
      connectorStatusLine({ ...base, connection: { status: "needs_reconnect", error: null } }).kind,
    ).toBe("needs_reconnect");
  });

  test("pasted keys are called keys, never a sign-in", () => {
    const keys = (status: string) =>
      connectorStatusLine({ ...base, connection: { status, error: null, signIn: "keys" } }).text;
    expect(keys("pending")).toBe("Keys missing");
    expect(keys("needs_reconnect")).toBe("Its keys stopped working");
  });

  test("a tool that needs another permission is said, whatever went wrong last", () => {
    const line = (status: string) =>
      connectorStatusLine({
        ...base,
        connection: { status, error: "HTTP 502", connectedAt: 1, needsPermission: true },
      });
    expect(line("connected")).toEqual({
      kind: "needs_permission",
      text: "Connected, but one tool needs another permission",
    });
    expect(line("needs_reconnect").text).toBe("Needs another permission");
    expect(line("paused").text).toBe("Paused");
  });

  test("saved keys aren't called connected until the app accepted them once", () => {
    const line = (connectedAt: number | null) =>
      connectorStatusLine({
        ...base,
        connection: { status: "connected", error: null, connectedAt, signIn: "keys" },
      });
    expect(line(null)).toEqual({ kind: "unchecked", text: "Keys saved, not checked yet" });
    expect(line(Date.now()).kind).toBe("connected");
  });

  test("one failed call is said in plain words, without calling the connection broken", () => {
    const line = (connection: { connectedAt: number | null; signIn: string }) =>
      connectorStatusLine({
        ...base,
        connection: { status: "connected", error: '{"code":"CONNECTION_ERROR"}', ...connection },
      });
    const connected = {
      kind: "last_failed" as const,
      text: "Connected, but the last chat couldn't use it",
    };
    expect(line({ connectedAt: 1, signIn: "composio" })).toEqual(connected);
    expect(line({ connectedAt: 1, signIn: "keys" })).toEqual(connected);
    expect(line({ connectedAt: null, signIn: "keys" }).text).toBe(
      "Keys saved, but the last chat couldn't use them",
    );
  });

  test("a revoke reads as still removing until confirmed, then removed", () => {
    expect(reminderLine("Gmail", "removing", false)).toEqual({
      kind: "removing",
      text: "Disconnected from FES AI. We're still removing access at Gmail.",
    });
    expect(reminderLine("Gmail", "removed", false)).toEqual({ kind: "removed", text: "Access removed" });
  });

  test("a partial revoke asks the user to check the app", () => {
    expect(reminderLine("Gmail", "partial", false)).toEqual({
      kind: "revoke_partial",
      text: "We asked Gmail to revoke access. Check Gmail's settings to be sure.",
    });
  });

  test("an unconfirmed revoke points to the app's own settings", () => {
    expect(reminderLine("Gmail", "failed", false)).toEqual({
      kind: "revoke_failed",
      text: "We couldn't confirm access was removed. Revoke it in Gmail's settings.",
    });
  });

  test("beside a new connection or another reminder, it names the previous account", () => {
    expect(reminderLine("Gmail", "failed", true).text).toBe(
      "Previous Gmail account: we couldn't confirm access was removed. Revoke it in Gmail's settings.",
    );
    expect(reminderLine("Gmail", "removed", true).text).toBe("Previous Gmail account: access removed.");
  });

  test("previous-account reminders carry when they were disconnected", () => {
    // ICU versions join date and time differently ("Dec 24, 3:05 PM" or
    // "Dec 24 at 3:05 PM"), so check the parts.
    const when = reminderWhen(Date.UTC(2026, 11, 24, 23, 5), "en-US", "America/Los_Angeles");
    expect(when).toContain("Dec 24");
    expect(when).toContain("3:05 PM");
    expect(reminderLine("Gmail", "failed", true, "Dec 24, 3:05 PM").text).toBe(
      "Previous Gmail account (disconnected Dec 24, 3:05 PM): we couldn't confirm access was removed. Revoke it in Gmail's settings.",
    );
  });

  test("reminders held back past the limit read as +N more, worded by state", () => {
    const none = { hiddenPending: 0, hiddenPendingCapped: false, hiddenSettled: 0, hiddenSettledCapped: false };
    expect(hiddenRemindersText(none)).toEqual([]);
    expect(hiddenRemindersText({ ...none, hiddenSettled: 1 })).toEqual([
      "+1 more reminder not shown. Dismiss older ones to see them.",
    ]);
    expect(hiddenRemindersText({ ...none, hiddenSettled: 200, hiddenSettledCapped: true })).toEqual([
      "+200 or more reminders not shown. Dismiss older ones to see them.",
    ]);
    // Pending ones can't be dismissed: no dismiss hint for them.
    expect(hiddenRemindersText({ ...none, hiddenPending: 3 })).toEqual(["+3 more still being removed."]);
    expect(
      hiddenRemindersText({ ...none, hiddenPending: 200, hiddenPendingCapped: true, hiddenSettled: 5 }),
    ).toEqual([
      "+200 or more still being removed.",
      "+5 more reminders not shown. Dismiss older ones to see them.",
    ]);
  });

  test("only settled reminders can be dismissed", () => {
    expect(reminderDismissable("removing")).toBe(false);
    for (const state of ["removed", "partial", "failed"] as const) expect(reminderDismissable(state)).toBe(true);
  });

  test("the status line is the connection's alone", () => {
    expect(
      connectorStatusLine({ ...base, connection: { status: "connected", error: null } }).kind,
    ).toBe("connected");
    expect(connectorStatusLine(base)).toEqual({ kind: "idle", text: "Email" });
  });

  test("revoke and error warnings get their own row on phones; short states stay inline", () => {
    for (const kind of ["removing", "removed", "revoke_partial", "revoke_failed", "error"] as const) {
      expect(isWideStatus(kind)).toBe(true);
    }
    for (const kind of ["connected", "finishing", "needs_reconnect", "pending", "idle"] as const) {
      expect(isWideStatus(kind)).toBe(false);
    }
  });

  test("revoke is offered on any row with a committed account, live or not", () => {
    expect(offersRevoke({ canRevoke: true })).toBe(true);
    expect(offersRevoke({ canRevoke: false })).toBe(false);
    expect(offersRevoke(undefined)).toBe(false);
  });

  test("the disconnect toast never claims a revoke is done", () => {
    expect(disconnectToast("Gmail", "revoking")).toBe(
      "Disconnected from FES AI. We're still removing access at Gmail.",
    );
    expect(disconnectToast("Gmail", "removed")).toBe("Gmail disconnected.");
  });
});
