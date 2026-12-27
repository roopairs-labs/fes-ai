import { api } from "@whirl/backend/convex/_generated/api";

import { expect, test } from "../support/fixtures";
import { actAs, teamOf } from "./team";

test("a card in a chat says its request was declined, and Ask again sends a new one", async ({
  page,
  setReply,
  signIn,
}, { project }) => {
  const owner = await signIn({ firstName: "Mia", lastName: "Torres" });
  const workspaceId = teamOf(owner);
  await signIn({ seat: "member", workspaceId, firstName: "Luis", lastName: "Reyes" });
  const question = `Buy two of these for ${project.name}: https://www.homedepot.com/p/Hammer-Drill/317191212`;
  await setReply({ to: question, title: "Hammer drills", steps: [{ text: "Send the request when you're ready." }] });
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await expect(page.getByText("Send the request when you're ready.")).toBeVisible();

  const card = page.getByRole("button", { name: /^Review request for 2 from Home Depot/ });
  const review = page.getByRole("region", { name: "Review purchase request" });
  const send = review.getByRole("button", { name: "Send for approval" });
  await card.click();
  await review.getByLabel("Spend up to").fill("450");
  await review.getByLabel("Ship to").fill("Harbor Street, 100 Main St");
  await review.getByRole("button", { name: "Close review" }).click();
  await card.click();
  await expect(review.getByLabel("Ship to")).toHaveValue("Harbor Street, 100 Main St");
  await review.getByRole("button", { name: "Cancel" }).click();
  await card.click();
  await expect(review.getByLabel("Ship to")).toHaveValue("");
  await review.getByLabel("Spend up to").fill("450");
  await review.getByLabel("Ship to").fill("Harbor Street, 100 Main St");
  await send.click();
  await expect(review.getByText("Sent for approval.")).toBeVisible();

  const mia = await actAs(owner);
  const orders = async () => {
    const paginationOpts = { numItems: 10, cursor: null };
    return (await mia.query(api.procurement.listOrders, { workspaceId, paginationOpts })).page;
  };
  const [{ _id: id }] = await orders();
  await mia.mutation(api.procurement.transition, { workspaceId, id, event: "decline" });
  const declined = review.getByText("You already asked for this, and it was declined.");
  await expect(declined).toBeVisible();

  await page.reload();
  await card.click();
  await expect(declined).toBeVisible();
  await review.getByRole("button", { name: "Ask again" }).click();
  await expect(review.getByLabel("Ship to")).toHaveValue("Harbor Street, 100 Main St");
  await expect(review.getByLabel("Spend up to")).toHaveValue("450.00");
  await review.getByLabel("Quantity").fill("1");
  await send.click();
  await expect(review.getByText("Sent for approval.")).toBeVisible();
  expect((await orders()).map(({ status, quantity }) => ({ status, quantity }))).toEqual([
    { status: "requested", quantity: 1 },
    { status: "declined", quantity: 2 },
  ]);
});
