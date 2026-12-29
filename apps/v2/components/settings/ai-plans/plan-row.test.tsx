// @ts-expect-error Bun provides this module to its runner, not the app's tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import type { AiPlanView } from "@whirl/backend/convex/aiPlans/connections";
import { planNotice } from "@whirl/backend/convex/aiPlans/notice";
import { Dialog } from "@/components/ui/dialog";
import { ConnectForm } from "./connect-dialog";
import { PlanRow } from "./plan-row";
import { minutesAndSeconds, planAnnouncement, resetTime } from "./plan-words";

const nothing = () => {};
const render = (plan: AiPlanView) =>
  renderToStaticMarkup(<PlanRow plan={plan} onConnect={nothing} onCancel={nothing} onDisconnect={nothing} />);

/** The text someone reads, without the markup. */
const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

/** The name of everything that can be worked, in the order Tab reaches it. */
const controls = (html: string) =>
  [...html.matchAll(/<(button|a|input)\b([^>]*?)(\/>|>([\s\S]*?)<\/\1>)/g)].map(
    ([, , attributes, , inside]) => attributes!.match(/aria-label="([^"]*)"/)?.[1] ?? words(inside ?? "").trim(),
  );

const HOUR = 60 * 60_000;
const chatgpt = { provider: "chatgpt" } as const;
const waiting: AiPlanView = {
  ...chatgpt,
  status: "waiting",
  userCode: "ABCD-1234",
  verificationUrl: "https://example.test/activate",
  expiresAt: Date.now() + 15 * 60_000,
};

describe("a plan's row", () => {
  test.each<[string, AiPlanView, string, string[]]>([
    ["not connected", { ...chatgpt, status: "not_connected" }, "Not connected", ["Connect ChatGPT"]],
    ["waiting", waiting, "Waiting for you to sign in", ["Your ChatGPT code", "Copy", "Open sign-in page", "Cancel"]],
    ["failed", { ...chatgpt, status: "failed", reason: "denied" }, "Sign-in failed. ChatGPT didn't approve the sign-in.", ["Try again with ChatGPT"]],
    ["connected", { ...chatgpt, status: "connected", label: "Plus", connectedAt: 1 }, "Connected · Plus", ["Disconnect ChatGPT"]],
    ["limit reached", { ...chatgpt, status: "connected", label: "Plus", connectedAt: 1, limitedUntil: Date.now() + HOUR }, "Limit reached until ", ["Disconnect ChatGPT"]],
    ["sign in again", { ...chatgpt, status: "needs_reconnect" }, "Sign in again to keep using this plan.", ["Reconnect ChatGPT", "Disconnect ChatGPT"]],
  ])("%s: says so in words, and everything in it can be reached by keyboard", (_: string, plan: AiPlanView, says: string, named: string[]) => {
    const html = render(plan);
    expect(html).toContain('aria-label="ChatGPT plan"');
    expect(words(html)).toContain(says);
    expect(controls(html)).toEqual(named);
    expect(html).not.toContain('tabindex="-1"');
    expect(html).not.toContain("—");
  });

  test("a limit that has passed reads as connected", () => {
    const html = render({ ...chatgpt, status: "connected", connectedAt: 1, limitedUntil: Date.now() - 1000 });
    expect(words(html)).toContain("Connected");
    expect(words(html)).not.toContain("Limit reached");
  });

  test.each([
    ["expired", "The code ran out before you signed in."],
    ["unavailable", "We couldn't finish signing in to Grok."],
  ] as const)("a sign-in that %s says why", (reason: "expired" | "unavailable", says: string) => {
    expect(words(render({ provider: "grok", status: "failed", reason }))).toContain(says);
  });

  test("while waiting it shows the code and the time left, and where ChatGPT allows it", () => {
    const html = render(waiting);
    expect(html).toContain('value="ABCD-1234"');
    expect(words(html)).toMatch(/1[45]:\d\d left/);
    expect(words(html)).toContain("ChatGPT Settings &gt; Security");
    expect(html).toContain('href="https://example.test/activate"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(words(render({ ...waiting, provider: "grok" }))).not.toContain("Security");
  });

  test("has a place for screen readers to hear changes, quiet on arrival", () => {
    expect(render(waiting)).toContain('<p role="status" class="sr-only"></p>');
    expect(planAnnouncement(waiting)).toContain("A B C D - 1 2 3 4");
  });
});

describe("the notice", () => {
  const form = () =>
    renderToStaticMarkup(
      <Dialog open>
        <ConnectForm provider="claude" onConnect={async () => {}} onDone={nothing} onCancel={nothing} />
      </Dialog>,
    );

  test("shows the words the server saves, one box, and Continue off until it's ticked", () => {
    const html = form();
    const { paragraphs, agreement } = planNotice("claude");
    for (const line of [...paragraphs, agreement]) expect(words(html)).toContain(line);
    expect(html.match(/type="checkbox"/g)).toHaveLength(1);
    expect(html.match(/<button[^>]*type="submit"[^>]*disabled[^>]*>Continue/g)).toHaveLength(1);
  });
});

test("times are written for people", () => {
  expect(minutesAndSeconds(14 * 60_000 + 4_200)).toBe("14:05");
  const noon = new Date(2027, 0, 3, 12).getTime();
  expect(resetTime(noon, noon - HOUR)).not.toContain("Jan");
  expect(resetTime(noon, noon - 48 * HOUR)).toContain("Jan 3");
});
