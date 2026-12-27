// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import type { TeamMemberRow, TeamRole } from "./team-access";
import { leaveBlock, leaveWarning, ownerCandidates } from "./workspace-seat";

const row = (userId: string, role: TeamRole): TeamMemberRow => ({
  membershipId: `seat-${userId}`,
  userId,
  email: `${userId}@acme.test`,
  role,
});
const ids = (rows: TeamMemberRow[]) => rows.map((member) => member.userId);

describe("ownerCandidates", () => {
  const team = [row("ann", "owner"), row("olga", "owner"), row("bob", "admin"), row("cat", "member")];

  test("an owner can pick any teammate who isn't an owner yet, never themself", () => {
    expect(ids(ownerCandidates({ userId: "ann", role: "owner" }, team))).toEqual(["bob", "cat"]);
  });

  test("admins and members can't hand out ownership", () => {
    expect(ownerCandidates({ userId: "bob", role: "admin" }, team)).toEqual([]);
    expect(ownerCandidates({ userId: "cat", role: "member" }, team)).toEqual([]);
  });
});

describe("leaveBlock", () => {
  test("members and admins can always leave", () => {
    const team = [row("ann", "owner"), row("bob", "admin"), row("cat", "member")];
    expect(leaveBlock({ userId: "bob", role: "admin" }, team)).toBeNull();
    expect(leaveBlock({ userId: "cat", role: "member" }, team)).toBeNull();
  });

  test("an owner can leave while another owner stays", () => {
    expect(leaveBlock({ userId: "ann", role: "owner" }, [row("ann", "owner"), row("olga", "owner")])).toBeNull();
  });

  test("the only owner has to hand over first", () => {
    expect(leaveBlock({ userId: "ann", role: "owner" }, [row("ann", "owner"), row("bob", "admin")])).toBe("only_owner");
  });

  test("someone alone in their workspace has nobody to hand it to", () => {
    expect(leaveBlock({ userId: "ann", role: "owner" }, [row("ann", "owner")])).toBe("only_person");
  });
});

describe("leaveWarning", () => {
  test("invite only: leaving closes the whole app, your own chats too", () => {
    expect(leaveWarning("invite_only")).toBe(
      "You lose access to this workspace right away, including your own chats. To come back, you need a new invite.",
    );
  });

  test("open product: your own chats stay, so it doesn't say you lose them", () => {
    expect(leaveWarning("public")).toBe(
      "You lose access to this workspace right away. To come back, you need a new invite.",
    );
  });
});
