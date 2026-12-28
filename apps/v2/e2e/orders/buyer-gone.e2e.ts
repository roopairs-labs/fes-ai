import { api } from "@whirl/backend/convex/_generated/api";

import { expect, test } from "../support/fixtures";
import { actAs, teamOf } from "./team";

test("once the buyer leaves the team, the rest of the team reads that nobody is buying it", async ({ page, signIn }) => {
  const owner = await signIn({ firstName: "Mia", lastName: "Torres" });
  const workspaceId = teamOf(owner);
  const buyer = await signIn({ seat: "admin", workspaceId, firstName: "Ada", lastName: "Ortiz" });
  const asker = await signIn({ seat: "member", workspaceId, firstName: "Luis", lastName: "Reyes" });
  const id = await (await actAs(asker)).mutation(api.procurement.request, {
    workspaceId,
    title: "Fryer thermostat",
    url: "https://www.homedepot.com/p/317191212",
    quantity: 1,
    maxCents: 25_000,
    shipTo: "Harbor Street, 100 Main St",
    requestKey: `po_${crypto.randomUUID()}`,
  });
  await (await actAs(buyer)).mutation(api.procurement.transition, { workspaceId, id, event: "approve" });

  const row = page.getByRole("button", { name: /Fryer thermostat/ });
  const order = page.getByRole("dialog");
  await page.goto("/orders");
  await row.click();
  await expect(order.getByText("Ada Ortiz is buying it")).toBeVisible();

  /* The order is open while the owner takes the buyer off the team. */
  const mia = await actAs(owner);
  const team = await mia.query(api.membership.members.list, {});
  const { membershipId } = team.find(({ userId }) => userId === buyer.id)!;
  await mia.mutation(api.membership.members.remove, { membershipId });

  const readsThatNobodyIs = async () => {
    await expect(order.getByText("Nobody is buying this anymore.")).toBeVisible();
    await expect(order).not.toContainText("Ada Ortiz is buying");
    await expect(order.getByText("Reconcile checkout")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(row).toContainText("An owner needs to check it.");
  };
  await readsThatNobodyIs();

  await signIn({ seat: "admin", workspaceId, firstName: "Dana", lastName: "Ortiz" });
  await page.goto("/orders");
  await row.click();
  await readsThatNobodyIs();
});
