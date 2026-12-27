import { expect, test } from "./support/fixtures";
import { OUTSIDE_URL } from "./support/server";

test("staff see a workspace that lost its only owner, and get the command that appoints the next one", async ({
  page,
  request,
  signIn,
}) => {
  /* Staff see every workspace, so this one needs a name of its own. */
  const owner = await signIn({ lastName: `Quint${Date.now()}` });
  const teammate = { seat: "admin", workspaceId: owner.workspaceId, firstName: "Mel", lastName: "Ortiz" };
  const added = await request.post(`${OUTSIDE_URL}/people`, { data: teammate });
  const { email } = await added.json();
  await page.addInitScript(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error("Not allowed"));
  });

  await signIn({ seat: "platform-admin" });
  await page.goto("/settings/access-requests");
  await expect(page.getByRole("heading", { name: "Access requests" })).toBeVisible();
  const row = page.getByRole("listitem").filter({ hasText: `${owner.lastName} Restaurants` });
  await expect(row).toBeHidden();

  expect(await request.delete(`${OUTSIDE_URL}/people?id=${owner.id}`)).toBeOK();
  await expect(row).toContainText("No owner");
  await expect(row).toContainText("1 person");

  const command = row.getByLabel("Command");
  await expect(command).toBeHidden();
  await row.getByRole("combobox").selectOption(`${email}, Admin (Mel Ortiz)`);
  await expect(command).toHaveValue(
    /^npx convex run --deployment <name> membership\/accountEvents:appointOwner '\{"membershipId":"\w+"\}'$/,
  );

  /* The browser refuses the copy here, so the command is selected instead. */
  await row.getByRole("button", { name: "Copy command" }).click();
  const selected = () =>
    command.evaluate((field: HTMLInputElement) => field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0));
  await expect.poll(selected).toBe(await command.inputValue());
});
