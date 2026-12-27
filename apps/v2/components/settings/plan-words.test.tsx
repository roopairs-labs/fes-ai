// @ts-expect-error Bun provides this module to its runner, not the app's tsconfig.
import { afterAll, beforeAll, beforeEach, describe, expect, mock, setSystemTime, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import type { FreeTierStatus } from "@whirl/backend/convex/freeTier/usage";

/* What Usage, Billing and Extra usage say while billing is off. The sections
   run for real; only the Convex, Clerk and Autumn hooks are stood in for, and
   only while this file's tests run. */

let active = false;
let billingOn: boolean;
let status: FreeTierStatus | Error | undefined;

const convex = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...convex,
  useConvexAuth: () => (active ? { isLoading: false, isAuthenticated: true } : convex.useConvexAuth()),
  useQuery: (...args: unknown[]) => (active ? [REPLY] : convex.useQuery(...(args as [never]))),
  useQueries: (requests: Record<string, unknown>) =>
    active
      ? "features" in requests
        ? { features: { billing: billingOn, search: true, memory: true, freeMessagesPerDay: 30 } }
        : { value: status }
      : convex.useQueries(requests as never),
}));
const clerk = { ...(await import("@clerk/nextjs")) };
mock.module("@clerk/nextjs", () => ({
  ...clerk,
  useUser: () => (active ? { isLoaded: true, isSignedIn: true, user: { id: "user_olivia" } } : clerk.useUser()),
}));
const autumn = { ...(await import("autumn-js/react")) };
mock.module("autumn-js/react", () => ({
  ...autumn,
  useCustomer: () =>
    active
      ? { customer: null, isLoading: false, error: new Error("Billing is off, skipping Autumn call") }
      : autumn.useCustomer(),
}));
const catalog = { ...(await import("@/lib/model-catalog")) };
mock.module("@/lib/model-catalog", () => ({
  ...catalog,
  useComposerModels: () => (active ? [{ key: "Fast", name: "Free" }] : catalog.useComposerModels()),
}));

const { UsageSection } = await import("./usage/usage-section");
const { BillingSection } = await import("./billing-section");
const { ExtraUsageSection } = await import("./extra-usage/extra-usage-section");

const NOW = Date.UTC(2026, 11, 27, 18); // 10 AM in Los Angeles
const REPLY = {
  id: "reply",
  threadId: "chat",
  createdAt: NOW - 60_000,
  model: "Fast",
  usageCost: 0.0004,
  extraUsageCost: 0,
  promptContentTokens: 300,
  inputTokens: 5300,
  outputTokens: 200,
  totalTokens: 5500,
};
const ON_FREE: FreeTierStatus = {
  active: true,
  modelKey: "Fast",
  slug: "openai/gpt-5.4-nano",
  members: 1,
  dailyLimit: 30,
  used: 3,
  remaining: 27,
};

const testZone = process.env.TZ ?? "UTC";
beforeAll(() => {
  active = true;
  process.env.TZ = "America/Los_Angeles";
  setSystemTime(new Date(NOW));
});
afterAll(() => {
  active = false;
  process.env.TZ = testZone;
  setSystemTime();
});
beforeEach(() => {
  billingOn = false;
  status = ON_FREE;
});

function words(section: React.ReactElement): string {
  return renderToStaticMarkup(section)
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

describe("billing off", () => {
  test("Usage gives today's count and when it resets, never a plan", () => {
    const usage = words(<UsageSection />);
    expect(usage).toContain("Free messages 27 of 30 left Resets at 4:00 PM");
    expect(usage).not.toMatch(/unlimited|plan\b|included|cost|1 message/i);
  });

  test("Usage in a team says who shares the count and where it comes from", () => {
    status = { ...ON_FREE, members: 3, dailyLimit: 90, used: 35, remaining: 55 };
    const usage = words(<UsageSection />);
    expect(usage).toContain("Free messages 55 of 90 left Shared by 3 people, resets at 4:00 PM");
    expect(usage).toContain("Each person on your team adds 30 a day.");
  });

  test("Usage on someone's own key says there is no daily limit", () => {
    status = { active: false };
    const usage = words(<UsageSection />);
    expect(usage).toContain("Your own OpenRouter key");
    expect(usage).toContain("no daily limit from FES AI");
    expect(usage).not.toMatch(/unlimited|free messages/i);
  });

  test("Usage with free messages turned off points to your own key", () => {
    status = { ...ON_FREE, dailyLimit: 0, used: 0, remaining: 0 };
    const usage = words(<UsageSection />);
    expect(usage).toContain("Replies run on the key you add in Settings > Models.");
    expect(usage).not.toMatch(/0 of 0|free messages/i);
  });

  test("Usage says so when the count can't be read", () => {
    status = new Error("Server Error");
    expect(words(<UsageSection />)).toContain("Couldn't load today's count.");
  });

  test("Billing says there is nothing to pay instead of loading forever", () => {
    const billing = words(<BillingSection />);
    expect(billing).toContain("FES AI is free right now. There are no paid plans.");
    expect(billing).toContain("27 of 30 left");
    expect(billing).not.toMatch(/upgrade|view plans|manage billing/i);
  });

  test("Extra usage says there is nothing to top up", () => {
    const extra = words(<ExtraUsageSection />);
    expect(extra).toContain("FES AI is free right now. There are no paid plans.");
    expect(extra).not.toMatch(/pick a plan|perk/i);
  });
});

test("billing on: nothing is claimed about a plan that hasn't loaded", () => {
  billingOn = true;
  for (const section of [<UsageSection key="usage" />, <BillingSection key="billing" />, <ExtraUsageSection key="extra" />]) {
    expect(words(section)).not.toMatch(/27 of 30|no paid plans|unlimited|no limit|\bleft \b|1 message/i);
  }
});
