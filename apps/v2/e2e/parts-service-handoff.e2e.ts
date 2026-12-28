import type { Page } from "@playwright/test";

import { expect, test } from "./support/fixtures";

const GASKET = "I need a replacement door gasket for a True T-49 refrigerator. Compare my options.";
const INSTALL = "Who can install it near 94538?";
const REPAIR = "Who repairs True refrigerators near 94538?";
const BACK_TO_PARTS = "Find a True T-49 door gasket.";
const COMPANY = "Fixture Fremont Refrigeration";
const STORE_REPLY = "Check the gasket part number against your model before ordering.";
const FALLBACK = "No True service matches near 94538. This is a local refrigeration company, not a confirmed True servicer.";

async function ask(page: Page, text: string) {
  await page.getByPlaceholder("Ask anything").fill(text);
  await page.getByRole("button", { name: "Send message" }).click();
}

test("parts to installer to repair and back to parts in the same signed-in chat", async ({ page, setReply, signIn }) => {
  await page.route("https://tiles.openfreemap.org/**", (route) => route.fulfill({
    json: { version: 8, sources: {}, layers: [] },
  }));
  for (const to of [GASKET, BACK_TO_PARTS]) {
    await setReply({
      to,
      steps: [
        { tool: "search_stores", input: { product: "True T-49 door gasket" } },
        { text: STORE_REPLY },
      ],
    });
  }
  for (const to of [INSTALL, REPAIR]) {
    await setReply({
      to,
      steps: [
        { tool: "find_by_brand", input: { brand: "True", relation: to === INSTALL ? "parts" : "services", equipment: "refrigerator", zip: "94538" } },
        { text: FALLBACK },
      ],
    });
  }
  await signIn();
  await page.goto("/");

  await ask(page, GASKET);
  const products = page.getByText(/“True T-49 door gasket” at Home Depot, Lowe's and Amazon · 3 products/);
  await expect(products).toHaveCount(1);
  await expect(page.getByText(STORE_REPLY)).toBeVisible();
  await expect(page.getByRole("search", { name: "Store search" })).toHaveCount(0);

  for (const [index, question] of [INSTALL, REPAIR].entries()) {
    await ask(page, question);
    await expect(page.getByText("True · no matches", { exact: true })).toHaveCount(index + 1);
    await expect(page.getByText(COMPANY, { exact: true }).last()).toBeVisible();
    await expect(page.getByText(FALLBACK, { exact: true })).toHaveCount(index + 1);
    await expect(products).toHaveCount(1);
    await expect(page.getByText("Fixture Parts Counter", { exact: true })).toHaveCount(0);
    await expect(page.getByText(/FES Directory couldn’t look that up|FES Directory couldn't look that up/)).toHaveCount(0);
  }
  const map = page.getByRole("complementary", { name: "Map" });
  if (!(await map.isVisible())) await page.getByRole("button", { name: "Map", exact: true }).last().click();
  await expect(map).toBeVisible();

  await ask(page, BACK_TO_PARTS);
  await expect(products).toHaveCount(2);
  await expect(page.getByText(STORE_REPLY)).toHaveCount(2);
});
