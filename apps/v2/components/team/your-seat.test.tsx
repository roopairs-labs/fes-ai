// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import type { TeamMemberRow } from "@/lib/team-access";
import { LEAVE_BLOCK_COPY, type SeatActor } from "@/lib/workspace-seat";
import { YourSeat } from "./your-seat";

const OWNER: TeamMemberRow = { membershipId: "m1", userId: "ann", email: "ann@acme.test", name: "Ann", role: "owner" };
const SECOND_OWNER: TeamMemberRow = { membershipId: "m2", userId: "olga", email: "olga@acme.test", role: "owner" };
const ADMIN: TeamMemberRow = { membershipId: "m3", userId: "bob", email: "bob@acme.test", name: "Bob", role: "admin" };
const MEMBER: TeamMemberRow = { membershipId: "m4", userId: "cat", email: "cat@acme.test", name: null, role: "member" };

function seat(actor: SeatActor, members: TeamMemberRow[]) {
  const markup = renderToStaticMarkup(
    <YourSeat
      workspaceName="Acme HVAC"
      mode="invite_only"
      members={members}
      actor={actor}
      onMakeOwner={async () => {}}
      onLeave={async () => {}}
    />,
  );
  const leave = /<button[^>]*>Leave<\/button>/.exec(markup)?.[0] ?? "";
  return {
    markup,
    text: markup.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " "),
    offersOwnership: markup.includes('aria-label="Person to make an owner"'),
    leaveShown: leave !== "",
    leaveDisabled: / disabled=""/.test(leave),
  };
}

describe("your place in the workspace", () => {
  test("the only owner is told to hand over first, and can pick any teammate", () => {
    const out = seat({ userId: "ann", role: "owner" }, [OWNER, ADMIN, MEMBER]);
    expect(out.offersOwnership).toBe(true);
    expect(out.markup).toContain('value="m3"');
    expect(out.markup).toContain('value="m4"');
    expect(out.markup).not.toContain('value="m1"');
    expect(out.leaveDisabled).toBe(true);
    expect(out.text).toContain(LEAVE_BLOCK_COPY.only_owner);
  });

  test("with a second owner, an owner can leave", () => {
    const out = seat({ userId: "ann", role: "owner" }, [OWNER, SECOND_OWNER]);
    expect(out.leaveShown).toBe(true);
    expect(out.leaveDisabled).toBe(false);
    expect(out.offersOwnership).toBe(false); // everyone else already owns it
  });

  test("an owner with no teammates can't leave and is told why", () => {
    const out = seat({ userId: "ann", role: "owner" }, [OWNER]);
    expect(out.offersOwnership).toBe(false);
    expect(out.leaveDisabled).toBe(true);
    expect(out.text).toContain(LEAVE_BLOCK_COPY.only_person);
  });

  test("admins and members can leave but never hand out ownership", () => {
    for (const actor of [ADMIN, MEMBER]) {
      const out = seat(actor, [OWNER, ADMIN, MEMBER]);
      expect(out.offersOwnership).toBe(false);
      expect(out.leaveShown).toBe(true);
      expect(out.leaveDisabled).toBe(false);
      expect(out.text).toContain("including your own chats. To come back, you need a new invite.");
    }
  });
});
