import { expect, test } from "bun:test";

import { AREAS } from "./areas";
import { appFunctions, CHAT_ID, CHAT_TABLES, lookupsAcrossWorkspaces, sourceOf, WORKSPACE_TABLES } from "./lib/backend";
import { argsFrom } from "./lib/cases";
import { applySettings, openWorld, SETTINGS } from "./lib/world";

/* What the suite has to answer for: every function and web route in the files
   an area names, every function anywhere that takes a workspace row's id, every
   public one that takes the id of a chat or something in it, and every table
   whose rows belong to a workspace or a chat. Whatever a failing test lists
   here is missing from areas/. */

applySettings("invite_only");

const setup = { areas: AREAS };
/** A web route written into http.ts itself has no other file to belong to. */
const files = [...AREAS.flatMap((area) => area.files), "http"];

test("every function on workspace or chat data has a case, or a reason not to", async () => {
  const answered = AREAS.flatMap((area) => [...area.cases.map(({ name }) => name), ...Object.keys(area.exempt)]);
  const due = (await appFunctions())
    .filter(
      ({ file, isPublic, args, idTables }) =>
        files.includes(file) ||
        idTables.some((table) => WORKSPACE_TABLES.includes(table)) ||
        (isPublic && (idTables.some((table) => CHAT_TABLES.includes(table)) || args.some((arg) => CHAT_ID.test(arg)))),
    )
    .map(({ name }) => name);

  expect(due.filter((name) => !answered.includes(name))).toEqual([]);
  expect(answered.filter((name) => !due.includes(name))).toEqual([]);
});

/* A function that takes a workspace row's id as plain text, or takes no id, is
   not due above. To reach a workspace table it still has to name one. */
test("every file with functions that names a workspace table belongs to an area", async () => {
  const names = new RegExp(`"(${WORKSPACE_TABLES.join("|")})"`);
  const withFunctions = new Set((await appFunctions()).map(({ file }) => file));
  expect([...withFunctions].filter((file) => !files.includes(file) && names.test(sourceOf(file)))).toEqual([]);
});

/** The lookups in workspace tables that may start from something other than one workspace. */
const ACROSS: Record<string, string> = {
  "membership/access:lastSeat, memberships":
    "One person's own seats that ended, to name the workspace they were in to them, or to our staff when they ask for access.",
  "membership/admin:listWorkspaces, workspaces": "The console shows platform admins every company.",
  "membership/admin:ownerOf, memberships": "The named owner's seats, of which it keeps the one in this workspace.",
  "membership/admin:workspacePage, workspaces": "The console shows platform admins every company.",
  "membership/guard:activeMembershipFor, memberships": "Finds the workspace a person sits in.",
  "membership/guard:platformWorkspace, workspaces": "There is one platform workspace.",
  "membership/invites:findByToken, inviteLinks": "Whoever holds an invite link may open it.",
  "membership/invites:findByToken, invites": "Whoever holds an invite link may open it.",
  "membership/invites:openInvitesFor, invites": "The invites to one confirmed address, whichever company sent them.",
  "membership/invites:takeCopy, inviteLinks": "Starts from an invite, which is in one workspace.",
  "membership/members:list, memberships": "The caller's own seat.",
  "membership/requestInvites:invitesAnswering, invites": "Starts from an access request, which is in no workspace.",
  "procurement:listOrders, purchaseOrders": "Picks one of two indexes, and both start from the workspace.",
  "procurement:orderById, purchaseOrders": "Turns the text in a link into an id, then checks the order's workspace.",
  "serviceRequests/requests:orderedLog, serviceRequests": "Picks one of two indexes, and both start from the workspace.",
  "sharing/teams:memberRow, teamMembers": "Starts from a team, which is in one workspace.",
  "usageLedger:claimCharge, usageCharges": "Starts from the saved receipt's Autumn customer id, which already names one workspace or a legacy person.",
  "usageLedger:dueCharges, usageCharges": "Internal cron reads due receipts across companies; it sends each to its own saved customer.",
  "usageLedger:openCharge, usageCharges": "Starts from the stream's unique charge key to preserve deduplication and the original customer across workspace changes.",
  "usageLedger:purgeSettledCharges, usageCharges": "Internal retention cron removes expired settled receipts across all companies.",
  "workspaceEvents/record:nameOf, memberships": "One person's seats, of which it keeps the one in this workspace.",
  "workspaceModelKeys/manage:nameInWorkspace, memberships":
    "One person's seats, of which it keeps the name in this workspace.",
};

/* Any other lookup can read, count or be cut short by another company's rows,
   often only once that company has a lot of them. */
test("every other lookup in a workspace table starts from one workspace", () => {
  expect(lookupsAcrossWorkspaces().sort()).toEqual(Object.keys(ACROSS).sort());
});

/* An argument no case sends can lead to a query nobody checked. So can one that
   every case sends, once an old tab leaves it out. */
test("the cases send every argument, and leave out every optional one", async () => {
  const { acme } = await openWorld(setup);
  const calls = AREAS.flatMap((area) =>
    area.cases.map((entry) => {
      const args = argsFrom(setup, area, entry, acme);
      return { name: entry.name, sent: Object.keys(args).filter((arg) => args[arg] !== undefined) };
    }),
  );
  const untried = (await appFunctions()).flatMap(({ name, args, optional }) => {
    const own = calls.filter((call) => call.name === name);
    if (own.length === 0) return [];
    return [
      ...args.filter((arg) => !own.some(({ sent }) => sent.includes(arg))).map((arg) => `${name}, with ${arg}`),
      ...optional.filter((arg) => own.every(({ sent }) => sent.includes(arg))).map((arg) => `${name}, without ${arg}`),
    ];
  });
  expect(untried).toEqual([]);
});

/* Code behind a switch the suite leaves off is code it never ran. */
test("the settings turn on every switch the covered files read", () => {
  const read = files.flatMap((file) =>
    [...sourceOf(file).matchAll(/process\.env\.(\w+)/g)].map((match) => match[1]!),
  );
  expect(read.filter((name) => !(name in SETTINGS))).toEqual([]);
});

test("every workspace and chat table holds rows of both companies", async () => {
  const { baseline, acmeIds } = await openWorld(setup);
  const rows = [...baseline.values()];
  const missing = [...WORKSPACE_TABLES, ...CHAT_TABLES].filter((table) => {
    const owners = rows.filter((row) => row.table === table).map((row) => acmeIds.has(row._id));
    return !owners.includes(true) || !owners.includes(false);
  });
  expect(missing).toEqual([]);
});
