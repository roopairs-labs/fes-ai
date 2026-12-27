import { expect, test } from "./support/fixtures";
import { OUTSIDE_URL } from "./support/server";

test("an owner invites someone, cancels, invites them again and changes their role", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/team");
  const form = page.getByRole("form", { name: "Invite someone" });
  const link = page.getByLabel("Invite link");
  const row = page.getByRole("listitem").filter({ hasText: "dee@example.com" });
  const role = row.getByRole("button", { name: "Role for dee@example.com" });
  const cancel = row.getByRole("button", { name: "Cancel the invite for dee@example.com" });
  const invite = async (email: string) => {
    await form.getByLabel("Email").fill(email);
    await form.getByRole("button", { name: "Create invite link" }).click();
  };

  await invite("dee@example.com");
  await expect(link).toHaveValue(/\/invite\/[\w-]+$/);
  await expect(row).toContainText("Email isn't set up, so send them the link.");
  await cancel.click();
  await expect(row).toBeHidden();
  await expect(link).toBeHidden();

  await invite("dee@example.com");
  await expect(link).toBeVisible();

  await role.click();
  await page.getByRole("menuitemradio", { name: "Admin" }).click();
  await expect(page.getByRole("menu")).toBeHidden();
  await expect(role).toHaveAccessibleName("Role for dee@example.com: Admin");

  await invite("Dee@Example.com");
  await expect(form.getByRole("alert")).toContainText("dee@example.com already has an open invite.");
  await form.getByLabel("Email").fill("eve@example.com");
  await expect(form.getByRole("alert")).toBeHidden();
});

test("an owner is asked before a teammate becomes one too", async ({ page, request, signIn }) => {
  const { workspaceId } = await signIn();
  const teammate = { seat: "member", workspaceId, firstName: "Mel", lastName: "Ortiz" };
  expect(await request.post(`${OUTSIDE_URL}/people`, { data: teammate })).toBeOK();
  await page.goto("/team");
  const role = page.getByRole("listitem").filter({ hasText: "Mel Ortiz" }).getByRole("button", { name: /^Role for/ });
  const dialog = page.getByRole("dialog", { name: "Make them an owner?" });
  const pickOwner = async () => {
    await role.click();
    await page.getByRole("menuitemradio", { name: "Owner" }).click();
  };

  await pickOwner();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(role).toHaveAccessibleName(/: Member$/);

  await pickOwner();
  await dialog.getByRole("button", { name: "Make owner" }).click();
  await expect(role).toHaveAccessibleName(/: Owner$/);
});

test("someone alone in their workspace can leave it, and join the team that invited them", async ({ context, page, signIn }) => {
  const sam = await signIn();
  const asSam = await context.cookies();
  await signIn({ lastName: "Ortiz" });
  await page.goto("/team");
  const form = page.getByRole("form", { name: "Invite someone" });
  await form.getByLabel("Email").fill(sam.email);
  await form.getByRole("button", { name: "Create invite link" }).click();
  await expect(page.getByLabel("Invite link")).toBeVisible();

  await context.addCookies(asSam);
  await page.goto("/team");
  const leave = page.getByRole("button", { name: "Leave", exact: true });
  const dialog = page.getByRole("dialog", { name: "Leave Rivera Restaurants?" });
  await leave.click();
  await expect(dialog).toContainText("nobody will be able to open this workspace");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await leave.click();
  await dialog.getByRole("button", { name: "Leave", exact: true }).click();

  await page.getByRole("button", { name: "Join Ortiz Restaurants" }).click();
  await expect(page.getByRole("heading", { name: "Ortiz Restaurants" })).toBeVisible();
});
