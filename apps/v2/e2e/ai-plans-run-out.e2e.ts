import type { APIRequestContext, Page } from "@playwright/test";

import { api } from "@whirl/backend/convex/_generated/api";

import { elsewhere } from "./settings/helpers";
import { billingAccount, billingCustomerId } from "./support/billing";
import { expect, test } from "./support/fixtures";
import { KEY_ANSWER } from "./support/key-providers";
import { CATALOG_MODEL } from "./support/model";
import { OVER_THE_LIMIT, PLAN_ANSWER } from "./support/plans";
import type { Person } from "./support/people";
import { PROVIDER_WORDS } from "./support/responses";
import { OUTSIDE_URL } from "./support/server";

/* What happens to a reply when the plan or key it runs on has nothing left:
   Settings > Models says what to do, and the reply says what it did. */

test.skip(
  process.env.E2E_AI_PLANS !== "on" || process.env.E2E_OWN_KEYS !== "on",
  "Needs E2E_AI_PLANS=on and E2E_OWN_KEYS=on, so that there is somewhere to move to.",
);

const billingOn = process.env.E2E_BILLING === "on";

const picker = (page: Page) => page.getByRole("button", { name: "Choose model" });
const box = (page: Page) => page.getByPlaceholder("Ask anything");
const setting = (page: Page) => page.getByRole("button", { name: /^When a plan or key runs out:/ });
const choice = (page: Page, name: string) => page.getByRole("menuitemradio", { name: new RegExp(`^${name}`) });
const fesAiButton = (page: Page) => page.getByRole("button", { name: "Use FES AI for this chat" });
const plan = (page: Page, name: string) => page.getByRole("group", { name: `${name} plan`, exact: true });

/** Words no other run sends. Past the limit on every made-up plan. */
const overTheLimit = () => `Why is the walk-in warm, ${OVER_THE_LIMIT}? (${crypto.randomUUID().slice(0, 8)})`;

async function send(page: Page, message: string) {
  await box(page).fill(message);
  await box(page).press("Enter");
}

async function connect(page: Page, request: APIRequestContext, name: string) {
  await page.goto("/settings/models");
  await plan(page, name).getByRole("button", { name: `Connect ${name}` }).click();
  const notice = page.getByRole("dialog", { name: `Connect your ${name} plan` });
  await notice.getByRole("checkbox").check();
  await notice.getByRole("button", { name: "Continue" }).click();
  const code = await plan(page, name).getByRole("textbox", { name: `Your ${name} code` }).inputValue();
  await request.put(`${OUTSIDE_URL}/plans`, { data: { code, says: "approved" } });
  await expect(plan(page, name)).toContainText("Connected · Plus");
}

async function saveKey(page: Page, key: string) {
  await page.goto("/settings/models");
  await page.getByRole("button", { name: "Add OpenAI key", exact: true }).click();
  await page.getByLabel("OpenAI API key").fill(key);
  await page.getByRole("button", { name: "Save key", exact: true }).click();
  await expect(page.getByText(`Ends in ${key.slice(-4)} · Working`)).toBeVisible();
}

const CHOICES = { next: "Use my next plan or key", credits: "Use my credits" };

/** By keyboard, and still chosen after a reload. The picker shows a choice
 *  before it's saved, and a page that leaves then can take the save with it. */
async function choose(page: Page, person: Person, value: keyof typeof CHOICES) {
  const name = CHOICES[value];
  await page.goto("/settings/models");
  await expect(setting(page)).toBeEnabled();
  await setting(page).focus();
  await page.keyboard.press("Enter");
  await choice(page, name).focus();
  await page.keyboard.press("Enter");
  await expect(setting(page)).toHaveText(name);
  await expect(setting(page)).toBeFocused();
  const stored = await elsewhere(person);
  await expect.poll(async () => (await stored.query(api.aiPlans.runOut.setting))?.choice).toBe(value);
  await page.reload();
  await expect(setting(page)).toBeEnabled();
  await expect(setting(page)).toHaveText(name);
}

async function pickPlanModel(page: Page) {
  await page.goto("/");
  await picker(page).click();
  await page.getByRole("group", { name: "Your ChatGPT plan" }).getByRole("button", { name: "GPT-5.5", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(picker(page)).toContainText("ChatGPT plan");
}

/** Lists the one model in the catalog that an OpenAI key answers. */
async function listModel(staff: Awaited<ReturnType<typeof elsewhere>>) {
  const model = { slug: CATALOG_MODEL, displayName: "GPT-5.4", company: "OpenAI", modelName: "GPT-5.4" };
  /* Another test may have listed it first. */
  await staff.action(api.models.create, model).catch(() => {});
  const listed = await staff.query(api.models.listEnabled);
  expect(listed.map(({ slug }) => slug)).toContain(CATALOG_MODEL);
}

test("it asks until told otherwise, then moves to the next one and keeps saying so", async ({
  addPerson, browserName, page, request, signIn,
}) => {
  await listModel(await elsewhere(await addPerson({ seat: "platform-admin" })));
  const person = await signIn();
  await connect(page, request, "ChatGPT");
  await saveKey(page, `good-key-${browserName}`);
  await expect(setting(page)).toHaveText("Ask me");

  await pickPlanModel(page);
  await send(page, overTheLimit());
  await expect(page.getByText("Your ChatGPT plan has reached its limit.")).toBeVisible();
  await expect(fesAiButton(page)).toBeVisible();
  await expect(page.getByText(/ran out, so this/)).toHaveCount(0);

  await choose(page, person, "next");
  await pickPlanModel(page);
  await send(page, overTheLimit());
  const note = page.getByText("Your ChatGPT plan ran out, so this used your OpenAI key.");
  await expect(page.getByText(KEY_ANSWER)).toBeVisible();
  await expect(note).toBeVisible();
  await expect(page.getByText("Your ChatGPT plan has reached its limit.")).toHaveCount(0);
  await expect(picker(page)).toContainText("ChatGPT plan");

  await page.reload();
  await expect(note).toBeVisible();
  await expect(page.getByText(KEY_ANSWER)).toBeVisible();
  await expect(picker(page)).toContainText("ChatGPT plan");
});

test("a key that's out of money hands the reply to a plan", async ({
  addPerson, browserName, page, request, signIn,
}) => {
  await listModel(await elsewhere(await addPerson({ seat: "platform-admin" })));
  const person = await signIn();
  await connect(page, request, "ChatGPT");
  await saveKey(page, `unpaid-key-${browserName}`);
  await choose(page, person, "next");

  await page.goto("/");
  await picker(page).click();
  await page.getByRole("button", { name: /^GPT-5\.4 ?Your key$/ }).click();
  await page.keyboard.press("Escape");
  await send(page, `Why is the walk-in warm? ${crypto.randomUUID()}`);

  await expect(page.getByText(PLAN_ANSWER)).toBeVisible();
  await expect(page.getByText("Your OpenAI key ran out, so this used your ChatGPT plan.")).toBeVisible();
  await expect(picker(page)).toContainText("GPT-5.4");
  await expect(page.getByText(PROVIDER_WORDS)).toHaveCount(0);
});

test("with nothing left, it says which it tried and why that one didn't answer", async ({ page, request, signIn }) => {
  const person = await signIn();
  await connect(page, request, "ChatGPT");
  await connect(page, request, "Grok");
  await choose(page, person, "next");
  await pickPlanModel(page);
  await send(page, overTheLimit());

  await expect(page.getByText("Your ChatGPT plan ran out, so this moved to your Grok plan.")).toBeVisible();
  await expect(page.getByText("Your Grok plan has reached its limit.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Stop generating" })).toBeHidden();
  await expect(fesAiButton(page)).toBeVisible();
});

test("there is nothing to choose with one plan and no credits", async ({ page, request, signIn }) => {
  test.skip(billingOn, "With billing on there are credits to move to.");
  await signIn();
  await connect(page, request, "ChatGPT");
  await expect(plan(page, "ChatGPT")).toContainText("Connected");
  await expect(setting(page)).toHaveCount(0);
});

test("with credits chosen, FES AI answers and says so", async ({ page, request, setReply, signIn }) => {
  test.skip(!billingOn, "Needs the local billing stand-in.");
  const question = overTheLimit();
  const ours = "FES AI answered this one.";
  await setReply({ to: question, steps: [{ text: ours }] });
  const person = await signIn();
  const account = billingAccount(request, billingCustomerId(person));
  await account.set({ plan: "free", balances: { messages: 12 } });
  await connect(page, request, "ChatGPT");
  await choose(page, person, "credits");
  await pickPlanModel(page);
  await send(page, question);

  await expect(page.getByText(ours)).toBeVisible();
  await expect(page.getByText("Your ChatGPT plan ran out, so this used your credits.")).toBeVisible();
  await expect(picker(page)).toContainText("ChatGPT plan");
});
