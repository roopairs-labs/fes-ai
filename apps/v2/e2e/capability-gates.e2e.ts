import { billingAccount, billingCustomerId } from "./support/billing";
import { expect, test } from "./support/fixtures";

const gates = process.env.E2E_CAPABILITY_GATES;
test.skip(process.env.E2E_BILLING !== "on" || (gates !== "off" && gates !== "on"), "Requires the billed gate fixture.");

test("search and context tools keep their place and only ask free users to upgrade when gated", async ({
  page, request, setReply, signIn,
}) => {
  const account = billingAccount(request, billingCustomerId(await signIn()));
  await account.set({ plan: "free", balances: { messages: 12 } });
  await setReply({ to: "What should I check on this cooler?", steps: [{ text: "Start with the door seal." }] });
  await page.goto("/");
  const composer = page.getByPlaceholder("Ask anything");
  await composer.fill("What should I check on this cooler?");
  await composer.press("Enter");
  await expect(page.getByText("Start with the door seal.")).toBeVisible();
  await expect(page).toHaveURL(/\/thread\/[^/?#]+$/);
  const threadUrl = page.url();
  await expect(page.getByRole("button", { name: /Sam Rivera.*Free/i })).toBeVisible();

  const menu = page.getByRole("menu", { name: "Composer commands" });
  const search = menu.getByRole("menuitem", { name: /^Web search/ });
  const compact = menu.getByRole("menuitem", { name: /^Compact context/ });
  await composer.fill("/");
  await expect(search).toBeVisible();
  await expect(compact).toBeVisible();
  if (gates === "on") {
    await expect(search).toContainText("Upgrade");
    await expect(compact).toContainText("Upgrade");
    await search.click();
    await expect(page).toHaveURL(/\/pricing$/);
    await expect(page.getByRole("heading", { name: "Pick your gear" })).toBeVisible();
  } else {
    await expect(search).not.toContainText("Upgrade");
    await expect(compact).not.toContainText("Upgrade");
  }

  await account.set({ plan: "mini", balances: { usage: 1 } });
  await page.goto(threadUrl);
  await expect(page.getByText("Start with the door seal.")).toBeVisible();
  await expect(page.getByRole("img", { name: "mini plan" })).toBeVisible();
  await composer.fill("/");
  await expect(search).not.toContainText("Upgrade");
  await expect(compact).not.toContainText("Upgrade");
});
