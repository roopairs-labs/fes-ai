// @ts-expect-error Bun provides this module to its runner, not the app's tsconfig.
import { afterEach, beforeEach, expect, mock, setSystemTime, test } from "bun:test";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { renderToStaticMarkup } from "react-dom/server";

import { planSentinel } from "@whirl/backend/convex/aiPlans/problems";

import type { ChatMessage } from "@/lib/messages";

/** The status of the reader's own OpenRouter key, when they saved one. */
let ownKey: "invalid" | "unverified" | null = null;

const realConvexReact = await import("convex/react");
mock.module("convex/react", () => ({
  ...realConvexReact,
  useConvexAuth: () => ({ isLoading: false, isAuthenticated: ownKey !== null }),
  useQuery: () => undefined,
  // Optional reads (lib/use-optional-query.ts) come through here.
  useQueries: (requests: { value?: { args: { provider?: string } } }) =>
    ownKey && requests.value?.args.provider ? { value: { key: { status: ownKey } } } : {},
}));

/* The buttons under a finished reply read the person's plan (lib/billing.ts). */
const clerk = { ...(await import("@clerk/nextjs")) };
mock.module("@clerk/nextjs", () => ({ ...clerk, useUser: () => ({ isLoaded: true, isSignedIn: false, user: null }) }));

const { AssistantMessage } = await import("./assistant-message");

/* A reply the free tier refused: the banner says when the count resets on
   the reader's own clock, and offers the reply again once it has. */

const REFUSED_AT = Date.UTC(2026, 11, 27, 18); // 10 AM in Los Angeles
const RESET_AT = Date.UTC(2026, 11, 28);

const testZone = process.env.TZ ?? "UTC";
beforeEach(() => {
  process.env.TZ = "America/Los_Angeles";
});
afterEach(() => {
  ownKey = null;
  setSystemTime();
  process.env.TZ = testZone;
});

function bannerAt(now: number, message: Partial<ChatMessage>): string {
  return htmlAt(now, message).replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
}

function htmlAt(now: number, message: Partial<ChatMessage>, props: { onUseDefault?: () => void } = {}): string {
  setSystemTime(new Date(now));
  return renderToStaticMarkup(
    <AppRouterContext.Provider value={{} as AppRouterInstance}>
      <PathnameContext.Provider value="/thread/abc">
        <AssistantMessage
          message={{
            id: "reply",
            role: "assistant",
            status: "error",
            content: "__FREE_CAP__:user",
            createdAt: REFUSED_AT,
            ...message,
          }}
          onRetry={() => {}}
          {...props}
        />
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
  );
}

test("before the reset it gives the time and the way to keep going", () => {
  const banner = bannerAt(REFUSED_AT, { updatedAt: REFUSED_AT });
  expect(banner).toContain("You're out of free messages for now.");
  expect(banner).toContain("Come back at 4:00 PM, or add your own OpenRouter key");
  expect(banner).toContain("Add my key");
  expect(banner).not.toContain("Try again");
});

test("with a saved key that isn't working, the way to keep going is to check it", () => {
  for (const status of ["invalid", "unverified"] as const) {
    ownKey = status;
    const banner = bannerAt(REFUSED_AT, { updatedAt: REFUSED_AT });
    expect(banner).toContain("Come back at 4:00 PM, or check your OpenRouter key");
    expect(banner).toContain("Check my key");
    expect(banner).not.toMatch(/add (my|your)/i);
  }
});

test("from the reset on it offers the reply again", () => {
  const refused = { updatedAt: REFUSED_AT };
  expect(bannerAt(RESET_AT - 1, refused)).toContain("Come back at 4:00 PM");
  const banner = bannerAt(RESET_AT, refused);
  expect(banner).toContain("Your free messages have reset.");
  expect(banner).toContain("Try again");
  expect(banner).not.toContain("Add my key");
});

test("a retry refused on a later day counts from the refusal, not from the send", () => {
  const nextDay = Date.UTC(2026, 11, 29, 18);
  const banner = bannerAt(nextDay, { createdAt: REFUSED_AT, updatedAt: nextDay });
  expect(banner).toContain("Come back at 4:00 PM, or add your own OpenRouter key");
});

test("other errors keep their own words and their retry", () => {
  const banner = bannerAt(REFUSED_AT, { content: "AI provider error: model timed out." });
  expect(banner).toContain("Something went wrong.");
  expect(banner).toContain("Try again");
  expect(banner).not.toContain("free messages");
});

test("a running reply draws a table once it is one, not as loose text", () => {
  const heading = "| Check | How often |\n";
  // A running reply draws each letter in its own element, so compare without spaces.
  const reply = (status: ChatMessage["status"], content: string) =>
    bannerAt(REFUSED_AT, { status, content }).replaceAll(" ", "");
  expect(reply("streaming", heading)).not.toContain("Check");
  expect(reply("streaming", heading + "|---|---|\n")).toContain("CheckHowoften");
});

test("a reply that met an app with AI turned off says so, and has no retry", () => {
  const reply = (code: string) =>
    htmlAt(REFUSED_AT, {
      status: "complete",
      content: "I couldn't use Acme Jobs.",
      phases: [{ kind: "mcp", server: "Acme Jobs", tool: "find_jobs", ok: false, error: JSON.stringify({ error: { code } }) }],
    });
  const notice = "AI is turned off in Acme Jobs. Ask an admin there to turn it on.";
  expect(reply("AI_OFF")).toContain(notice);
  expect(reply("AI_OFF")).not.toContain("Retry message");
  expect(reply("TIMEOUT")).not.toContain(notice);
  expect(reply("TIMEOUT")).toContain("Retry message");
});

test("a plan that couldn't answer keeps its words and its retry, also after an app with AI turned off", () => {
  const banner = bannerAt(REFUSED_AT, {
    content: planSentinel("chatgpt", "no_answer"),
    phases: [{ kind: "mcp", server: "Acme Jobs", tool: "find_jobs", ok: false, error: JSON.stringify({ error: { code: "AI_OFF" } }) }],
  });
  expect(banner).toContain("We couldn't reach ChatGPT.");
  expect(banner).toContain("Try again");
  expect(banner).toContain("AI is turned off in Acme Jobs.");
});

test("a message whose OpenRouter key is off or gone offers FES AI, and one that was refused doesn't", () => {
  const offered = (problem: string) =>
    htmlAt(REFUSED_AT, { content: `__MODEL_KEY__:${problem}` }, { onUseDefault: () => {} }).includes(
      "Use FES AI for this chat",
    );
  expect(offered("key_paused")).toBe(true);
  expect(offered("key_workspace_off")).toBe(true);
  expect(offered("key_gone")).toBe(true);
  expect(offered("key_invalid")).toBe(false);
});
