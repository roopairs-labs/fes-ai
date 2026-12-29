/* What each role may do in a workspace: for every action, the lowest role
   that may do it. An owner can do everything an admin can, and an admin
   everything a member can.

   Role checks read this table, so changing a value here changes what people
   can do. permissions.test.ts tries every cell through the public functions,
   so the table can't say one thing while the server does another.

   Whether a member may use Orders or Requests at all is a separate switch
   (workspaceModules.ts). Plain data, so the web app can import it too. */

export type Role = "owner" | "admin" | "member";

const RANK: Record<Role, number> = { member: 1, admin: 2, owner: 3 };

export function roleAtLeast(role: Role, min: Role): boolean {
  return RANK[role] >= RANK[min];
}

export const PERMISSIONS = {
  orders: {
    view: "member",
    request: "member",
    /** Withdraw your own request before anyone approves it. */
    cancelOwnRequest: "member",
    approve: "admin",
    decline: "admin",
    /** Someone else's request, or a checkout you approved. */
    cancel: "admin",
    record: "admin",
    ship: "admin",
    deliver: "admin",
    /** Fix a mistyped order number, total, carrier or tracking number. */
    correct: "admin",
    /** Close a bought order as cancelled, lost or refunded, or take that back. */
    setOutcome: "admin",
    /** Settle a checkout whose approver left, or save a total over the
     *  approved limit. */
    reconcile: "owner",
  },
  requests: {
    view: "member",
    create: "member",
    updateOwn: "member",
    updateOthers: "admin",
    /** A completed or cancelled request, your own included. */
    reopen: "admin",
  },
  team: {
    view: "member",
    leave: "member",
    invite: "admin",
    changeRole: "admin",
    remove: "admin",
    renameWorkspace: "admin",
    /** Say whether members may use AI plans and keys of their own. */
    setOwnConnections: "admin",
    /** Invite, promote, demote or remove an owner. */
    manageOwners: "owner",
    /** Turn Orders or Requests on or off for a member. */
    setModules: "admin",
  },
} as const satisfies Record<string, Record<string, Role>>;
