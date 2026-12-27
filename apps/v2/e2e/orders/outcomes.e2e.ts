import { api } from "@whirl/backend/convex/_generated/api";

import { expect, test } from "../support/fixtures";
import { actAs, askFor, teamOf } from "./team";

test("an order that never arrives is closed, reopened, and marked delivered when it turns up", async ({ page, signIn }) => {
  const owner = await signIn({ firstName: "Mia", lastName: "Torres" });
  const workspaceId = teamOf(owner);
  const asker = await signIn({ seat: "member", workspaceId, firstName: "Luis", lastName: "Reyes" });
  const id = await askFor(asker, "Walk-in door gasket");
  const mia = await actAs(owner);
  await mia.mutation(api.procurement.transition, { workspaceId, id, event: "approve" });
  await mia.mutation(api.procurement.transition, {
    workspaceId, id, event: "record", orderNumber: "WM-5582", totalCents: 8_810,
  });
  await mia.mutation(api.procurement.transition, {
    workspaceId, id, event: "ship", carrier: "UPS", trackingNumber: "1Z999AA10123456784",
  });

  await signIn({ seat: "admin", workspaceId, firstName: "Dana", lastName: "Ortiz" });
  await page.goto("/orders");
  const row = page.getByRole("button", { name: /Walk-in door gasket/ });
  const order = page.getByRole("dialog");
  const save = order.getByRole("button", { name: "Save status" });
  await page.getByRole("radio", { name: /^In progress/ }).click();
  await row.click();
  await order.getByText("Cancelled, lost or refunded?").click();
  await order.getByRole("radio", { name: "It got lost on the way" }).check();
  await save.click();
  await expect(order.getByText("Marked lost by Dana Ortiz")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(row).toHaveCount(0);

  await page.getByRole("radio", { name: /^Done/ }).click();
  await expect(row).toContainText("Lost");
  await row.click();
  await order.getByText("Status wrong or out of date?").click();
  await order.getByRole("radio", { name: "It's still coming" }).check();
  await save.click();
  await expect(order.getByText("Reopened by Dana Ortiz")).toBeVisible();

  /* A colleague closes it while Dana has an answer picked. */
  await order.getByText("Cancelled, lost or refunded?").click();
  await order.getByRole("radio", { name: "The store cancelled it" }).check();
  await mia.mutation(api.procurement.setOutcome, {
    workspaceId, id, expectedActorUserId: owner.id, expectedStatus: "shipped", outcome: "refunded",
  });
  await expect(order.getByText("Marked refunded by Mia Torres")).toBeVisible();
  await save.click();
  await expect(order.getByRole("alert")).toContainText("it's now refunded");
  await order.getByRole("radio", { name: "It arrived" }).check();
  await save.click();
  await expect(order.getByText("Delivered by Dana Ortiz")).toBeVisible();

  const kept = await mia.query(api.procurement.orderById, { workspaceId, id });
  expect(kept).toMatchObject({ status: "delivered", orderNumber: "WM-5582", totalCents: 8_810 });
  expect(kept?.history.map(({ status }) => status)).toEqual([
    "requested", "approved", "ordered", "shipped", "lost", "shipped", "refunded", "delivered",
  ]);
});
