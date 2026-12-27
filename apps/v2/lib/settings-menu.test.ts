// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";

import { sectionToOpen, settingsMenu } from "./settings-menu";
import type { AccessMe, TeamRole } from "./team-access";

/* Who sees which settings pages. */

const OFF = { billing: false, memory: false };
const PERSONAL = ["preferences", "account", "skills", "models", "usage"];

function someone(role: TeamRole | null, more: Partial<AccessMe> = {}): AccessMe {
  return {
    signedIn: true,
    mode: "invite_only",
    member: role && { workspaceId: "w1", workspaceName: "Acme Kitchens", role, email: "dana@acme.test" },
    pendingRequest: null,
    ...more,
  };
}

const pages = (access: AccessMe | undefined, services = OFF) =>
  Object.fromEntries(settingsMenu(access, services).map(({ label, sections }) => [label, sections]));

test("owners and admins can name their workspace and read its audit log, and members only see who's in it", () => {
  for (const role of ["owner", "admin"] as const) {
    expect(pages(someone(role))).toEqual({ Personal: PERSONAL, Workspace: ["workspace", "members", "audit-log"] });
  }
  expect(pages(someone("member"))).toEqual({ Personal: PERSONAL, Workspace: ["members"] });
});

test("someone without a workspace has only their own pages", () => {
  expect(pages(someone(null))).toEqual({ Personal: PERSONAL });
  expect(pages(undefined)).toEqual({ Personal: PERSONAL });
});

test("only our own staff get the access requests, also before they have a workspace to name", () => {
  const staff = someone("owner", { platformAdmin: true });
  expect(pages(staff)["FES AI staff"]).toEqual(["access-requests"]);
  expect(pages({ ...staff, member: { ...staff.member!, workspaceId: null } })).toEqual({
    Personal: PERSONAL,
    Workspace: ["members"],
    "FES AI staff": ["access-requests"],
  });
});

test("memory and billing show where they're switched on", () => {
  expect(pages(someone("member"), { billing: true, memory: true }).Personal).toEqual([
    "preferences",
    "account",
    "skills",
    "memory",
    "models",
    "usage",
    "billing",
    "extra-usage",
  ]);
});

test("the address of a page someone doesn't have opens Preferences, apart from billing's", () => {
  const menu = settingsMenu(someone("member"), OFF);
  for (const section of ["workspace", "audit-log", "access-requests", "memory"] as const) {
    expect(sectionToOpen(section, menu)).toBe("preferences");
  }
  for (const section of ["members", "account", "billing", "extra-usage"] as const) {
    expect(sectionToOpen(section, menu)).toBe(section);
  }
});
