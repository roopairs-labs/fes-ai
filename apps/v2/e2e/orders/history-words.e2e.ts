import { expect, test } from "../support/fixtures";
import { askFor, teamOf } from "./team";

test("an order's history says who asked for it", async ({ page, signIn }) => {
  const owner = await signIn({ firstName: "Mia", lastName: "Torres" });
  const asker = await signIn({ seat: "member", workspaceId: teamOf(owner), firstName: "Luis", lastName: "Reyes" });
  await askFor(asker, "Walk-in door gasket");

  await page.goto("/orders");
  await page.getByRole("button", { name: /Walk-in door gasket/ }).click();
  await expect(page.getByRole("dialog").getByRole("listitem").first()).toContainText("Requested by Luis Reyes");
});
