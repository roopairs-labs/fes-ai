import type { APIRequestContext, Page } from "@playwright/test";

import { api } from "@whirl/backend/convex/_generated/api";

import { elsewhere } from "./settings/helpers";
import { billingAccount, billingCustomerId } from "./support/billing";
import { expect, test } from "./support/fixtures";
import { KEY_ANSWER } from "./support/key-providers";
import { CATALOG_MODEL } from "./support/model";
import { OVER_THE_LIMIT, PARTWAY, PLAN_ANSWER } from "./support/plans";
import { PROVIDER_WORDS } from "./support/responses";
import { OUTSIDE_URL } from "./support/server";

/* A chat on the person's own plan or key, from the model menu to the one press
   that leaves it. Both are off in production, so this needs E2E_AI_PLANS=on,
   and E2E_OWN_KEYS=on for the key. */

const picker = (page: Page) => page.getByRole("button", { name: "Choose model" });
const box = (page: Page) => page.getByPlaceholder("Ask anything");
const fesAiButton = (page: Page) => page.getByRole("button", { name: "Use FES AI for this chat" });
const planGroup = (page: Page) => page.getByRole("group", { name: "Your ChatGPT plan" });
const paidGatesOn = process.env.E2E_BILLING === "on" && process.env.E2E_CAPABILITY_GATES === "on";

/** Words no other run sends, so that the stand-in counts this run's replies. */
const unique = (message: string) => `${message} (${crypto.randomUUID().slice(0, 8)})`;

async function send(page: Page, message: string) {
  await box(page).fill(message);
  await box(page).press("Enter");
}

async function expectOwnThinking(page: Page) {
  await picker(page).click();
  await expect(page.getByRole("slider", { name: "Thinking level" })).toBeVisible();
  await page.keyboard.press("Escape");
  await box(page).fill("/");
  const menu = page.getByRole("menu", { name: "Composer commands" });
  const thinking = menu.getByRole("menuitem", { name: /^Thinking/ });
  await expect(thinking).toBeVisible();
  await expect(thinking).not.toContainText("Upgrade");
  await expect(menu.getByRole("menuitem", { name: /^Web search/ })).toContainText("Upgrade");
  await page.keyboard.press("Escape");
}

async function pickPlanModel(page: Page) {
  await page.goto("/");
  await picker(page).click();
  await planGroup(page).getByRole("button", { name: "GPT-5.5", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(picker(page)).toContainText("GPT-5.5");
  await expect(picker(page)).toContainText("ChatGPT plan");
}

/** The reply ended on a banner of ours, and nothing is left spinning. */
async function expectStopped(page: Page, banner: string) {
  await expect(page.getByText(banner)).toBeVisible();
  await expect(page.getByRole("button", { name: "Stop generating" })).toBeHidden();
  await expect(fesAiButton(page)).toBeVisible();
  await expect(page.getByText(PROVIDER_WORDS)).toHaveCount(0);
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

  test("keeps thinking on their own plan with paid gates on", async ({ page, request, signIn }) => {
    test.skip(!paidGatesOn, "Needs the billed capability gates.");
    const account = billingAccount(request, billingCustomerId(await signIn()));
    await account.set({ plan: "free", balances: { messages: 12 } });
    await connectPlan(page, request);
    await pickPlanModel(page);

    await expectOwnThinking(page);
    await send(page, unique("How should I check refrigerant pressure?"));
    await expect(page.getByText(PLAN_ANSWER)).toBeVisible();
    expect(await account.read()).toMatchObject({ holds: 0, confirms: 0, tracks: 0 });
  });

  test("pick it, leave it with one press once it is used up, and hear when it is gone", async ({
    page, request, setReply, signIn,
  }) => {
    const question = unique(`Why is the walk-in warm?`);
    const next = unique(`Check the evaporator, ${OVER_THE_LIMIT}`);
    const ours = "FES AI answered this one.";
    await setReply({ to: next, steps: [{ text: ours }] });
    await signIn();
    await connectPlan(page, request);
    await pickPlanModel(page);

    await send(page, question);
    await expect(page.getByText(PLAN_ANSWER)).toBeVisible();
    await expectFreeMessagesLeft(page, 30);

    await send(page, next);
    await expect(page.getByText("Your ChatGPT plan has reached its limit.")).toBeVisible();
    await expect(page.getByText("The limit lasts until")).toBeVisible();
    expect(await timesAnswered(request, next)).toBe(0);

    await fesAiButton(page).click();
    await expect(page.getByText(ours)).toBeVisible();
    await expect(fesAiButton(page)).toBeHidden();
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

  test("a reply that fails partway says why in our words", async ({
    page, request, setReply, signIn,
  }) => {
    const question = unique(`Why is the ice machine slow? ${PARTWAY}`);
    await setReply({ to: question, steps: [{ text: "Nobody should have asked." }] });
    await signIn();
    await connectPlan(page, request);
    await pickPlanModel(page);

    await send(page, question);
    await expectStopped(page, "Your ChatGPT plan has reached its limit.");
    await page.reload();
    await expectStopped(page, "Your ChatGPT plan has reached its limit.");
    expect(await timesAnswered(request, question)).toBe(0);
  });

  test("someone who continues a shared chat never gets the plan in it", async ({
    page, request, setReply, signIn,
  }) => {
    const question = unique(`Why is the reach-in frosting over?`);
    const next = unique(`And the door gasket?`);
    const ours = "Check the gasket for gaps.";
    await setReply({ to: next, steps: [{ text: ours }] });
    await signIn();
    await connectPlan(page, request);
    await pickPlanModel(page);
    await send(page, question);
    await expect(page.getByText(PLAN_ANSWER)).toBeVisible();
    await page.getByRole("button", { name: "Share this conversation" }).click();
    await page.getByRole("button", { name: "Create link" }).click();
    const link = (await page.getByRole("button", { name: "Open", exact: true }).getAttribute("href"))!;

    await signIn({ firstName: "Ann" });
    await page.goto(link);
    await page.getByRole("button", { name: "Continue this chat" }).click();
    await expect(page).toHaveURL(/\/thread\//);
    await expect(picker(page)).toContainText("Free");
    await picker(page).click();
    await expect(planGroup(page)).toHaveCount(0);
    await expect(picker(page)).not.toContainText("ChatGPT");
    await page.keyboard.press("Escape");

    await send(page, next);
    await expect(page.getByText(ours)).toBeVisible();
    expect(await timesAnswered(request, next)).toBe(1);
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

  test("keeps thinking on their own direct key with paid gates on", async ({ addPerson, browserName, page, request, signIn }) => {
    test.skip(!paidGatesOn, "Needs the billed capability gates.");
    await listModel(await elsewhere(await addPerson({ seat: "platform-admin" })));
    const account = billingAccount(request, billingCustomerId(await signIn()));
    await account.set({ plan: "free", balances: { messages: 12 } });
    await saveKey(page, `good-key-${browserName}`);
    await pickKeyModel(page);

    await expectOwnThinking(page);
    await send(page, unique("What can make the condenser fan stop?"));
    await expect(page.getByText(KEY_ANSWER)).toBeVisible();
    expect(await account.read()).toMatchObject({ holds: 0, confirms: 0, tracks: 0 });
  });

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
    const question = unique(`What does a sight glass show?`);
    const ours = "FES AI answered this one too.";
    await setReply({ to: question, steps: [{ text: ours }] });
    await listModel(await elsewhere(await addPerson({ seat: "platform-admin" })));
    await signIn();
    await saveKey(page, `no-chats-key-${browserName}`);
    await pickKeyModel(page);

    await send(page, question);
    await expectStopped(page, "OpenAI won't let your key use this model.");
    await expect(page.getByText("Incorrect API key provided.")).toHaveCount(0);
    expect(await timesAnswered(request, question)).toBe(0);

    await fesAiButton(page).click();
    await expect(page.getByText(ours)).toBeVisible();
    expect(await timesAnswered(request, question)).toBe(1);
    await expectFreeMessagesLeft(page, 29);
  });

  test("a reply tried again after the key is removed says so, and moves with one press", async ({
    addPerson, browserName, page, request, setReply, signIn,
  }) => {
    const question = unique(`What does subcooling tell me?`);
    const ours = "FES AI answered once the key was gone.";
    await setReply({ to: question, steps: [{ text: ours }] });
    await listModel(await elsewhere(await addPerson({ seat: "platform-admin" })));
    await signIn();
    await saveKey(page, `good-key-${browserName}`);
    await pickKeyModel(page);
    await send(page, question);
    await expect(page.getByText(KEY_ANSWER)).toBeVisible();
    await expect(page).toHaveURL(/\/thread\//);
    const chat = page.url();

    await page.goto("/settings/models");
    await page.getByRole("button", { name: "Remove OpenAI key" }).click();
    await page.getByRole("button", { name: "Remove?" }).click();
    await expect(page.getByRole("button", { name: "Add OpenAI key" })).toBeVisible();

    await page.goto(chat);
    await page.getByText(KEY_ANSWER).hover();
    await page.getByRole("button", { name: "Retry message" }).click();
    await expectStopped(page, "This message was for your OpenAI key, which can't answer it now.");
    expect(await timesAnswered(request, question)).toBe(0);

    await fesAiButton(page).click();
    await expect(page.getByText(ours)).toBeVisible();
    expect(await timesAnswered(request, question)).toBe(1);
  });

  test("an account that is out of money says so, and its key still works", async ({
    addPerson, browserName, page, request, setReply, signIn,
  }) => {
    const question = unique(`What is superheat?`);
    await setReply({ to: question, steps: [{ text: "Nobody should have asked." }] });
    await listModel(await elsewhere(await addPerson({ seat: "platform-admin" })));
    await signIn();
    const key = `unpaid-key-${browserName}`;
    await saveKey(page, key);
    await pickKeyModel(page);

    await send(page, question);
    await expectStopped(page, "Your OpenAI account is out of credit or at its spending limit.");
    expect(await timesAnswered(request, question)).toBe(0);

    await page.goto("/settings/models");
    await expect(page.getByText(`Ends in ${key.slice(-4)} · Working`)).toBeVisible();
  });
});
