import type { Page } from "@playwright/test";
import { api } from "@whirl/backend/convex/_generated/api";

import { interceptConvex } from "../support/convex-traffic";
import { expect, test as base } from "../support/fixtures";

const SEND = api.procurement.request;
const CHECK = api.procurement.manualReceipt;

const DRILL = {
  "Product link": "https://www.homedepot.com/p/Hammer-Drill/317191212",
  "What is it?": "Hammer drill",
  Quantity: "2",
  "Spend up to": "450",
  "Ship to": "Harbor Street, 100 Main St",
  "PO number": "PO-7",
};

async function requestsOn(page: Page) {
  const form = page.getByRole("dialog");
  const field = (name: string) => form.getByLabel(name);
  return {
    convex: await interceptConvex(page),
    form,
    field,
    button: (name: string) => form.getByRole("button", { name, exact: true }),
    openNew: () => page.getByRole("button", { name: "New purchase request" }).first().click(),
    goTo: (name: string) => page.getByRole("button", { name, exact: true }).click(),
    async fillIn(details: Record<string, string>) {
      for (const [name, value] of Object.entries(details)) await field(name).fill(value);
    },
    async shows(details: Record<string, string>) {
      for (const [name, value] of Object.entries(details)) await expect(field(name)).toHaveValue(value);
    },
    listed: page.getByRole("listitem").filter({ hasText: "Hammer drill" }),
  };
}

const test = base.extend<{ requests: Awaited<ReturnType<typeof requestsOn>> }>({
  requests: async ({ page, signIn }, provide) => {
    const requests = await requestsOn(page);
    await signIn();
    await page.goto("/orders");
    await provide(requests);
  },
});

test("closing the form keeps what was typed, until Cancel", async ({ page, requests }) => {
  const { form, field, button, openNew, fillIn, shows } = requests;
  await openNew();
  await fillIn(DRILL);
  await page.keyboard.press("Escape");
  await expect(form).toBeHidden();

  await openNew();
  await shows(DRILL);
  await field("Quantity").fill("3");
  await page.mouse.click(5, 5);
  await expect(form).toBeHidden();

  const gasket = "/orders#url=https%3A%2F%2Fwww.lowes.com%2Fpd%2Fgasket%2F1000123456&title=Gasket";
  await page.goto(gasket);
  await shows({ "What is it?": "Gasket", "Ship to": "" });
  await field("Ship to").fill("Oak Street");
  await page.keyboard.press("Escape");
  await page.goto(gasket);
  await shows({ "What is it?": "Gasket", "Ship to": "Oak Street", Quantity: "1" });
  // Another link while the form is open, and then one after it's closed.
  await page.goto(`${gasket}&qty=5`);
  await shows({ "What is it?": "Gasket", "Ship to": "Oak Street", Quantity: "5" });
  await page.keyboard.press("Escape");
  await page.goto(`${gasket}&qty=6`);
  await shows({ "What is it?": "Gasket", "Ship to": "Oak Street", Quantity: "6" });
  await button("Cancel").click();

  await openNew();
  await shows({ ...DRILL, Quantity: "3" });
  await button("Cancel").click();
  await openNew();
  await expect(field("What is it?")).toHaveValue("");
});

test.describe("when a send gets no answer", () => {
  // Each one has to outlast the five seconds before the form says so.
  test.describe.configure({ timeout: 90_000 });

  test("the form says so and can be closed, and the request is sent once", async ({ page, requests }) => {
    const { convex, form, button, openNew, fillIn, shows, listed } = requests;
    const sent = page.getByText("Sent for approval.", { exact: true });
    await openNew();
    await fillIn(DRILL);
    convex.hold(SEND);
    await button("Send for approval").click();
    // The form stays until it has said why nothing happens yet.
    await page.keyboard.press("Escape");
    await expect(form.getByText("Your request is still sending.")).toBeVisible();
    await button("Close").click();
    await expect(form).toBeHidden();

    await openNew();
    await shows(DRILL);
    await expect(form.getByText("Your last request is still sending.")).toBeVisible();
    convex.release(SEND);
    await expect(form).toBeHidden();
    await expect(sent).toHaveCount(1);
    await expect(listed).toHaveCount(1);
    expect(convex.sent(SEND)).toHaveLength(1);

    await openNew();
    await shows({ "What is it?": "", Quantity: "1" });
  });

  test("closed before the answer, a message says it was sent, also in a chat", async ({ page, requests }) => {
    const { convex, form, button, openNew, goTo, fillIn, listed } = requests;
    await page.setViewportSize({ width: 390, height: 664 });
    await openNew();
    await fillIn(DRILL);
    convex.hold(SEND);
    await button("Send for approval").click();
    await expect(button("Close")).toBeInViewport({ ratio: 1 });
    await expect(form.getByText("Your request is still sending.")).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Escape");
    await expect(form).toBeHidden();
    await goTo("Chat");
    await expect(page.getByPlaceholder("Ask anything")).toBeVisible();
    convex.release(SEND);
    await expect(page.getByText("Your purchase request was sent for approval.")).toHaveCount(1);
    await goTo("Orders");
    await expect(listed).toHaveCount(1);
    await openNew();
    await expect(button("Send for approval")).toBeVisible();
    await expect(form.getByLabel("What is it?")).toHaveValue("");
  });

  test("closed before a no, a message says so and the details are still there", async ({ page, requests }) => {
    const { convex, form, button, openNew, goTo, fillIn, shows, listed } = requests;
    await openNew();
    await fillIn(DRILL);
    convex.hold(SEND);
    await button("Send for approval").click();
    await button("Close").click();
    await goTo("New");
    await expect(page.getByPlaceholder("Ask anything")).toBeVisible();
    convex.fail(SEND);
    convex.release(SEND);
    await expect(page.getByText("Your purchase request wasn't sent.")).toHaveCount(1);

    await goTo("Orders");
    await openNew();
    await shows(DRILL);
    await expect(form.getByRole("alert")).toHaveText("Couldn't send that request. Try again.");
    convex.heal(SEND);
    await button("Send for approval").click();
    await expect(form).toBeHidden();
    await expect(listed).toHaveCount(1);
    const [first, second] = convex.sent(SEND);
    expect(second.requestKey).toBe(first.requestKey);
  });
});

test("after a reload, a check that fails can be tried again or left for a new request", async ({ page, requests }) => {
  const { convex, form, button, field, openNew, fillIn } = requests;
  await openNew();
  await fillIn(DRILL);
  convex.hold(SEND);
  await button("Send for approval").click();
  page.once("dialog", (leave) => leave.accept());
  convex.fail(CHECK);
  await page.reload();

  await openNew();
  await expect(form.getByText("Couldn’t check your last request.")).toBeVisible();
  convex.heal(CHECK);
  await button("Check again").click();
  await expect(form.getByText("Your last request wasn’t confirmed.")).toBeVisible();
  await button("Close").click();

  convex.fail(CHECK);
  await openNew();
  await button("Start a separate request").click();
  await expect(field("What is it?")).toHaveValue("");
  await expect(button("Send for approval")).toBeEnabled();
});
