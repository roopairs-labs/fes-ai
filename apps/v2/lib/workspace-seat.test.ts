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
  test("invite only: leaving closes the whole app, your own chats too", () => {
    expect(leaveWarning("invite_only", false)).toBe(
      "You lose access to this workspace right away, including your own chats. To come back, you need a new invite. Leaving also disconnects your apps.",
    );
  });

  test("open product: your own chats stay, so it doesn't say you lose them", () => {
    expect(leaveWarning("public", false)).toBe(
      "You lose access to this workspace right away. To come back, you need a new invite. Leaving also disconnects your apps.",
    );
  });

  test("alone: nobody is left to open it or to send an invite", () => {
    expect(leaveWarning("invite_only", true)).toBe(
      "You're the only person here, so nobody will be able to open this workspace, its orders or its service requests. To get back in, you have to request access. Your chats stay yours, but you can't open them until you're in a workspace again. Leaving also disconnects your apps.",
    );
    expect(leaveWarning("public", true)).toBe(
      "You're the only person here, so nobody will be able to open this workspace, its orders or its service requests. To get back in, you have to ask us. Leaving also disconnects your apps.",
    );
  });
});
