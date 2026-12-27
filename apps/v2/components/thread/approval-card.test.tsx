// @ts-expect-error Bun provides this module to its runner, not the app's tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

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

describe("while the answer is being sent", () => {
  const buttons = (busy: "approved" | "denied") =>
    renderToStaticMarkup(<ApprovalCardView phase={phase} busy={busy} />).match(
      /<button[\s\S]*?<\/button>/g,
    ) ?? [];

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
