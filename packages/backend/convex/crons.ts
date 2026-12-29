import { cronJobs } from "convex/server";

import { internal } from "./_generated/api";
import { SWEEP_INTERVAL_MINUTES } from "./uploads/ownership";

const crons = cronJobs();

// Keep the free-user daily-cost cache warm so the under-composer overload notice
// can show even before a given free user has sent anything this session. A cheap
// PostHog read — no inference, no tokens. The inference path also schedules a
// background refresh when the cached value is stale.
crons.interval(
  "refresh free-user server load",
  { minutes: 10 },
  internal.serverLoad.refresh,
  {},
);

// The stuck-turn reaper: settles assistant messages whose stream handler died
// mid-flight (client disconnect, isolate crash, hung provider) so users get a
// retryable error instead of a shimmer that never ends. Cheap — the in-flight
// statuses it scans are near-empty in steady state.
crons.interval(
  "reap dead assistant turns",
  { minutes: 1 },
  internal.streamWatchdog.sweepStuckAssistantTurns,
  {},
);

// The billing backstop: retries every charge Autumn hasn't confirmed yet (see
// convex/usageLedger.ts). One indexed read and nothing else when the ledger is
// clean, which is the normal state — it only does work after Autumn was slow,
// errored, or an isolate went away mid-charge.
crons.interval(
  "settle pending usage charges",
  { minutes: 1 },
  internal.usageLedger.sweepPendingCharges,
  {},
);

// Re-read which OpenRouter models have zero-retention endpoints. A locked
// chat may only run one of these, so the list going stale narrows what they
// can use; it going missing closes them entirely, which is why the refresh
// leaves the last good answer in place on failure.
crons.interval(
  "refresh zero-retention models",
  { hours: 6 },
  internal.zeroRetention.refresh,
  {},
);

// Backfill shelf categories for store listings the approval hook missed
// (admin-added Composio extensions, pre-category rows). A no-op — not even a
// model call — when everything is already categorized.
crons.interval(
  "categorize store listings",
  { hours: 6 },
  internal.storeCategorize.categorizeStore,
  {},
);

// Names, logos and categories for the curated Connectors list. A no-op
// without COMPOSIO_API_KEY.
crons.interval(
  "sync composio catalog",
  { hours: 24 },
  internal.connectors.sync.syncCatalog,
  {},
);

// Re-kick Composio cleanup runs that died before settling (connectors/rows.ts
// sweepCleanup). Bounded and lease-guarded.
crons.interval(
  "sweep composio cleanup",
  { minutes: 10 },
  internal.connectors.rows.sweepCleanup,
  {},
);

// The same for revoking direct sign-ins after someone's seat ended
// (connectors/signInRevoke.ts).
crons.interval(
  "sweep ended sign-ins",
  { minutes: 10 },
  internal.connectors.signInRevoke.sweep,
  {},
);

// Clear expired sign-ins to people's own AI plans, and pick up revokes that
// died (aiPlans/sweep.ts).
crons.interval(
  "sweep ai plan sign-ins",
  { minutes: 10 },
  internal.aiPlans.sweep.run,
  {},
);

// Forget applied Composio webhook ids after a day (see connectors/webhooks.ts).
crons.interval(
  "sweep composio webhook ids",
  { hours: 1 },
  internal.connectors.webhooks.sweepProcessed,
  {},
);

// Drop manufacturer_locator cache rows past their 24 h (fes/locatorStore.ts).
crons.interval(
  "sweep manufacturer locator cache",
  { hours: 6 },
  internal.fes.locatorStore.sweepCache,
  {},
);

// Drop free-tier message counters older than a week (freeTier/usage.ts).
// Only today's rows are ever read; the rest is history nobody needs.
crons.daily(
  "prune free-tier counters",
  { hourUTC: 1, minuteUTC: 15 },
  internal.freeTier.usage.pruneFreeUsage,
  {},
);

// Agent approval rows that can no longer be answered or used (24 hours for
// an unanswered card, plus the 30 minute window of an approval). They hold
// plaintext tool arguments, so they don't linger.
crons.interval(
  "prune expired agent approvals",
  { hours: 1 },
  internal.agentApprovals.pruneExpiredApprovals,
  {},
);

// Processed Clerk webhook ids are only needed to drop redeliveries. Clerk can
// replay a message for 30 days, so they are kept for 35.
crons.interval(
  "prune clerk webhook events",
  { hours: 1 },
  internal.membership.emailVerification.pruneWebhookEvents,
  {},
);

// Sign-in passes from host apps, an hour after they expired
// (hostApps/signIn.ts). None are saved while FES_HOST_APPS is unset.
crons.interval(
  "prune used host app passes",
  { hours: 1 },
  internal.hostApps.signIn.pruneUsed,
  {},
);

// Uploads never attached to anything within a day (a chip removed before
// send, a tab closed mid-draft, a failed voice clip), plus spent upload
// tickets. Bounded per run; see convex/uploads/ownership.ts.
crons.interval(
  "sweep orphan uploads",
  { minutes: SWEEP_INTERVAL_MINUTES },
  internal.uploads.ownership.sweepOrphans,
  {},
);

export default crons;
