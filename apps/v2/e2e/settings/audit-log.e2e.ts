import type { Page } from "@playwright/test";

import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

import { expect, test } from "../support/fixtures";
import { OUTSIDE_URL } from "../support/server";
import { elsewhere, openSection } from "./helpers";

const { members, invites, workspaceSettings } = api.membership;

const title = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });
const changes = (page: Page) => page.getByRole("main").getByRole("listitem");

test("an owner reads who changed what, and sees a new change come in", async ({ page, request, signIn }) => {
  const owner = await signIn();
  const teammate = { seat: "member", workspaceId: owner.workspaceId, firstName: "Mel", lastName: "Ortiz" };
  expect(await request.post(`${OUTSIDE_URL}/people`, { data: teammate })).toBeOK();
  const asOwner = await elsewhere(owner);
  const mel = (await asOwner.query(members.list)).find(({ name }) => name === "Mel Ortiz")!;
  await asOwner.mutation(members.setRole, { membershipId: mel.membershipId, role: "admin" });

  await page.goto("/settings");
  await openSection(page, "Audit log");
  await expect(page).toHaveURL("/settings/audit-log");
  await expect(changes(page)).toContainText([
    "Sam Rivera changed Mel Ortiz’s role from member to admin",
    "Pat Ito added Mel Ortiz as a member",
    "Pat Ito added Sam Rivera as an owner",
  ]);

  await asOwner.mutation(invites.create, { email: "kim@rivera.test", role: "member" });
  await expect(changes(page).first()).toContainText("Sam Rivera invited kim@rivera.test as a member");
});

test("older changes come with Load more", async ({ page, signIn }) => {
  const owner = await signIn();
  const asOwner = await elsewhere(owner);
  const expectedWorkspaceId = owner.workspaceId as Id<"workspaces">;
  for (let i = 1; i <= 60; i += 1) {
    await asOwner.mutation(workspaceSettings.rename, { expectedWorkspaceId, name: `Kitchen ${i}` });
  }

  await page.goto("/settings/audit-log");
  await expect(changes(page)).toHaveCount(50);
  await expect(changes(page).first()).toContainText("renamed the workspace from Kitchen 59 to Kitchen 60");
  const more = page.getByRole("button", { name: "Load more" });
  await more.click();
  await expect(changes(page)).toHaveCount(61);
  await expect(changes(page).last()).toContainText("Pat Ito added Sam Rivera as an owner");
  await expect(more).toHaveCount(0);
});

test("an admin who becomes a member loses it while it's open", async ({ page, signIn }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const owner = await signIn();
  const admin = await signIn({ seat: "admin", workspaceId: owner.workspaceId! });
  await page.goto("/settings/audit-log");
  await expect(changes(page).first()).toContainText("added Sam Rivera as an admin");

  const asOwner = await elsewhere(owner);
  const seat = (await asOwner.query(members.list)).find(({ userId }) => userId === admin.id)!;
  await asOwner.mutation(members.setRole, { membershipId: seat.membershipId, role: "member" });
  await expect(title(page, "Preferences")).toBeVisible();
  await expect(page).toHaveURL("/settings");

  await page.goto("/settings/audit-log");
  await expect(title(page, "Preferences")).toBeVisible();
  await expect(page).toHaveURL("/settings");
  expect(errors).toEqual([]);
});
