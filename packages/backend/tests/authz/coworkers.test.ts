import { describe, expect, test } from "bun:test";

import { useAuthzEnv, type AccessMode, type ActorName } from "./lib/backend";
import { Stage } from "./lib/probe";
import { publicFunctions } from "./lib/surface";

/* One member's private rows against the people around them: another member,
   an admin and the owner of the same workspace, and in public mode also
   signed-in people with no seat. Every public function is called with
   arguments aimed at that member's rows. What a workspace shares, and what
   its admins may change, is listed here; anything else that shows or
   changes a row the caller doesn't own, or schedules a job or sends a
   request about that member, fails. Callers seated in another workspace
   are in tests/isolation. */

const CALLERS: Record<AccessMode, readonly ActorName[]> = {
  invite_only: ["member", "admin", "owner"],
  public: ["member", "admin", "owner", "pending", "removed"],
};

const COWORKERS: readonly ActorName[] = ["member", "admin", "owner"];
const ADMINS: readonly ActorName[] = ["admin", "owner"];

type Shared = {
  by: readonly ActorName[] | "anyone";
  /** The table whose rows the answer may carry. */
  sees?: string;
  /** What the call may do to a seeded row, or say about its owner. */
  changes?: readonly string[];
};

/** The workspace's audit log names whoever a change was about. */
const LOGGED = "workspaceEvents: added (names the victim)";

const SHARED: Readonly<Record<string, Shared>> = {
  // The workspace log of orders and service requests.
  "procurement:listOrders": { by: COWORKERS, sees: "purchaseOrders" },
  "procurement:orderById": { by: COWORKERS, sees: "purchaseOrders" },
  "serviceRequests/requests:get": { by: COWORKERS, sees: "serviceRequests" },
  "serviceRequests/requests:list": { by: COWORKERS, sees: "serviceRequests" },
  "serviceRequests/requests:listPage": { by: COWORKERS, sees: "serviceRequests" },
  // Who is in the workspace, and which modules each may use. Inviting someone
  // who is already in it is refused, naming the address that was typed.
  "membership/members:list": { by: COWORKERS, sees: "people" },
  "membership/invites:create": { by: ["owner"], sees: "people" },
  "workspaceModules:setMember": { by: ADMINS, changes: ["workspaceModules: changed", LOGGED] },
  // What owners and admins do to other people's rows (roles.test.ts).
  "membership/invites:copyLink": { by: ADMINS, changes: ["inviteLinks: added (names the victim)"] },
  "membership/invites:list": { by: ADMINS, sees: "people" },
  "membership/invites:resend": { by: ADMINS, changes: ["invites: changed"] },
  "membership/invites:revoke": { by: ADMINS, changes: ["invites: changed"] },
  "membership/invites:setRole": { by: ["owner"], changes: ["invites: changed"] },
  // Removing someone also disconnects their apps (connectors/seatEnd.ts) and
  // their AI plans (aiPlans/end.ts), and deletes their saved model keys
  // (modelKeys/end.ts).
  "membership/members:remove": {
    by: ADMINS,
    changes: [
      "memberships: changed",
      LOGGED,
      "mcpServers: removed",
      "mcpOAuthFlows: removed",
      "integrationScanFlows: removed",
      "composioCleanup: added (names the victim)",
      "endedSignIns: added (names the victim)",
      "aiPlanConnections: removed",
      "aiPlanSignIns: removed",
      "aiPlanRevocations: added (names the victim)",
      "aiPlanOrders: removed",
      "userModelKeys: removed",
      "modelKeyRemovals: added (names the victim)",
      "modelKeyRemovals: changed",
    ],
  },
  "membership/members:setRole": { by: ["owner"], changes: ["memberships: changed", LOGGED] },
  "membership/workspaceSettings:rename": { by: ADMINS, changes: ["workspaces: changed"] },
  "procurement:transition": { by: ADMINS, changes: ["purchaseOrders: changed"] },
  "serviceRequests/requests:cancel": { by: ADMINS, changes: ["serviceRequests: changed"] },
  // The workspace the caller used to be in, and their own access request.
  "membership/access:me": { by: ["removed"], sees: "workspaces" },
  "membership/access:requestAccess": { by: ["pending"], changes: ["accessRequests: changed"] },
  // Product-wide settings.
  "deployment:current": { by: "anyone", sees: "deployment" },
  "freeTier/usage:status": { by: "anyone", sees: "models" },
  "models:tierAccess": { by: "anyone", sees: "tierAccess" },
};

/** Lines that touch a row that was already there, or point a new one at the member. */
const touchesSeeded = (line: string) => /: (changed|removed)$|names the victim/.test(line);

for (const mode of ["invite_only", "public"] as const) {
  describe(`a member's private rows (${mode})`, () => {
    useAuthzEnv(mode);

    for (const caller of CALLERS[mode]) {
      for (const full of [false, true]) {
        test(`${caller} can't reach them (${full ? "every" : "required"} field)`, async () => {
          const stage = await Stage.open({ full });
          const wrong: string[] = [];
          for (const entry of await publicFunctions()) {
            const result = await stage.probe(entry, caller, { allArgs: full });
            const listed = SHARED[entry.key];
            const mayTouch = listed && (listed.by === "anyone" || listed.by.includes(caller));
            const shared: Partial<Shared> = mayTouch ? listed : {};
            const seen = result.markers.filter((marker) => marker.split(".")[0] !== shared.sees);
            const touched = result.changed.filter((line) => touchesSeeded(line) && !shared.changes?.includes(line));
            if (seen.length) wrong.push(`${entry.key} shows ${seen.join(", ")}`);
            if (touched.length) wrong.push(`${entry.key} did ${touched.join("; ")}`);
            for (const sent of result.aboutVictim) wrong.push(`${entry.key} sent ${sent.slice(0, 200)}`);
          }
          expect(wrong).toEqual([]);
        }, 60_000);
      }
    }
  });
}
