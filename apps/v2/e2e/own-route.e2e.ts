import type { APIRequestContext, Page } from "@playwright/test";

import { api } from "@whirl/backend/convex/_generated/api";

import { elsewhere } from "./settings/helpers";
import { expect, test } from "./support/fixtures";
import { KEY_ANSWER } from "./support/key-providers";
import { CATALOG_MODEL } from "./support/model";
import { OVER_THE_LIMIT, PLAN_ANSWER } from "./support/plans";
import { OUTSIDE_URL } from "./support/server";

/* A chat on the person's own plan or key, from the model menu to the one press
   that leaves it. Both are off in production, so this needs E2E_AI_PLANS=on,
   and E2E_OWN_KEYS=on for the key. */

const picker = (page: Page) => page.getByRole("button", { name: "Choose model" });
const box = (page: Page) => page.getByPlaceholder("Ask anything");
const useOurs = (page: Page) => page.getByRole("button", { name: "Use FES AI for this chat" });
const planGroup = (page: Page) => page.getByRole("group", { name: "Your ChatGPT plan" });

async function send(page: Page, message: string) {
  await box(page).fill(message);
  await box(page).press("Enter");
}

async function expectFreeMessagesLeft(page: Page, left: number) {
  await picker(page).click();
  await expect(page.getByText(`${left} of 30 free messages left.`)).toBeVisible();
  await page.keyboard.press("Escape");
}

async function timesAnswered(request: APIRequestContext, to: string): Promise<number> {
  const response = await request.get(`${OUTSIDE_URL}/replies`, { params: { to } });
  return (await response.json()).streamed;
}

async function connectPlan(page: Page, request: APIRequestContext) {
  await page.goto("/settings/models");
  const plan = page.getByRole("group", { name: "ChatGPT plan", exact: true });
  await plan.getByRole("button", { name: "Connect ChatGPT" }).click();
  const notice = page.getByRole("dialog", { name: "Connect your ChatGPT plan" });
  await notice.getByRole("checkbox").check();
  await notice.getByRole("button", { name: "Continue" }).click();
  const code = await plan.getByRole("textbox", { name: "Your ChatGPT code" }).inputValue();
  await request.put(`${OUTSIDE_URL}/plans`, { data: { code, says: "approved" } });
  await expect(plan).toContainText("Connected · Plus");
}

async function disconnectPlan(page: Page) {
  await page.goto("/settings/models");
  const plan = page.getByRole("group", { name: "ChatGPT plan", exact: true });
  await plan.getByRole("button", { name: "Disconnect ChatGPT" }).click();
  await plan.getByRole("button", { name: "Disconnect?" }).click();
  await expect(plan).toContainText("Not connected");
}

test.describe("on their own plan", () => {
  test.skip(process.env.E2E_AI_PLANS !== "on", "Needs E2E_AI_PLANS=on, so that there is a plan to connect.");

  test("pick it, leave it with one press once it is used up, and hear when it is gone", async ({
    browserName, page, request, setReply, signIn,
  }) => {
    const question = `Why is the walk-in warm? Asked in ${browserName}.`;
    const next = `Check the evaporator, ${OVER_THE_LIMIT}, in ${browserName}.`;
    const ours = "FES AI answered this one.";
    await setReply({ to: next, steps: [{ text: ours }] });
    await signIn();
    await connectPlan(page, request);

    await page.goto("/");
    await picker(page).click();
    await planGroup(page).getByRole("button", { name: "GPT-5.5", exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(picker(page)).toContainText("GPT-5.5");
    await expect(picker(page)).toContainText("ChatGPT plan");

    await send(page, question);
    await expect(page.getByText(PLAN_ANSWER)).toBeVisible();
    await expectFreeMessagesLeft(page, 30);

    await send(page, next);
    await expect(page.getByText("Your ChatGPT plan has reached its limit.")).toBeVisible();
    await expect(page.getByText("The limit lasts until")).toBeVisible();
    expect(await timesAnswered(request, next)).toBe(0);

    await useOurs(page).click();
    await expect(page.getByText(ours)).toBeVisible();
    await expect(useOurs(page)).toBeHidden();
    await expect(picker(page)).not.toContainText("ChatGPT");
    expect(await timesAnswered(request, next)).toBe(1);
    await expectFreeMessagesLeft(page, 29);

    /* The saved pick goes back to the plan's model on a new visit. */
    await page.goto("/");
    await expect(picker(page)).toContainText("ChatGPT plan");
    await disconnectPlan(page);
    await expect(page.getByText(/No ChatGPT plan is ready to use/)).toBeVisible();

    await page.goto("/");
    await expect(picker(page)).not.toContainText("ChatGPT");
    await picker(page).click();
    await expect(planGroup(page)).toHaveCount(0);
  });
});

test.describe("on their own key", () => {
  test.skip(process.env.E2E_OWN_KEYS !== "on", "Needs E2E_OWN_KEYS=on, so that there are keys to save.");

  /** Lists the one model in the catalog that an OpenAI key answers. */
  async function listModel(staff: Awaited<ReturnType<typeof elsewhere>>) {
    const model = { slug: CATALOG_MODEL, displayName: "GPT-5.4", company: "OpenAI", modelName: "GPT-5.4" };
    /* The other browser may have listed it first. */
    await staff.action(api.models.create, model).catch(() => {});
    const listed = await staff.query(api.models.listEnabled);
    expect(listed.map(({ slug }) => slug)).toContain(CATALOG_MODEL);
  }

  async function saveKey(page: Page, key: string) {
    await page.goto("/settings/models");
    await page.getByRole("button", { name: "Add OpenAI key" }).click();
    await page.getByLabel("OpenAI API key").fill(key);
    await page.getByRole("button", { name: "Save key", exact: true }).click();
    await expect(page.getByText(/Ends in .{4} · Working/)).toBeVisible();
  }

  async function pickKeyModel(page: Page) {
    await page.goto("/");
    await picker(page).click();
    await page.getByRole("button", { name: /^GPT-5\.4 ?Your key$/ }).click();
    await page.keyboard.press("Escape");
    await expect(picker(page)).toContainText("GPT-5.4");
  }

  test("a model on it says so, and its answer uses no free message", async ({ addPerson, browserName, page, signIn }) => {
    await listModel(await elsewhere(await addPerson({ seat: "platform-admin" })));
    await signIn();
    await saveKey(page, `good-key-${browserName}`);
    await pickKeyModel(page);

    await send(page, `What does a TXV do? Asked in ${browserName}.`);
    await expect(page.getByText(KEY_ANSWER)).toBeVisible();
    await expectFreeMessagesLeft(page, 30);
  });

  test("a reply the key is turned down for moves to FES AI with one press", async ({
    addPerson, browserName, page, request, setReply, signIn,
  }) => {
    const question = `What does a sight glass show? Asked in ${browserName}.`;
    const ours = "FES AI answered this one too.";
    await setReply({ to: question, steps: [{ text: ours }] });
    await listModel(await elsewhere(await addPerson({ seat: "platform-admin" })));
    await signIn();
    await saveKey(page, `spent-key-${browserName}`);
    await pickKeyModel(page);

    await send(page, question);
    await expect(page.getByText("OpenAI won't let your key use this model.")).toBeVisible();
    expect(await timesAnswered(request, question)).toBe(0);

    await useOurs(page).click();
    await expect(page.getByText(ours)).toBeVisible();
    expect(await timesAnswered(request, question)).toBe(1);
    await expectFreeMessagesLeft(page, 29);
  });
});
