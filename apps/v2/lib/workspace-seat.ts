/* Whether the caller may leave a workspace. The server decides
   (membership/members.ts); this only picks what the Team screen draws. No
   React and no Convex imports, so bun tests run it directly. */

import type { AccessMode, TeamMemberRow, TeamRole } from "./team-access";

export type SeatActor = { userId: string; role: TeamRole };

/** Whether the caller has to make someone else an owner before they can leave.
 *  Someone alone has nobody to hand it to, so they can go. */
export function mustHandOver(actor: SeatActor, members: TeamMemberRow[]): boolean {
  if (actor.role !== "owner") return false;
  const others = members.filter((row) => row.userId !== actor.userId);
  return others.length > 0 && !others.some((row) => row.role === "owner");
}

export const HAND_OVER_FIRST = "You're the only owner. Make someone else an owner first.";

/** What the row says to someone alone. The confirmation has the whole warning. */
export const ONLY_ONE_HERE = "You're the only person here, so nobody can open this workspace once you leave.";

/** What leaving costs. While the app is invite only, a person without a seat
 *  can't open any of it, their own chats included. */
export function leaveWarning(mode: AccessMode, alone: boolean): string {
  return `${lostAccess(mode, alone)} Leaving also disconnects your apps.`;
}

function lostAccess(mode: AccessMode, alone: boolean): string {
  if (!alone) {
    const lost = mode === "public" ? "" : ", including your own chats";
    return `You lose access to this workspace right away${lost}. To come back, you need a new invite.`;
  }
  const closed =
    "You're the only person here, so nobody will be able to open this workspace, its orders or its service requests.";
  return mode === "public"
    ? `${closed} To get back in, you have to ask us.`
    : `${closed} To get back in, you have to request access. Your chats stay yours, but you can't open them until you're in a workspace again.`;
}
