import { api } from "@whirl/backend/convex/_generated/api";
import type { Page } from "@playwright/test";

import { interceptConvex } from "../support/convex-traffic";
import { expect, test } from "../support/fixtures";
import { TRACKER_URL } from "../support/tracker";

async function addServer(page: Page, name: string) {
  const card = page.locator("section").filter({ has: page.getByText("Custom MCP servers", { exact: true }) }).last();
  await card.getByRole("button", { name: "Add server", exact: true }).click();
  await card.getByLabel("Name").fill(name);
  await card.getByLabel("Server URL").fill(`${TRACKER_URL}/mcp`);
  await card.getByRole("button", { name: "Add server", exact: true }).click();
  await expect(card.getByRole("button", { name: `Edit ${name}` })).toBeVisible();
}

test("an edited message is tagged with the apps its new words name", async ({ page, signIn, setReply }, { project }) => {
  const asked = `what is due, ${project.name}?`;
  const edited = `who is paid, ${project.name}?`;
  await setReply({ to: asked, steps: [{ text: "Boiler 4." }] });
  await setReply({ to: edited, steps: [{ text: "Payday is Friday." }] });
  const convex = await interceptConvex(page);
  await signIn();
  await page.goto("/integrations");
  await page.getByRole("button", { name: /^Advanced/ }).click();
  await addServer(page, "Tracker");
  await addServer(page, "Payroll");

  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(`@Tracker ${asked}`);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await expect(page.getByText("Boiler 4.")).toBeVisible();

  await page.getByText(`@Tracker ${asked}`).hover();
  await page.getByRole("button", { name: "Edit message" }).click();
  await page.getByRole("textbox", { name: "Edit message" }).fill(`@Payroll ${edited}`);
  await page.keyboard.press("Enter");
  await expect(page.getByText("Payday is Friday.")).toBeVisible();

  await page.getByText(`@Payroll ${edited}`).hover();
  await page.getByRole("button", { name: "Edit message" }).click();
  await page.getByRole("textbox", { name: "Edit message" }).fill(edited);
  await page.keyboard.press("Enter");
  await expect.poll(() => convex.sent(api.messages.updateUserMessage).length).toBe(2);

  const tags = convex.sent(api.messages.updateUserMessage).map(({ integrations }) => integrations?.map(({ name }) => name));
  expect(tags).toEqual([["Payroll"], []]);
});
