// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import type { ApprovedRow } from "@/lib/team-api";
import { ApprovedList } from "./approved-list";

const noop = async () => {};
const DAY = 24 * 60 * 60 * 1000;

function approved(fields: Partial<ApprovedRow> = {}, emailOn = true) {
  const now = Date.now();
  const person: ApprovedRow = {
    requestId: "r1" as ApprovedRow["requestId"],
    name: "Dana Ortiz",
    workspaceName: "Dana's Diner",
    inviteId: "i1" as ApprovedRow["inviteId"],
    email: "dana@diner.test",
    role: "owner",
    status: "valid",
    createdAt: now - DAY,
    sentAt: now - DAY,
    expiresAt: now + 13 * DAY,
    delivery: { state: "sent", at: now - DAY },
    alreadyMember: false,
    ...fields,
  };
  const markup = renderToStaticMarkup(
    <ApprovedList people={[person]} emailOn={emailOn} onResend={noop} onCancel={noop} getLink={async () => "x"} />,
  );
  const text = markup.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
  return { markup, text, buttons: [...markup.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map(([, label]) => label.replace(/<[^>]+>/g, "")) };
}

describe("people our staff approved who haven't joined", () => {
  test("says who they are, where they're going, as what, and what can be done", () => {
    const { markup, text, buttons } = approved();
    expect(text).toMatch(/Dana Ortiz Invited dana@diner\.test Dana's Diner Sent \w+ \d+ Owner/);
    expect(buttons).toEqual(["Resend", "Copy link", "Cancel"]);
    expect(markup).toContain('aria-label="Cancel the invite for dana@diner.test"');
  });

  test("a role is only shown: another one means approving again", () => {
    const { markup, text } = approved({ role: "member" });
    expect(text).toContain("Member");
    expect(markup).not.toContain("Role for");
  });

  test("without email it never reads as sent, and the link is there to pass on", () => {
    const { text, buttons } = approved({ delivery: { state: "not_sent" } }, false);
    expect(text).toContain("Email isn't set up, so send them the link.");
    expect(text).not.toContain("Sent ");
    expect(buttons).toEqual(["Copy link", "Cancel"]);
  });

  test("one that ran out can be sent again or cancelled", () => {
    const { text, buttons } = approved({ status: "expired", expiresAt: Date.now() - DAY });
    expect(text).toContain("Dana Ortiz Expired");
    expect(buttons).toEqual(["Resend", "Cancel"]);
  });
});
