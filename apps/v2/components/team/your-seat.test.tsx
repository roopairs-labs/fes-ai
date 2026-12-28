// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import type { TeamMemberRow } from "@/lib/team-access";
import { HAND_OVER_FIRST, ONLY_ONE_HERE, type SeatActor } from "@/lib/workspace-seat";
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
      onLeave={async () => {}}
    />,
  );
  const leave = /<button[^>]*>Leave<\/button>/.exec(markup)?.[0] ?? "";
  return {
    text: markup.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " "),
    leaveShown: leave !== "",
    leaveDisabled: / disabled=""/.test(leave),
  };
}

describe("your place in the workspace", () => {
  test("the only owner is told to hand over first", () => {
    const out = seat({ userId: "ann", role: "owner" }, [OWNER, ADMIN, MEMBER]);
    expect(out.leaveDisabled).toBe(true);
    expect(out.text).toContain(HAND_OVER_FIRST);
  });

  test("with a second owner, an owner can leave", () => {
    const out = seat({ userId: "ann", role: "owner" }, [OWNER, SECOND_OWNER]);
    expect(out.leaveShown).toBe(true);
    expect(out.leaveDisabled).toBe(false);
  });

  test("an owner with no teammates can leave, and is told that nobody can open it after that", () => {
    const out = seat({ userId: "ann", role: "owner" }, [OWNER]);
    expect(out.leaveShown).toBe(true);
    expect(out.leaveDisabled).toBe(false);
    expect(out.text).toContain(ONLY_ONE_HERE);
  });

  test("admins and members can leave", () => {
    for (const actor of [ADMIN, MEMBER]) {
      const out = seat(actor, [OWNER, ADMIN, MEMBER]);
      expect(out.leaveShown).toBe(true);
      expect(out.leaveDisabled).toBe(false);
      expect(out.text).toContain("Your own saved chats stay in your account. You can open them again once you're in a workspace.");
    }
  });
});
