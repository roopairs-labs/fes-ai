import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import { ConvexHttpClient } from "convex/browser";
import type { Locator } from "@playwright/test";

import { expect, test as base } from "./support/fixtures";
import { CONVEX_URL, OUTSIDE_URL } from "./support/server";

const EQUIPMENT = "Walk-in cooler";

const test = base.extend<{ openRequest: () => Promise<Locator> }>({
  /** Signs in as a member with one request, and opens it on the Requests page. */
  openRequest: async ({ page, request, signIn }, provide) => {
    await provide(async () => {
      const { id, workspaceId } = await signIn({ seat: "member" });
      const backend = new ConvexHttpClient(CONVEX_URL);
      backend.setAuth(await (await request.get(`${OUTSIDE_URL}/token?user=${id}`)).text());
      await backend.mutation(api.serviceRequests.requests.create, {
        workspaceId: workspaceId as Id<"workspaces">,
        requestKey: "requests-page",
        company: { name: "Bay Cold Service", phone: "4155550100", source: "fes" },
        equipment: EQUIPMENT,
        problem: "Warm since this morning",
        urgency: "today",
        zip: "94122",
        contactName: "Dana Ortiz",
        contactPhone: "415-555-0199",
      });
      await page.goto("/requests");
      await page.getByRole("button", { name: new RegExp(`^${EQUIPMENT}`) }).press("Enter");
      return page.getByRole("dialog", { name: EQUIPMENT });
    });
  },
});

for (const colorScheme of ["light", "dark"] as const) {
  test.describe(`in ${colorScheme} mode`, () => {
    test.use({ colorScheme });

    // The browser draws the open list itself. It isn't in the page or in a picture of it.
    test(`the list of statuses is ${colorScheme} too`, async ({ openRequest }) => {
      const status = (await openRequest()).getByLabel("New status");
      await expect(status).toBeVisible();
      const drawn = await status.evaluate((list) => getComputedStyle(list).colorScheme);
      expect(drawn.includes("dark")).toBe(colorScheme === "dark");
    });
  });
}
