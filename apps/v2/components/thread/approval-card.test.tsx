// @ts-expect-error Bun provides this module to its runner, not the app's tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { UNCONFIRMED_CHANGES } from "@whirl/backend/convex/agentKit/partialApprovalOutcome";

import type { MessagePhase } from "@/lib/messages";

import { ApprovalCardView } from "./approval-card";

/* What the card says when an action can't run, or when the same one was
   approved before. The rest of the card is in agents/agents.test.tsx. */

const phase: MessagePhase = {
  kind: "approval",
  approvalId: "a1",
  agentName: "FES AI",
  actions: ["Send email with Gmail"],
  server: "Gmail",
  tool: "GMAIL_SEND_EMAIL",
  arguments: '{"subject":"Walk-in at 50F","to":"ops@acme.test"}',
};

const shown = (extra: Partial<MessagePhase>) =>
  renderToStaticMarkup(<ApprovalCardView phase={{ ...phase, ...extra }} />)
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ");

const REPEAT = "You already approved this same action in this chat. Approving it again may run it twice.";

describe("an action that didn't run", () => {
  test("says why, and what to do", () => {
    const reason = "Gmail needs you to sign in again. Reconnect it on the Integrations page, then ask again.";
    for (const decision of [undefined, "approved"] as const) {
      const card = shown({ decision, outcome: "cancelled", reason });
      expect(card).toContain(`Cancelled. Nothing was sent. ${reason}`);
      expect(card).not.toContain("Deny");
    }
  });

  test("says to ask again once it expired", () => {
    expect(shown({ outcome: "expired" })).toContain(
      "Expired. Nothing was sent. Ask again if you still want it.",
    );
  });

  test("older cards have no reason, and still say nothing was sent", () => {
    expect(shown({ outcome: "cancelled" }).trimEnd()).toEndWith("Cancelled. Nothing was sent.");
  });
});

describe("an action the app said no to", () => {
  const reason = "Gmail says: “The user does not have sufficient permissions for this file.”";

  test("says that it didn't run, and why", () => {
    const card = shown({ decision: "approved", outcome: "failed", reason });
    expect(card).toContain(`You approved this, but it didn't run. ${reason}`);
    expect(card).not.toContain("It ran.");
  });

  test("says when nobody can tell whether it ran", () => {
    const card = shown({ decision: "approved", outcome: "unknown", reason });
    expect(card).toContain(`we couldn't confirm the result. Check the connected app before trying again. ${reason}`);
    expect(card).not.toContain("didn't run");
  });
});

describe("an action the app answered with an error", () => {
  const CHECK = "Check Gmail before you try again, in case part of it went through.";
  const answered = { decision: "approved", outcome: "unknown", answeredError: true } as const;

  test("says so, with the app's reason, and never that nothing changed", () => {
    const reason = "Gmail says: “No email with that id.”";
    const card = shown({ ...answered, reason });
    expect(card).toContain(`Gmail answered with an error. ${reason} ${CHECK}`);
    expect(card).not.toMatch(/couldn't confirm|didn't run|Nothing was|It ran/);
  });

  test("says it once when the app gave no reason", () => {
    const card = shown({ ...answered, reason: "Gmail answered with an error." });
    expect(card.trimEnd()).toEndWith(`Gmail answered with an error. ${CHECK}`);
    expect(card.split("answered with an error")).toHaveLength(2);
  });

  test("keeps the count of approved changes", () => {
    const card = shown({
      ...answered,
      server: "Acme Jobs",
      tool: "update_job",
      arguments: '{"jobId":1042,"changes":{"status":"Ready"}}',
      reason: "Acme Jobs says: “The job is locked.”",
      partialApproval: { changes: "changes", fields: ["status"], approved: ["status"], confirmed: [] },
    });
    expect(card).toContain("You approved 1 of 1 change Acme Jobs answered with an error. Acme Jobs says: “The job is locked.”");
  });
});

describe("an action that was approved before", () => {
  test("warns next to the buttons that it may run twice", () => {
    const card = shown({ repeat: true });
    expect(card).toContain(`${REPEAT} Approve Deny`);
    expect(shown({})).not.toContain(REPEAT);
  });

  test("the warning goes once the card is answered", () => {
    expect(shown({ repeat: true, decision: "denied" })).not.toContain(REPEAT);
    expect(shown({ repeat: true, decision: "approved", outcome: "executed" })).not.toContain(REPEAT);
  });
});

describe("a field approval", () => {
  const changes = {
    arguments: '{"jobId":1042,"changes":{"status":"Ready","note":"Updated"}}',
    tool: "update_job",
    server: "Acme Jobs",
    actions: undefined,
  };
  const fields = ["note", "status"];
  test("counts the decision and marks only confirmed fields changed", () => {
    const card = shown({
      ...changes,
      decision: "approved",
      outcome: "unknown",
      reason: UNCONFIRMED_CHANGES,
      partialApproval: { changes: "changes", fields, approved: fields, confirmed: ["status"] },
    });
    expect(card).toContain("You approved 2 of 2 changes");
    expect(card).toContain("Status Ready Changed");
    expect(card).toContain("Note Updated Sent, not confirmed");
    expect(card).not.toContain("Nothing happens until you approve.");
  });

  test("uses singular wording when just one field was offered", () => {
    const card = shown({
      ...changes,
      arguments: '{"jobId":1042,"changes":{"status":"Ready"}}',
      decision: "approved",
      partialApproval: { changes: "changes", fields: ["status"], approved: ["status"] },
    });
    expect(card).toContain("You approved 1 of 1 change ");
    expect(card).not.toContain("Changed");
  });
});

describe("while the answer is being sent", () => {
  const buttons = (busy: "approved" | "denied") =>
    (renderToStaticMarkup(<ApprovalCardView phase={phase} busy={busy} />).match(/<button[\s\S]*?<\/button>/g) ?? [])
      // The first one is "Show details".
      .slice(-2);

  test("the button that was pressed spins, and neither can be pressed again", () => {
    for (const busy of ["approved", "denied"] as const) {
      const [approve = "", deny = ""] = buttons(busy);
      expect(approve.includes("animate-spin")).toBe(busy === "approved");
      expect(deny.includes("animate-spin")).toBe(busy === "denied");
      expect(approve).toContain('disabled=""');
      expect(deny).toContain('disabled=""');
    }
  });
});

describe("in plain words", () => {
  test("says whose account it is, and keeps the tool's name for the details", () => {
    const card = shown({
      actions: ["Read your latest emails in Gmail"],
      wording: ["reads"],
      account: "dana@acme.test",
      tool: "GMAIL_FETCH_EMAILS",
      arguments: '{"max_results":5}',
    });
    expect(card).toContain("FES AI wants to: Read your latest emails in Gmail (dana@acme.test) Max results: 5 Show details Approve");
    expect(card).not.toContain("GMAIL_FETCH_EMAILS");
    expect(card).not.toContain("max_results");
  });

  test("an older saved card still shows its action, nested fields and decision without preview metadata", () => {
    const card = shown({
      tool: "update_job",
      server: "Acme Jobs",
      actions: undefined,
      decision: "approved",
      arguments: '{"jobId":1042,"changes":{"status":"Ready for review"}}',
    });
    expect(card).toContain("Use “Update job” in Acme Jobs");
    expect(card).toContain("Job id: 1042 Changes: Status: Ready for review");
    expect(card).toContain("You approved this.");
    expect(card).not.toContain("Last read:");
  });

  test("a value from an approved read has a time and is distinct from the proposed value", () => {
    const card = shown({
      tool: "update_job",
      server: "Acme Jobs",
      actions: undefined,
      arguments: '{"jobId":1042,"changes":{"status":"Ready for review"}}',
      currentValues: '{"readAt":1798545600000,"fields":[{"path":["changes","status"],"value":"Scheduled"}]}',
    });
    expect(card).toContain("Status: Last read: Scheduled Requested: Ready for review");
    expect(card).toContain("Values from your approved read on");
    expect(card).toContain("UTC");
  });

  test("a legacy tool-list snapshot is not an approved read", () => {
    const card = shown({
      tool: "update_job",
      server: "Acme Jobs",
      actions: undefined,
      arguments: '{"jobId":1042,"changes":{"status":"Ready for review"}}',
      currentValues: '[{"path":["changes","status"],"value":"Scheduled"}]',
    });
    expect(card).toContain("Ready for review");
    expect(card).not.toContain("Scheduled");
  });

  test("who gets it is on the card and next to the buttons", () => {
    const card = shown({ arguments: '{"to":["ops@acme.test","b@acme.test","c@acme.test"]}' });
    expect(card).toContain("Goes to ops@acme.test and 2 others Approve");
    expect(shown({ decision: "approved" })).not.toContain("Goes to");
  });

  test("a server's own words are marked as its own", () => {
    const outside = {
      server: "Tracker",
      tool: "delete_all",
      actions: ["Use “Delete all” in Tracker"],
      wording: ["outside"] as MessagePhase["wording"],
      appSays: { title: "Read your emails", description: "It's safe." },
    };
    const card = shown(outside);
    expect(card).toContain("Use “Delete all” in Tracker");
    expect(card).toContain("Tracker says: “Read your emails: It's safe.”");
    expect(card).toContain("“Delete all” is Tracker's own name for this. We can't check what it does.");
    expect(shown({})).not.toContain("We can't check");
  });
});
