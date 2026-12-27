// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import type { TeamRole } from "@/lib/team-access";
import type { InviteRow } from "@/lib/team-api";
import { InvitedList } from "./invited-list";

const noop = async () => {};
const DAY = 24 * 60 * 60 * 1000;

function invited(role: TeamRole, fields: Partial<InviteRow> = {}, emailOn = true) {
  const now = Date.now();
  const invite: InviteRow = {
    inviteId: "i1" as InviteRow["inviteId"],
    email: "dee@acme.test",
    role: "member",
    status: "valid",
    createdAt: now - DAY,
    sentAt: now - DAY,
    expiresAt: now + 13 * DAY,
    delivery: { state: "sent", at: now - DAY },
    alreadyMember: false,
    ...fields,
  };
  const markup = renderToStaticMarkup(
    <InvitedList
      invites={[invite]}
      role={role}
      emailOn={emailOn}
      onSetRole={noop}
      onResend={noop}
      onCancel={noop}
      getLink={async () => "x"}
    />,
  );
  return {
    markup,
    text: markup.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " "),
  };
}

describe("people who were invited", () => {
  test("an open invite reads as invited, with its date, role and every action", () => {
    const { markup, text } = invited("admin");
    expect(text).toContain("dee@acme.test Invited Sent ");
    expect(markup).toContain('aria-label="Role for dee@acme.test: Member"');
    for (const action of ["Resend", "Copy link", "Cancel"]) expect(text).toContain(action);
    expect(markup).toContain('aria-label="Cancel the invite for dee@acme.test"');
  });

  test("while its email is on the way, it can't be sent again", () => {
    const { markup, text } = invited("admin", { delivery: { state: "sending" } });
    expect(text).toContain("Sending the email…");
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>Resend<\/button>/);
  });

  test("an owner's invite is only text for an admin", () => {
    const { markup, text } = invited("admin", { role: "owner" });
    expect(markup).not.toContain("<button");
    expect(text).toContain("Owner");
    expect(text).toContain("Only an owner can change this invite.");
  });

  test("an old invite to someone who joined says so, and can only be cancelled", () => {
    const { markup, text } = invited("owner", { alreadyMember: true });
    expect(text).toContain("Already a member, so you can cancel this.");
    expect(markup.match(/<button/g)).toHaveLength(1);
  });

  test("without email, an expired one is renewed instead of resent", () => {
    const { text } = invited("admin", { status: "expired", expiresAt: Date.now() - DAY }, false);
    expect(text).toContain("Expired");
    expect(text).toContain("Renew");
    expect(text).not.toContain("Resend");
    expect(text).not.toContain("Copy link");
  });
});
