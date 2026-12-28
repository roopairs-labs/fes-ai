import type { Page } from "@playwright/test";
import { api } from "@whirl/backend/convex/_generated/api";

import { expect, test as base } from "../support/fixtures";
import type { Person } from "../support/people";
import { actAs, teamOf } from "./team";

const ADDRESS = "Harbor Street, 100 Main St";

/** A chat with a card that asks for two drills, and its owner, who approves. */
const test = base.extend<{ chat: { owner: Person } }>({
  chat: async ({ page, setReply, signIn }, provide, { project, title }) => {
    const owner = await signIn({ firstName: "Mia", lastName: "Torres" });
    await signIn({ seat: "member", workspaceId: teamOf(owner), firstName: "Luis", lastName: "Reyes" });
    const answer = "Send the request when you're ready.";
    const question = `Buy two of these for ${title}, ${project.name}: https://www.homedepot.com/p/Hammer-Drill/317191212`;
    await setReply({ to: question, title: "Hammer drills", steps: [{ text: answer }] });
    await page.goto("/");
    await page.getByPlaceholder("Ask anything").fill(question);
    await page.getByPlaceholder("Ask anything").press("Enter");
    await expect(page.getByText(answer)).toBeVisible();
    await provide({ owner });
  },
});

function cardOn(page: Page) {
  const review = page.getByRole("region", { name: "Review purchase request" });
  return {
    open: page.getByRole("button", { name: /^Review request for 2 from Home Depot/ }),
    review,
    limit: review.getByLabel("Spend up to"),
    address: review.getByLabel("Ship to"),
    send: review.getByRole("button", { name: "Send for approval" }),
    sent: review.getByText("Sent for approval."),
  };
}

async function ordersOf(owner: Person) {
  const paginationOpts = { numItems: 10, cursor: null };
  const { page } = await (await actAs(owner)).query(api.procurement.listOrders, { workspaceId: teamOf(owner), paginationOpts });
  return page;
}

test("a card says its request was declined, and Ask again sends a new one", async ({ page, chat: { owner } }) => {
  const { open, review, limit, address, send, sent } = cardOn(page);
  await open.click();
  await limit.fill("450");
  await address.fill(ADDRESS);
  await review.getByRole("button", { name: "Close review" }).click();
  await open.click();
  await expect(address).toHaveValue(ADDRESS);
  await review.getByRole("button", { name: "Cancel" }).click();
  await open.click();
  await expect(address).toHaveValue("");
  await limit.fill("450");
  await address.fill(ADDRESS);
  await send.click();
  await expect(sent).toBeVisible();

  const [{ _id: id }] = await ordersOf(owner);
  await (await actAs(owner)).mutation(api.procurement.transition, { workspaceId: teamOf(owner), id, event: "decline" });
  const declined = review.getByText("You already asked for this, and it was declined.");
  await expect(declined).toBeVisible();

  await page.reload();
  await open.click();
  await expect(declined).toBeVisible();
  await review.getByRole("button", { name: "Ask again" }).click();
  await expect(address).toHaveValue(ADDRESS);
  await expect(limit).toHaveValue("450.00");
  await review.getByLabel("Quantity").fill("1");
  await send.click();
  await expect(sent).toBeVisible();
  await expect(review.getByText("1 × Hammer Drill")).toBeVisible();
  expect((await ordersOf(owner)).map(({ status, quantity }) => ({ status, quantity }))).toEqual([
    { status: "requested", quantity: 1 },
    { status: "declined", quantity: 2 },
  ]);
});

test("a card closed and opened again on a slow connection still says it was sent", async ({ page, chat: { owner } }) => {
  const { open, review, limit, address, send, sent } = cardOn(page);
  const late: (() => void)[] = [];
  let slow = false;
  await page.routeWebSocket(/\/sync$/, (browser) => {
    browser.connectToServer().onMessage((message) => {
      if (slow) late.push(() => browser.send(message));
      else browser.send(message);
    });
  });
  await page.reload();
  await open.click();
  await limit.fill("450");
  await address.fill(ADDRESS);
  slow = true;
  await send.click();
  await expect.poll(async () => (await ordersOf(owner)).length).toBe(1);
  await review.getByRole("button", { name: "Close review" }).click();
  await open.click();
  await expect(review.getByText("Sending your request for approval…")).toBeVisible();
  slow = false;
  for (const deliver of late) deliver();
  await expect(sent).toBeVisible();
});

test("a form open in another tab keeps its text, and says its details weren't the ones sent", async ({
  page,
  chat: { owner },
}) => {
  const first = cardOn(page);
  const otherTab = await page.context().newPage();
  const second = cardOn(otherTab);
  await otherTab.goto(page.url());
  for (const { open, limit, address } of [first, second]) {
    await open.click();
    await limit.fill("450");
    await address.fill(ADDRESS);
  }
  await second.limit.fill("900");
  await first.send.click();
  await expect(first.sent).toBeVisible();

  await expect(second.limit).toHaveValue("900");
  await second.send.click();
  await expect(second.review.getByRole("alert")).toContainText("This request already exists with different details.");
  await second.review.getByRole("button", { name: "Close review" }).click();
  await second.open.click();
  await expect(second.review.getByText("You already asked for this. It's waiting for approval.")).toBeVisible();
  expect((await ordersOf(owner)).map(({ maxCents }) => maxCents)).toEqual([45_000]);
});

test("a card says nobody is buying its request once the buyer has left the team", async ({ page, signIn, chat: { owner } }) => {
  const { open, review, limit, address, send, sent } = cardOn(page);
  const asker = await page.context().cookies();
  const buyer = await signIn({ seat: "admin", workspaceId: teamOf(owner), firstName: "Ada", lastName: "Ortiz" });
  await page.context().addCookies(asker);
  await open.click();
  await limit.fill("450");
  await address.fill(ADDRESS);
  await send.click();
  await expect(sent).toBeVisible();
  const [{ _id: id }] = await ordersOf(owner);
  await (await actAs(buyer)).mutation(api.procurement.transition, { workspaceId: teamOf(owner), id, event: "approve" });
  await expect(review.getByText("It's approved and waiting to be bought.")).toBeVisible();

  const mia = await actAs(owner);
  const team = await mia.query(api.membership.members.list, {});
  await mia.mutation(api.membership.members.remove, { membershipId: team.find(({ userId }) => userId === buyer.id)!.membershipId });
  await expect(review.getByText("nobody is buying it anymore. An owner needs to check it.")).toBeVisible();
});
