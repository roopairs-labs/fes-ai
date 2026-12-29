import { api } from "../../../convex/_generated/api";
import { workspaceBillingTarget } from "../../../convex/billing/workspace";
import { defineArea } from "../lib/cases";
import { NOW } from "../lib/world";

export const billing = defineArea({
  files: ["billing/workspace", "membership/turnAccess", "usageLedger"],
  async seed(ctx, { workspaceId, tag, owner, me }) {
    if (owner !== me) return {};
    await ctx.db.insert("usageCharges", {
      ...workspaceBillingTarget(workspaceId),
      idempotencyKey: `reply-${tag}`,
      feature: "ai_cost",
      amount: 0.01,
      status: "pending",
      attempts: 0,
      nextAttemptAt: NOW,
      source: "assistant_turn",
      createdAt: NOW,
    });
    return {};
  },
  cases: (on) => [
    on.query(api.billing.workspace.view, ({ me }) => ({ expectedSubject: me.userId })),
  ],
  exempt: {
    "autumn:createCustomer": "Uses the provider stand-in in workspace-billing.e2e.ts; reads only the caller's current company, and returns a member-safe projection.",
    "autumn:billingPortal": "Uses the provider stand-in in workspace-billing.e2e.ts; a stale workspace or non-manager cannot open the portal.",
    "autumn:checkout": "Provider calls and the owner/admin precondition are exercised in tests/authz/workspaceBilling.test.ts.",
    "autumn:attach": "Provider calls and the owner/admin precondition are exercised in tests/authz/workspaceBilling.test.ts.",
    "autumn:cancel": "Uses the provider stand-in in workspace-billing.e2e.ts; a member cannot cancel even their own company's plan.",
    "autumn:listProducts": "Signed-out public catalog and authenticated arguments are covered in tests/authz/signedOut.test.ts.",
    "billing/creditsCheckout:start": "Tests grant, no-seat, stale workspace and demotion cases in convex/billing/creditsCheckout.test.ts.",
    "billing/workspace:current": "Internal seat lookup used by the authorized billing actions.",
    "membership/turnAccess:stillAllowed": "Internal. The requested workspace must match the actor's still-active seat; deferredJobs.test.ts tests moves and removal.",
    "membership/turnAccess:threadOwnerStillAllowed": "Internal. The title job checks the owner of its own thread.",
    "membership/turnAccess:endTurnIfAccessLost": "Internal. Closes only the caller's own scheduled stream before provider work.",
    "membership/turnAccess:settleAccessEnded": "Internal. Closes the stream whose scheduled turn was refused.",
    "replyJobs:finalizeAssistantTurn": "Internal job works on its saved stream and charge receipt; workspaceTurn.test.ts covers the payer snapshot.",
    "usageLedger:openCharge": "Internal. Opens or reuses the receipt for the turn's unique idempotency key, not an input from the browser.",
    "usageLedger:claimCharge": "Internal. The saved receipt selects its customer, and only that customer's attempts contend.",
    "usageLedger:chargeReceipt": "Internal. Reads one saved receipt, not reachable through the public API.",
    "usageLedger:finishChargeAttempt": "Internal. Releases the lease on one receipt with the matching attempt token.",
    "usageLedger:markHoldSettled": "Internal. Records what Autumn settled on the receipt with the matching attempt token.",
    "usageLedger:saveExtraPortion": "Internal. Saves the split on one receipt with the matching attempt token.",
    "usageLedger:markChargeSettled": "Internal. Settles the receipt; only its saved message and matching attempt can get a usage update.",
    "usageLedger:markChargeAttemptFailed": "Internal. Updates one receipt's retry state with the matching attempt token.",
    "usageLedger:purgeSettledCharges": "Internal cron retention job applies to closed receipts from all companies.",
    "usageLedger:dueCharges": "Internal cron finds due receipts across companies and never replaces their saved customer.",
    "usageLedger:sweepPendingCharges": "Internal cron sends each due receipt to its saved customer, including older personal receipts.",
  },
});
