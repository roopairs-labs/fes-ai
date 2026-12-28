import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import { ConvexHttpClient } from "convex/browser";
import type { Locator } from "@playwright/test";

import { expect, test as base } from "./support/fixtures";
import type { NewPerson, Person } from "./support/people";
import { CONVEX_URL, OUTSIDE_URL } from "./support/server";

const EQUIPMENT = "Walk-in cooler";

type OpenRequest = {
  detail: Locator;
  question: Locator;
  history: Locator;
  /** An admin on the same team changes the request from somewhere else. */
  scheduleElsewhere: () => Promise<void>;
};

const test = base.extend<{ openRequest: () => Promise<OpenRequest> }>({
  /** Signs in as a member with one request, and opens it on the Requests page. */
  openRequest: async ({ page, request, signIn }, provide) => {
    const backendAs = async ({ id }: Person) => {
      const client = new ConvexHttpClient(CONVEX_URL);
      client.setAuth(await (await request.get(`${OUTSIDE_URL}/token?user=${id}`)).text());
      return client;
    };
    await provide(async () => {
      const member = await signIn({ seat: "member" });
      const id = await (await backendAs(member)).mutation(api.serviceRequests.requests.create, {
        workspaceId: member.workspaceId as Id<"workspaces">,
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
      // The question covers the request, which hides it from getByRole.
      const detail = page.getByRole("dialog", { name: EQUIPMENT, includeHidden: true });
      return {
        detail,
        question: page.getByRole("dialog", { name: "Cancel this request?" }),
        history: detail.getByRole("list", { name: "Status history" }).getByRole("listitem"),
        scheduleElsewhere: async () => {
          const data: NewPerson = { seat: "admin", workspaceId: member.workspaceId! };
          const admin: Person = await (await request.post(`${OUTSIDE_URL}/people`, { data })).json();
          await (await backendAs(admin)).mutation(api.serviceRequests.requests.updateStatus, {
            id,
            status: "scheduled",
            expectedRevision: 1,
          });
        },
      };
    });
  },
});

test("a new status is read out, and Cancel request asks first", async ({ page, openRequest }) => {
  const { detail, question, history } = await openRequest();
  const cancel = detail.getByRole("button", { name: "Cancel request" });
  await detail.getByLabel("New status").selectOption("Contacted");
  await detail.getByRole("button", { name: "Update" }).press("Enter");
  await expect(detail.getByRole("status")).toHaveText("Status changed to Contacted.");

  // After Update, Cancel request is the next stop. One more Enter there must not cancel.
  await page.keyboard.press("Tab");
  await expect(cancel).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(question.getByRole("button", { name: "Keep request" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(question).toBeHidden();
  await expect(history).toHaveText([/^Submitted/, /^Contacted/]);

  await cancel.click();
  await question.getByRole("button", { name: "Cancel request" }).click();
  await expect(detail.getByText("This request is cancelled. Only an admin can reopen it.")).toBeVisible();
  await expect(detail.getByRole("status")).toHaveText("Status changed to Cancelled.");
});

test("picking Cancelled from the list asks first too", async ({ openRequest }) => {
  const { detail, question, history } = await openRequest();
  await detail.getByLabel("New status").selectOption("Cancelled");
  await detail.getByRole("button", { name: "Update" }).click();
  await question.getByRole("button", { name: "Keep request" }).click();
  await expect(question).toBeHidden();
  await expect(history).toHaveText([/^Submitted/]);

  await detail.getByRole("button", { name: "Update" }).click();
  await question.getByRole("button", { name: "Cancel request" }).click();
  await expect(history).toHaveText([/^Submitted/, /^Cancelled/]);
});

test("a request a teammate changed while the question was open isn't cancelled", async ({ openRequest }) => {
  const { detail, question, history, scheduleElsewhere } = await openRequest();
  await detail.getByRole("button", { name: "Cancel request" }).click();
  await expect(question).toBeVisible();
  await scheduleElsewhere();
  await expect(detail.locator("[data-status=scheduled]").first()).toBeVisible();
  await question.getByRole("button", { name: "Cancel request" }).click();
  await expect(detail.getByRole("alert")).toContainText("This request changed to Scheduled while you were editing. Nothing was saved.");
  await expect(history).toHaveText([/^Submitted/, /^Scheduled/]);
});

for (const colorScheme of ["light", "dark"] as const) {
  test.describe(`in ${colorScheme} mode`, () => {
    test.use({ colorScheme });

    // The browser draws the open list itself. It isn't in the page or in a picture of it.
    test(`the list of statuses is ${colorScheme} too`, async ({ openRequest }) => {
      const status = (await openRequest()).detail.getByLabel("New status");
      await expect(status).toBeVisible();
      const drawn = await status.evaluate((list) => getComputedStyle(list).colorScheme);
      expect(drawn.includes("dark")).toBe(colorScheme === "dark");
    });
  });
}
