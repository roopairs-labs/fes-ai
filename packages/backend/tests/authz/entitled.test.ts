import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { emailOf, PEOPLE, PLAN_CHECK, useAuthzEnv, type PersonName } from "./lib/backend";
import { Stage, type ProbeResult } from "./lib/probe";
import { CONVEX_DIR, publicFunctions } from "./lib/surface";
import { stable } from "./lib/world";

/* The other half of the sweeps. A refusal says something only when the same
   call gets further for someone else, so here every public function is
   called by the people it is for: the person whose rows it is aimed at, then
   each kind of admin. One of them has to see or change a seeded row, get
   through to the outside service that holds the data, or be told something
   that another member isn't. Functions the sweeps' arguments can't do that
   for are listed with the reason. */

const ADMINS: readonly PersonName[] = ["admin", "owner", "staff", "platformAdmin"];

const LISTED: Readonly<Record<string, readonly string[]>> = {
  // The same for everyone, or only the caller's own.
  "nothing private to reach": [
    "admin:getActiveMultiplier",
    "admin:isAdmin",
    "customSkills:addSkill",
    "features:get",
    "folders:createFolder",
    "funnel:recordPaidPlan",
    "integrations:generateUploadUrl",
    "lockedThreads:createLockedThread",
    "models:listEnabled",
    "platinum:availability",
    "procurement:request",
    "serverLoad:getServerLoad",
    "slots:shop",
    "zeroRetention:lockedModels",
  ],
  "reached in tests/authz/owners.test.ts": [
    "artifactData:runChartBinding",
    "messages:getStreamBody",
    "threads:purgeIncognito",
  ],
  "reached in tests/authz/stores.test.ts": [
    "composio:listAdded",
    "integrationStore:listStore",
    "integrationStore:listSuggested",
    "skillStore:listStore",
  ],
  "reached in tests/authz/noSeat.test.ts": ["membership/access:requestAccess"],
  "reached in tests/authz/routes.test.ts": ["messages:generateAttachmentUploadUrl"],
  "reached in tests/authz/workspaceBilling.test.ts": ["autumn:attach", "autumn:checkout", "billing/workspace:view"],
  "reached in convex/agentKit/agents.test.ts": ["agents:threadAgent"],
  "reached in convex/appRecords/appRecords.test.ts": ["appRecords/attachment:forOwner"],
  "reached in convex/billing/creditsCheckout.test.ts": ["billing/creditsCheckout:start"],
  "reached in convex/chat/storeSearchCard.test.ts": ["storeSearch:fromCard"],
  "reached in convex/connectors/browse.test.ts": ["connectors/browse:page", "connectors/browse:search"],
  "reached in convex/connectors/connectors.test.ts": [
    "connectors/flow:completeVerifiedAuth",
    "connectors/overview:dismissRevocation",
    "connectors/overview:overview",
  ],
  "reached in convex/connectors/pastedKey.test.ts": ["connectors/finish:finishConnection"],
  "reached in convex/hostApps/sessions.test.ts": ["hostApps/sessions:begin", "hostApps/sessions:expectTicket"],
  "reached in convex/hostApps/signIn.test.ts": ["hostApps/signIn:redeem"],
  "reached in convex/membership/approvals.test.ts": ["membership/access:askAgain"],
  "reached in convex/membership/customServerSignIn.test.ts": ["mcpOAuthFlow:finishOAuth"],
  "reached in convex/membership/membership.test.ts": ["membership/invites:accept", "membership/invites:preview"],
  "reached in convex/membership/pagination.test.ts": ["threads:runningThreadIds"],
  "reached in convex/membership/scanSignIn.test.ts": ["integrationScan:finishScanSignIn"],
  "reached in convex/modelKeys/menu.test.ts": ["modelKeys/menu:list"],
  "reached in convex/membership/skillInstall.test.ts": ["skillStore:install"],
  "reached in convex/procurement/orders.test.ts": ["procurement:chatReceipt", "procurement:manualReceipt"],
  "reached in convex/serviceRequests/requests.test.ts": [
    "serviceRequests/requests:create",
    "serviceRequests/requests:createBound",
  ],
  "reached in convex/sharing/viewer.test.ts": [
    "documents:getSharedDocument",
    "html:getSharedArtifact",
    "threads:forkSharedThread",
    "threads:getSharedThread",
    "threads:getThreadArtifacts",
  ],
  "reached in convex/slots/slots.test.ts": [
    "slotCodes:guestPrizes",
    "slotCodes:redeem",
    "slots:account",
    "slots:imageAccess",
  ],
  "reached in convex/workspaceModules/workspaceModules.test.ts": ["procurement:overview"],
  "reached in convex/workspaceModelKeys.test.ts": [
    "workspaceModelKeys/manage:settings",
    "workspaceModelKeys/manage:save",
    "workspaceModelKeys/manage:recheck",
    "workspaceModelKeys/manage:remove",
  ],
};

/** An answer with the caller's own identity, ids and numbers taken out. */
const answer = (caller: PersonName, { outcome }: ProbeResult) =>
  [PEOPLE[caller].subject, emailOf(caller), `people.${caller}`]
    .reduce((text, own) => text.replaceAll(own, "me"), stable(outcome))
    .replace(/[\w-]{20,}/g, "id")
    .replace(/\d+/g, "0");

const gotThrough = ({ markers, changed, egress }: ProbeResult) =>
  markers.length > 0 ||
  changed.some((line) => /: (changed|removed)$/.test(line)) ||
  egress.some((url) => url !== PLAN_CHECK);

/** Whether a call gets further for the rows' owner, or for an admin, than for another member. */
async function reaches(call: (caller: PersonName) => Promise<ProbeResult>): Promise<boolean> {
  const own = await call("victim");
  if (gotThrough(own)) return true;
  const other = await call("member");
  if (answer("victim", own) !== answer("member", other)) return true;
  for (const admin of ADMINS) {
    const result = await call(admin);
    if (gotThrough(result)) return true;
    if (other.outcome.kind === "denied" && result.outcome.kind !== "denied") return true;
  }
  return false;
}

describe("someone entitled to each function", () => {
  useAuthzEnv("invite_only");

  test("gets further than another member, or it is listed with the reason", async () => {
    const entries = await publicFunctions();
    const reached = new Set<string>();
    for (const full of [false, true]) {
      const stage = await Stage.open({ full });
      for (const entry of entries) {
        if (reached.has(entry.key)) continue;
        if (await reaches((caller) => stage.probe(entry, caller, { allArgs: full }))) reached.add(entry.key);
      }
    }
    const listed = Object.values(LISTED).flat();
    const keys = entries.map((entry) => entry.key);
    expect({
      unreached: keys.filter((key) => !reached.has(key) && !listed.includes(key)),
      reachedAfterAll: keys.filter((key) => reached.has(key) && listed.includes(key)),
    }).toEqual({ unreached: [], reachedAfterAll: [] });
  }, 60_000);

  test("the files named above call the functions listed under them", () => {
    const missing: string[] = [];
    for (const [reason, keys] of Object.entries(LISTED)) {
      const file = reason.match(/^reached in (.+)$/)?.[1];
      const source = file && readFileSync(join(CONVEX_DIR, "..", file), "utf8");
      for (const key of keys) {
        const name = key.split(":")[1]!;
        if (source && !new RegExp(`\\b${name}\\b`).test(source)) missing.push(`${file}: ${key}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
