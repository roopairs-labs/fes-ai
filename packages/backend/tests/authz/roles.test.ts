import { describe, expect, test } from "bun:test";

import { useAuthzEnv, type ActorName } from "./lib/backend";
import { Stage, summarize } from "./lib/probe";
import { surface } from "./lib/surface";
import type { World } from "./lib/world";

/* Three separate kinds of admin, and what each one unlocks:

   workspace admin and owner  a seat's role, for their own workspace
   platform admin             FES_PLATFORM_ADMIN_USER_IDS, for access requests
                              and the list of workspaces
   console admin              the role claim on the token, for models, store
                              reviews, Platinum and usage

   Holding one never grants another. For each function the callers listed
   must get past the check, and everyone else must get exactly the refusal
   and leave no trace. A caller who gets past may still be told the
   arguments make no sense; that is not a refusal. */

type Rule = {
  title: string;
  /** Who is tested. The rest hold no seat in Acme, so a workspace rule skips them. */
  callers: readonly ActorName[];
  may: readonly ActorName[];
  refusal: string;
  functions: ReadonlyArray<string | { key: string; name: string; args: (world: World) => Record<string, unknown> }>;
};

const EVERY_ADMIN: readonly ActorName[] = ["member", "admin", "owner", "staff", "platformAdmin"];
const LADDER: readonly ActorName[] = ["member", "admin", "owner"];

const invite = (role: "owner" | "admin" | "member") => ({
  key: "membership/invites:create",
  name: `invite someone as ${role}`,
  args: () => ({ email: "new.hire@authz.test", role }),
});
const setInviteRole = (role: "owner" | "admin") => ({
  key: "membership/invites:setRole",
  name: `make an invite one for an ${role}`,
  args: (world: World) => ({ inviteId: world.invite, role }),
});
const setRole = (whose: "member" | "admin" | "owner", role: "owner" | "admin" | "member") => ({
  key: "membership/members:setRole",
  name: `make the ${whose} ${role === "member" ? "a member" : `an ${role}`}`,
  args: (world: World) => ({ membershipId: world.seats[whose], role }),
});
const removeSeat = (whose: "victim" | "owner") => ({
  key: "membership/members:remove",
  name: whose === "owner" ? "remove the owner" : "remove another member",
  args: (world: World) => ({ membershipId: world.seats[whose] }),
});

const RULES: readonly Rule[] = [
  {
    title: "console admin only",
    callers: EVERY_ADMIN,
    may: ["staff"],
    refusal: "denied Admin access required",
    functions: [
      "admin:getMultiplierConfig",
      "admin:listUsers",
      "admin:resetUsage",
      "admin:setMultiplierConfig",
      "composio:addToolkit",
      "composio:removeToolkit",
      "composio:searchCatalog",
      "integrations:reviewRequest",
      "models:bulkCreate",
      "models:create",
      "models:detect",
      "models:remove",
      "models:setEnabled",
      "models:setLegacy",
      "models:setProviderIcon",
      "models:setTierRestricted",
      "models:update",
      "platinum:approveInterest",
      "platinum:declineInterest",
      "platinum:listInterest",
      "platinum:setAvailability",
      "skills:reviewRequest",
      "slotRewards:reconcile",
    ],
  },
  {
    title: "platform admin only",
    callers: EVERY_ADMIN,
    may: ["platformAdmin"],
    refusal: "denied FORBIDDEN",
    functions: [
      "membership/access:decideRequest",
      "membership/access:listRequests",
      "membership/admin:listWithoutOwnerPage",
      "membership/admin:listWorkspaces",
      "membership/admin:listWorkspacesPage",
      "membership/approvals:cancel",
      "membership/approvals:copyLink",
      "membership/approvals:list",
      "membership/approvals:resend",
    ],
  },
  {
    title: "workspace admins and owners",
    callers: LADDER,
    may: ["admin", "owner"],
    refusal: "denied FORBIDDEN",
    functions: [
      invite("member"),
      invite("admin"),
      "membership/invites:copyLink",
      "membership/invites:list",
      "membership/invites:resend",
      "membership/invites:revoke",
      setInviteRole("admin"),
      setRole("member", "admin"),
      removeSeat("victim"),
      "membership/workspaceSettings:rename",
      "serviceRequests/requests:cancel",
      "workspaceModules:member",
      "workspaceModules:setMember",
    ],
  },
  {
    title: "workspace admins and owners: approve an order",
    callers: LADDER,
    may: ["admin", "owner"],
    refusal: "denied Only a workspace owner or admin can do that.",
    functions: ["procurement:transition"],
  },
  {
    title: "workspace owner only",
    callers: LADDER,
    may: ["owner"],
    refusal: "denied FORBIDDEN",
    functions: [
      invite("owner"),
      setInviteRole("owner"),
      setRole("admin", "owner"),
      setRole("owner", "member"),
      removeSeat("owner"),
      "procurement:reconcile",
    ],
  },
];

/** A platform admin's first action also creates their own seat in Roopairs, and logs it. */
const OWN_SEAT = " | changed memberships: added; workspaceEvents: added";

describe("roles (invite_only)", () => {
  useAuthzEnv("invite_only");

  for (const rule of RULES) {
    test(rule.title, async () => {
      const { entries } = await surface();
      const stage = await Stage.open();
      const wrong: string[] = [];
      for (const target of rule.functions) {
        const { key, name, args } =
          typeof target === "string" ? { key: target, name: target, args: undefined } : target;
        const entry = entries.find((candidate) => candidate.key === key);
        if (!entry) throw new Error(`No function ${key}`);
        for (const caller of rule.callers) {
          const said = summarize(await stage.probe(entry, caller, { args }));
          const line = caller === "platformAdmin" ? said.replace(OWN_SEAT, "") : said;
          const right = rule.may.includes(caller) ? !line.startsWith("denied") : line === rule.refusal;
          if (!right) wrong.push(`${name}, as ${caller}: ${line}`);
        }
      }
      expect(wrong).toEqual([]);
    }, 60_000);
  }
});
