/* What the caller may do with their own seat in a workspace: leave it, or
   make a teammate an owner first. The server decides (membership/members.ts);
   this only picks what the Team screen draws. No React and no Convex imports,
   so bun tests run it directly. */

import type { AccessMode, TeamMemberRow, TeamRole } from "./team-access";

export type SeatActor = { userId: string; role: TeamRole };

/** Teammates an owner can make an owner: everyone else who isn't one yet. */
export function ownerCandidates(actor: SeatActor, members: TeamMemberRow[]): TeamMemberRow[] {
  if (actor.role !== "owner") return [];
  return members.filter((row) => row.userId !== actor.userId && row.role !== "owner");
}

export type LeaveBlock = "only_owner" | "only_person";

/** Why the caller can't leave yet, or null. A workspace keeps an owner. */
export function leaveBlock(actor: SeatActor, members: TeamMemberRow[]): LeaveBlock | null {
  if (actor.role !== "owner") return null;
  const others = members.filter((row) => row.userId !== actor.userId);
  if (others.some((row) => row.role === "owner")) return null;
  return others.length > 0 ? "only_owner" : "only_person";
}

export const LEAVE_BLOCK_COPY: Record<LeaveBlock, string> = {
  only_owner: "You're the only owner. Make someone else an owner first.",
  only_person: "You're the only person here, so there's nobody to hand this workspace to.",
};

/** What leaving costs. While the app is invite only, a person without a seat
 *  can't open any of it, their own chats included. */
export function leaveWarning(mode: AccessMode): string {
  const lost = mode === "public" ? "" : ", including your own chats";
  return `You lose access to this workspace right away${lost}. To come back, you need a new invite.`;
}
