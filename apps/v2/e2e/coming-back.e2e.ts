import { api } from "@whirl/backend/convex/_generated/api";

import { actAs, teamOf } from "./orders/team";
import { expect, test } from "./support/fixtures";

test("someone who was alone in their workspace, left it and asks again gets it back with their orders", async ({
  context,
  page,
  signIn,
}) => {
  /* Our staff see every request, so this one needs a name of its own. */
  const sol = await signIn({ firstName: "Sol", lastName: `Vega${Date.now()}` });
  const asSol = await context.cookies();
  const company = `${sol.lastName} Restaurants`;
  await (await actAs(sol)).mutation(api.procurement.request, {
    workspaceId: teamOf(sol),
    requestKey: crypto.randomUUID(),
    url: "https://www.homedepot.com/p/Door-Gasket/300000002",
    title: "Door gasket",
    quantity: 1,
    maxCents: 5000,
    shipTo: "1 Main St",
  });

  await page.goto("/settings/members");
  await page.getByRole("button", { name: "Leave", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Leave", exact: true }).click();
  await page.getByRole("button", { name: "Request access instead" }).click();
  const form = page.getByRole("form", { name: "Request access" });
  await form.getByLabel("Company").fill(company);
  await form.getByRole("button", { name: "Request access" }).click();
  await expect(page.getByRole("heading", { name: "Request received" })).toBeVisible();

  await signIn({ seat: "platform-admin" });
  await page.goto("/settings/access-requests");
  const card = page.locator(`[data-request="${sol.email}"]`);
  await expect(card).toContainText(`They left ${company}, where they were the only person.`);
  await expect(card.getByRole("radio", { name: "Existing workspace" })).toBeChecked();
  await expect(card.getByLabel("Workspace", { exact: true }).locator("option:checked")).toHaveText(`${company} (Empty)`);
  await card.getByRole("radio", { name: "New company" }).check();
  await expect(card).toContainText("A new company starts without it.");
  await card.getByRole("radio", { name: "Existing workspace" }).check();
  await card.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(card).toHaveCount(0);

  await context.addCookies(asSol);
  await page.goto("/orders");
  await page.getByRole("button", { name: `Join ${company}` }).click();
  await expect(page.getByText("Door gasket")).toBeVisible();
});
