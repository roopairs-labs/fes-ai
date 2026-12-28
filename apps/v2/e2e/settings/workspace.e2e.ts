import type { Page } from "@playwright/test";

import { api } from "@whirl/backend/convex/_generated/api";

import { expect, test } from "../support/fixtures";
import { elsewhere } from "./helpers";

const title = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });
const workspaceName = (page: Page, name: string) => page.getByRole("heading", { level: 2, name });
const group = (page: Page, name: string) => page.getByRole("group", { name }).getByRole("button");
const accountMenu = (page: Page) => page.getByRole("button", { name: /Sam Rivera/ });

test("an owner renames the workspace, and a teammate sees the new name", async ({ page, signIn }) => {
  const { workspaceId } = await signIn();
  await page.goto("/settings");
  await expect(group(page, "Workspace")).toHaveText(["General", "Members"]);
  await group(page, "Workspace").filter({ hasText: "General" }).click();
  await expect(title(page, "Workspace")).toBeVisible();
  const name = page.getByLabel("Name", { exact: true });
  await expect(name).toHaveValue("Rivera Restaurants");

  await name.fill("");
  await name.press("Enter");
  /* All of it: "Try again" would only send the same empty name. */
  await expect(page.getByRole("main").getByRole("alert")).toHaveText("Add your workspace name.");
  await name.fill("Rivera Kitchens");
  await name.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);

  await signIn({ seat: "member", workspaceId: workspaceId! });
  await page.goto("/settings/members");
  await expect(workspaceName(page, "Rivera Kitchens")).toBeVisible();
});

test("a member sees who's in the workspace, and pages for others lead to Preferences", async ({ page, signIn }) => {
  await signIn({ seat: "member" });
  for (const path of ["/settings/workspace", "/settings/access-requests"]) {
    await page.goto(path);
    await expect(title(page, "Preferences")).toBeVisible();
    await expect(page).toHaveURL("/settings");
  }
  await expect(group(page, "Workspace")).toHaveText(["Members"]);
  await expect(page.getByRole("group", { name: "FES AI staff" })).toHaveCount(0);

  await group(page, "Workspace").click();
  await expect(title(page, "Members")).toBeVisible();
  await expect(workspaceName(page, "Rivera Restaurants")).toBeVisible();
  await expect(page.getByRole("form", { name: "Invite someone" })).toHaveCount(0);
});

test("an admin who becomes a member loses the Workspace page while it's open", async ({ page, signIn }) => {
  const owner = await signIn();
  const admin = await signIn({ seat: "admin", workspaceId: owner.workspaceId! });
  await page.goto("/settings/workspace");
  await expect(title(page, "Workspace")).toBeVisible();

  const asOwner = await elsewhere(owner);
  const seat = (await asOwner.query(api.membership.members.list)).find(({ userId }) => userId === admin.id)!;
  await asOwner.mutation(api.membership.members.setRole, { membershipId: seat.membershipId, role: "member" });
  await expect(title(page, "Preferences")).toBeVisible();
  await expect(page).toHaveURL("/settings");
});

test("Invite people in the account menu opens Members, for owners and admins", async ({ page, signIn }) => {
  await signIn({ seat: "admin" });
  await page.goto("/");
  await accountMenu(page).click();
  await page.getByRole("menuitem", { name: "Invite people" }).click();
  await expect(page).toHaveURL("/settings/members");
  await expect(page.getByRole("form", { name: "Invite someone" })).toBeVisible();

  await signIn({ seat: "member" });
  await page.goto("/");
  await accountMenu(page).click();
  await expect(page.getByRole("menuitem", { name: "Settings" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Invite people" })).toHaveCount(0);
});

test("our own staff decide who gets in, under Access requests", async ({ page, signIn }) => {
  const asker = await signIn({ seat: "none", firstName: "Nia", lastName: "Bay" });
  const asAsker = await elsewhere(asker);
  await asAsker.mutation(api.membership.access.requestAccess, { name: "Nia Bay", company: "Bay Kitchens" });

  await signIn({ seat: "platform-admin" });
  await page.goto("/settings");
  await group(page, "FES AI staff").filter({ hasText: "Access requests" }).click();
  const request = page.locator(`[data-request="${asker.email}"]`);
  await expect(request).toContainText("Bay Kitchens");
  await request.getByRole("button", { name: "Deny" }).click();
  await expect(request).toBeHidden();
  expect((await asAsker.query(api.membership.access.me)).pendingRequest?.status).toBe("denied");
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("Members is under More, and its chip is in view", async ({ page, signIn }) => {
    await signIn();
    await page.goto("/");
    await page.getByRole("button", { name: "More sections" }).click();
    await page.getByRole("menuitem", { name: "Members" }).click();
    await expect(title(page, "Members")).toBeVisible();
    await expect(page).toHaveURL("/settings/members");
    const chips = page.getByRole("navigation", { name: "Settings" });
    await expect(chips.getByRole("button", { name: "Members" })).toHaveAttribute("aria-current", "true");
    await expect(chips.getByRole("button", { name: "Members" })).toBeInViewport({ ratio: 0.99 });

    await chips.getByRole("button", { name: "Workspace" }).click();
    await expect(title(page, "Workspace")).toBeVisible();
  });
});
