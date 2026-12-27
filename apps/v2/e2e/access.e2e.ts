import { expect, test } from "./support/fixtures";

test("someone who has not been let in asks for access and never sees the app", async ({ page, signIn }) => {
  await signIn({ seat: "none", firstName: "Dana", lastName: "Ortiz" });
  await page.goto("/");

  await expect(page.getByRole("heading", { name: "Request access" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Dana Ortiz");
  await expect(page.getByPlaceholder("Ask anything")).toHaveCount(0);

  await page.getByRole("button", { name: "Request access" }).click();
  await expect(page.getByRole("heading", { name: "Request received" })).toBeVisible();
});

test("asking by keyboard ends on the word that the request was received", async ({ page, signIn }) => {
  await signIn({ seat: "none" });
  await page.goto("/");
  await page.getByRole("button", { name: "Request access" }).press("Enter");
  await expect(page.getByRole("heading", { name: "Request received" })).toBeFocused();
});
