import { api } from "@whirl/backend/convex/_generated/api";

import { lockChat, PASSWORD, pickInChatMenu, sendLocked } from "./locked/helpers";
import { elsewhere } from "./settings/helpers";
import { billingAccount, billingCustomerId } from "./support/billing";
import { expect, test } from "./support/fixtures";

const gates = process.env.E2E_REMAINING_GATES;
test.skip(process.env.E2E_BILLING !== "on" || (gates !== "off" && gates !== "on"), "Requires the billed gate fixture.");

test("a free workspace only sees the integrations and skills upsells when asked", async ({ page, request, signIn }) => {
  const person = await signIn();
  const account = billingAccount(request, billingCustomerId(person));
  await account.set({ plan: "free", balances: { messages: 5 } });

  await page.goto("/integrations");
  await expect(page.getByRole("button", { name: /Sam Rivera.*Free/i })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Integrations", exact: true })).toBeVisible();
  const apps = page.getByText("Integrations are part of the paid plan");
  const custom = page.getByText("Connect your own MCP server.", { exact: true });
  if (gates === "on") {
    await expect(apps).toBeVisible();
    await expect(custom).toHaveCount(0);
  } else {
    await expect(custom).toBeVisible();
    await expect(apps).toHaveCount(0);
  }

  await page.goto("/settings/skills");
  await expect(page.getByRole("heading", { name: "Skills", exact: true })).toBeVisible();
  const skills = page.getByText("Skills are part of the paid plan");
  if (gates === "on") await expect(skills).toBeVisible();
  else await expect(skills).toHaveCount(0);
});

test("switching a locked chat to a free plan never hides its existing transcript", async ({
  browserName, page, request, setReply, signIn,
}) => {
  const person = await signIn();
  const backend = await elsewhere(person);
  await backend.action(api.modelKeys.manage.save, {
    provider: "openrouter",
    apiKey: `made-up-locked-key-${browserName}`,
  });
  const account = billingAccount(request, billingCustomerId(person));
  await account.set({ plan: "mini", balances: { usage: 5 } });
  const question = `What should I check on my ice machine? ${browserName}`;
  const followup = `Is there anything else? ${browserName}`;
  const title = "Ice machine maintenance";
  await setReply({ to: question, title, steps: [{ text: "Check the water filter." }] });
  await setReply({ to: followup, steps: [{ text: "Check the drain hose." }] });

  await page.goto("/");
  const composer = page.getByPlaceholder("Ask anything");
  await composer.fill(question);
  await composer.press("Enter");
  await expect(page.getByText("Check the water filter.")).toBeVisible();
  await expect(page.getByRole("img", { name: "mini plan" })).toBeVisible();
  await lockChat(page);
  await pickInChatMenu(page, title, "Lock now");
  await expect(page.getByRole("heading", { name: "This chat is locked" })).toBeVisible();

  await account.set({ plan: "free", balances: { messages: 5 } });
  await page.reload();
  await expect(page.getByRole("button", { name: /Sam Rivera.*Free/i })).toBeVisible();
  await page.getByRole("main").getByRole("button", { name: "Unlock" }).click();
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("dialog").getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(page.getByText("Check the water filter.")).toBeVisible();

  await sendLocked(page, followup);
  if (gates === "on") {
    await expect(page.getByText("A locked chat needs a paid plan. Upgrade to use it.")).toBeVisible();
  } else {
    await expect(page.getByText("Check the drain hose.")).toBeVisible();
  }
  expect(await account.read()).toMatchObject({ holds: 0, confirms: 0, tracks: 0 });
});
