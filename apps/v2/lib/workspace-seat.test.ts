// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import type { TeamMemberRow, TeamRole } from "./team-access";
import { leaveWarning, mustHandOver } from "./workspace-seat";

const row = (userId: string, role: TeamRole): TeamMemberRow => ({
  membershipId: `seat-${userId}`,
  userId,
  email: `${userId}@acme.test`,
  role,
});

describe("mustHandOver", () => {
  test("members and admins can always leave", () => {
    const team = [row("ann", "owner"), row("bob", "admin"), row("cat", "member")];
    expect(mustHandOver({ userId: "bob", role: "admin" }, team)).toBe(false);
    expect(mustHandOver({ userId: "cat", role: "member" }, team)).toBe(false);
  });

  test("an owner can leave while another owner stays", () => {
    expect(mustHandOver({ userId: "ann", role: "owner" }, [row("ann", "owner"), row("olga", "owner")])).toBe(false);
  });

  test("the only owner has to hand over first", () => {
    expect(mustHandOver({ userId: "ann", role: "owner" }, [row("ann", "owner"), row("bob", "admin")])).toBe(true);
  });

  test("someone alone in their workspace has nobody to hand it to, so they can leave", () => {
    expect(mustHandOver({ userId: "ann", role: "owner" }, [row("ann", "owner")])).toBe(false);
  });
});

describe("leaveWarning", () => {
  test("invite only: saved chats stay in the account but a new seat is needed to open them", () => {
    expect(leaveWarning("invite_only", false)).toBe(
      "You lose access to this workspace right away. Your own saved chats stay in your account. You can open them again once you're in a workspace. To rejoin this workspace, you need a new invite. Leaving also disconnects your apps. Any model keys you saved are deleted.",
    );
  });

  test("open product: saved chats stay available", () => {
    expect(leaveWarning("public", false)).toBe(
      "You lose access to this workspace right away. Your own saved chats stay in your account. To rejoin this workspace, you need a new invite. Leaving also disconnects your apps. Any model keys you saved are deleted.",
    );
  });

  test("alone: nobody is left to open it or to send an invite", () => {
    expect(leaveWarning("invite_only", true)).toBe(
      "You're the only person here, so nobody will be able to open this workspace, its orders or its service requests. Your own saved chats stay in your account. You can open them again once you're in a workspace. To rejoin this workspace, you have to request access. Leaving also disconnects your apps. Any model keys you saved are deleted.",
    );
    expect(leaveWarning("public", true)).toBe(
      "You're the only person here, so nobody will be able to open this workspace, its orders or its service requests. Your own saved chats stay in your account. To rejoin this workspace, you have to ask us. Leaving also disconnects your apps. Any model keys you saved are deleted.",
    );
  });
});
