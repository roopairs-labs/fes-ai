import { api } from "@whirl/backend/convex/_generated/api";
import type { Locator, Page } from "@playwright/test";

import { actAs, teamOf } from "../orders/team";
import type { Reply } from "../support/model";
import type { Person } from "../support/people";
import { expect, test } from "../support/fixtures";

const SMALL_PHONE = { width: 320, height: 568 };
const LAPTOP = { width: 1280, height: 800 };

const clickBeside = (page: Page) => page.mouse.click(2, 2);
const scrollTo = (window: Locator, top: number) => window.evaluate((node, to) => node.scrollTo(0, to), top);

/** The whole button can be seen and pressed, at the top of the form and at its end. */
async function staysInView(window: Locator, name: string) {
  const button = window.getByRole("button", { name });
  for (const top of [0, 10_000]) {
    await scrollTo(window, top);
    await expect(button).toBeInViewport({ ratio: 1 });
    await button.click({ trial: true });
  }
}

/** The buttons are the last thing in the window, with no fields showing under them. */
async function endsWithButtons(window: Locator) {
  await scrollTo(window, 0);
  const gap = await window.evaluate(
    (node) =>
      node.getBoundingClientRect().bottom -
      node.querySelector("[data-slot=dialog-sticky-footer]")!.getBoundingClientRect().bottom,
  );
  expect(Math.abs(gap)).toBeLessThan(1);
}

/** Tab brings each field into the open, not behind the buttons at the bottom. */
async function fieldsStayClear(page: Page, first: Locator, last: Locator) {
  await first.focus();
  for (let i = 0; i < 60; i++) {
    /* The field under the buttons, if the one with the focus is. */
    const covered = await page.evaluate(() => {
      const field = document.activeElement!;
      const box = field.getBoundingClientRect();
      const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      if (!top?.closest("[data-slot=dialog-sticky-footer]") || field.closest("[data-slot=dialog-sticky-footer]")) return null;
      return `${field.tagName} ${field.textContent?.slice(0, 40)} from ${Math.round(box.top)} to ${Math.round(box.bottom)}`;
    });
    expect(covered).toBeNull();
    if (await last.evaluate((node) => node === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("Tab never reached the last button.");
}

async function openServiceForm(page: Page, setReply: (reply: Reply) => Promise<void>, asker: string) {
  const question = `Who repairs coolers near 94539? ${asker}`;
  await setReply({
    to: question,
    steps: [{ tool: "search_companies", input: { zip: "94539" } }, { text: "Cal West is the closest." }],
  });
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await expect(page.getByText("Cal West is the closest.")).toBeVisible();
  await page.getByRole("button", { name: "Request service from Cal West Service Inc" }).click();
  const form = page.getByRole("dialog", { name: "Request service" });
  await expect(form).toBeVisible();
  return form;
}

async function openRequest(page: Page, member: Person) {
  await (await actAs(member)).mutation(api.serviceRequests.requests.create, {
    workspaceId: teamOf(member),
    requestKey: "way-out-note",
    company: { name: "Bay Cold Service", phone: "4155550100", source: "fes" },
    equipment: "Walk-in cooler",
    problem: "Warm since this morning",
    urgency: "today",
    zip: "94122",
    contactName: "Dana Ortiz",
    contactPhone: "415-555-0199",
  });
  await page.goto("/requests");
  const row = page.getByRole("button", { name: /^Walk-in cooler/ });
  await row.click();
  return { row, panel: page.getByRole("dialog", { name: "Walk-in cooler" }) };
}

test.describe("on a small phone", () => {
  test.use({ viewport: SMALL_PHONE });

  test("the agent form's Cancel stays in view", async ({ page, signIn }) => {
    await signIn();
    await page.goto("/agents");
    await page.getByRole("button", { name: "New agent" }).click();
    const form = page.getByRole("dialog", { name: "New agent" });
    const instructions = form.getByPlaceholder(/^e\.g\. Help our kitchen managers/);
    await form.getByPlaceholder("Walk-in Cooler Helper").fill("Cooler Helper");
    await instructions.fill("Ask for the brand and the store first.");
    await staysInView(form, "Cancel");
    await endsWithButtons(form);
    await fieldsStayClear(page, form.getByPlaceholder("Walk-in Cooler Helper"), form.getByRole("button", { name: "Create agent" }));

    await scrollTo(form, 0);
    await form.getByRole("button", { name: "Cancel" }).click();
    await expect(form).toHaveCount(0);
  });

  test("the service request form's Cancel stays in view", async ({ page, setReply, signIn }, { project }) => {
    await signIn();
    const form = await openServiceForm(page, setReply, `Phone, ${project.name}`);
    await staysInView(form, "Cancel");
    await endsWithButtons(form);
    await fieldsStayClear(page, form.getByLabel("Equipment"), form.getByRole("button", { name: "Submit request" }));

    await scrollTo(form, 0);
    await form.getByRole("button", { name: "Cancel" }).click();
    await expect(form).toHaveCount(0);
  });

  test("the purchase request form's Cancel stays in view", async ({ page, signIn }) => {
    await signIn();
    await page.goto("/orders");
    await page.getByRole("button", { name: "New purchase request" }).first().click();
    const form = page.getByRole("dialog", { name: "New purchase request" });
    await staysInView(form, "Cancel");
    await endsWithButtons(form);
    await fieldsStayClear(page, form.getByLabel("Product link"), form.getByRole("button", { name: "Send for approval" }));

    await scrollTo(form, 0);
    await form.getByRole("button", { name: "Cancel" }).click();
    await expect(form).toHaveCount(0);
  });

  test("a half-written note stays, and Close stays in view", async ({ page, signIn }) => {
    const { row, panel } = await openRequest(page, await signIn({ seat: "member" }));
    const note = panel.getByRole("textbox", { name: "Note" });
    await note.fill("Tech comes Tuesday at 9");
    await page.keyboard.press("Escape");
    await expect(note).toHaveValue("Tech comes Tuesday at 9");
    await staysInView(panel, "Close");
    await panel.getByRole("button", { name: "Close" }).click();
    await expect(panel).toHaveCount(0);

    /* With nothing written there's nothing to keep. */
    await row.click();
    await expect(note).toHaveValue("");
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
  });
});

test.describe("on a laptop", () => {
  test.use({ viewport: LAPTOP });

  test("the service request form's Submit is in view as it opens", async ({ page, setReply, signIn }, { project }) => {
    await signIn();
    const form = await openServiceForm(page, setReply, `Laptop, ${project.name}`);
    await expect(form.getByRole("button", { name: "Submit request" })).toBeInViewport({ ratio: 1 });
  });

  test("a click beside a request keeps a half-written note", async ({ page, signIn }) => {
    const { panel } = await openRequest(page, await signIn({ seat: "member" }));
    const note = panel.getByRole("textbox", { name: "Note" });
    await note.fill("Tech comes Tuesday at 9");
    await clickBeside(page);
    await expect(note).toHaveValue("Tech comes Tuesday at 9");
    await note.fill("");
    await clickBeside(page);
    await expect(panel).toHaveCount(0);
  });
});
