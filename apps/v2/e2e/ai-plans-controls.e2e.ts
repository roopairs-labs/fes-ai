import type { APIRequestContext, Page } from "@playwright/test";

import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

import { elsewhere } from "./settings/helpers";
import { expect, test } from "./support/fixtures";
import { CATALOG_MODEL } from "./support/model";
import { PLAN_ANSWER, TELL_USAGE } from "./support/plans";
import { OUTSIDE_URL } from "./support/server";

/* What a person controls about their own plans and keys: pausing them, what is
   left of a plan, their order, and whether their workspace allows them. */

test.skip(
  process.env.E2E_AI_PLANS !== "on" || process.env.E2E_OWN_KEYS !== "on",
  "Needs E2E_AI_PLANS=on and E2E_OWN_KEYS=on, so that there is something to control.",
);

const picker = (page: Page) => page.getByRole("button", { name: "Choose model" });
const box = (page: Page) => page.getByPlaceholder("Ask anything");
const plan = (page: Page, name: string) => page.getByRole("group", { name: `${name} plan`, exact: true });
const keyModel = (page: Page) => page.getByRole("button", { name: /^GPT-5\.4 ?Your key$/ });
const planGroups = (page: Page) => page.getByRole("group", { name: /^Your .+ plan$/ });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const grips = (page: Page) => page.getByRole("button", { name: /^Move / });
const membersSwitch = (page: Page) =>
  page.getByRole("switch", { name: "Members can connect their own plans and keys" });

async function connect(page: Page, request: APIRequestContext, name: string) {
  await plan(page, name).getByRole("button", { name: `Connect ${name}` }).click();
  const notice = page.getByRole("dialog", { name: `Connect your ${name} plan` });
  await notice.getByRole("checkbox").check();
  await notice.getByRole("button", { name: "Continue" }).click();
  const code = await plan(page, name).getByRole("textbox", { name: `Your ${name} code` }).inputValue();
  await request.put(`${OUTSIDE_URL}/plans`, { data: { code, says: "approved" } });
  await expect(plan(page, name)).toContainText("Connected · Plus");
}

async function saveKey(page: Page, name: string, key: string) {
  await button(page, `Add ${name} key`).click();
  await page.getByLabel(`${name} API key`).fill(key);
  await button(page, "Save key").click();
  await expect(page.getByText(`Ends in ${key.slice(-4)} · Working`)).toBeVisible();
}

async function openModels(page: Page) {
  await page.goto("/settings/models");
  await expect(plan(page, "ChatGPT")).toBeVisible();
}

async function pickPlanModel(page: Page) {
  await page.goto("/");
  await picker(page).click();
  await page
    .getByRole("group", { name: "Your ChatGPT plan" })
    .getByRole("button", { name: "GPT-5.5", exact: true })
    .click();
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

test("Pause takes a plan's models away and Resume brings them back, by keyboard", async ({ page, request, signIn }) => {
  await signIn();
  await openModels(page);
  await connect(page, request, "ChatGPT");
  await pickPlanModel(page);

  await openModels(page);
  await button(page, "Pause ChatGPT").focus();
  await page.keyboard.press("Enter");
  await expect(plan(page, "ChatGPT")).toContainText("Paused · Plus");
  await expect(plan(page, "ChatGPT").getByRole("status")).toHaveText("ChatGPT is paused.");
  await expect(button(page, "Resume ChatGPT")).toBeFocused();
  /* The saved pick falls back at once, and says why. */
  await expect(page.getByText(/No ChatGPT plan is ready to use/).first()).toBeVisible();

  await page.goto("/");
  await expect(picker(page)).not.toContainText("ChatGPT");
  await picker(page).click();
  await expect(planGroups(page)).toHaveCount(0);

  await openModels(page);
  await button(page, "Resume ChatGPT").focus();
  await page.keyboard.press("Enter");
  await expect(plan(page, "ChatGPT")).toContainText("Connected · Plus");
  await expect(button(page, "Pause ChatGPT")).toBeFocused();
  await page.goto("/");
  await picker(page).click();
  await expect(page.getByRole("group", { name: "Your ChatGPT plan" })).toBeVisible();
});

test("a plan's row says what is left once an answer has said, and not before", async ({ page, request, signIn }) => {
  await signIn();
  await openModels(page);
  await connect(page, request, "ChatGPT");
  await expect(plan(page, "ChatGPT")).not.toContainText("left");
  await pickPlanModel(page);

  await box(page).fill(`Why is the walk-in warm? ${TELL_USAGE} ${crypto.randomUUID()}`);
  await box(page).press("Enter");
  await expect(page.getByText(PLAN_ANSWER)).toBeVisible();

  await openModels(page);
  await expect(plan(page, "ChatGPT")).toContainText("5-hour limit");
  await expect(plan(page, "ChatGPT")).toContainText("60% left · resets");
  await expect(plan(page, "ChatGPT")).toContainText("Weekly limit");
  await expect(plan(page, "ChatGPT")).toContainText("90% left · resets");
});

test("opening Settings > Models asks no provider for anything", async ({ browserName, page, request, signIn }) => {
  await signIn();
  await openModels(page);
  await connect(page, request, "ChatGPT");
  await saveKey(page, "OpenAI", `good-key-${browserName}`);
  await page.waitForLoadState("networkidle");

  /* Everything the page starts from here on. Reading is all it may do. */
  const started: string[] = [];
  page.on("websocket", (socket) =>
    socket.on("framesent", ({ payload }) => {
      const text = String(payload);
      if (/"type":"(Action|Mutation)"/.test(text) && /aiPlans|modelKeys/.test(text)) started.push(text);
    }),
  );
  await openModels(page);
  await expect(page.getByText(/Ends in .{4} · Working/)).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(started).toEqual([]);
});

test("a paused key's model leaves the menu, and the pick says why", async ({ addPerson, browserName, page, signIn }) => {
  await listModel(await elsewhere(await addPerson({ seat: "platform-admin" })));
  await signIn();
  await openModels(page);
  await saveKey(page, "OpenAI", `good-key-${browserName}`);

  await page.goto("/");
  await picker(page).click();
  await keyModel(page).click();
  await page.keyboard.press("Escape");
  await expect(picker(page)).toContainText("GPT-5.4");

  await openModels(page);
  await button(page, "Pause OpenAI key").click();
  await expect(page.getByText(`Ends in ${browserName.slice(-4)} · Paused`)).toBeVisible();
  await expect(page.getByText("Your OpenAI key is paused, so you're on").first()).toBeVisible();

  await page.goto("/");
  await expect(picker(page)).not.toContainText("GPT-5.4");
  await picker(page).click();
  await expect(page.getByText("Free tier.")).toBeVisible();
  await expect(keyModel(page)).toHaveCount(0);

  await openModels(page);
  await button(page, "Resume OpenAI key").click();
  await page.goto("/");
  await picker(page).click();
  await expect(keyModel(page)).toBeVisible();
});

test("plans and keys are put in order by keyboard and by dragging", async ({ browserName, page, request, signIn }) => {
  await signIn();
  await openModels(page);
  await connect(page, request, "ChatGPT");
  await expect(grips(page)).toHaveCount(0);
  await connect(page, request, "Grok");
  await saveKey(page, "OpenAI", `good-key-${browserName}`);
  const names = () => grips(page).evaluateAll((all) => all.map((grip) => grip.getAttribute("aria-label")));
  await expect.poll(names).toEqual(["Move ChatGPT plan, 1 of 3", "Move Grok plan, 2 of 3", "Move OpenAI key, 3 of 3"]);

  await button(page, "Move ChatGPT plan, 1 of 3").focus();
  await page.keyboard.press("ArrowDown");
  await expect(button(page, "Move ChatGPT plan, 2 of 3")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(button(page, "Move ChatGPT plan, 3 of 3")).toBeFocused();
  await expect(page.getByRole("status").filter({ hasText: "ChatGPT plan is now 3 of 3." })).toHaveCount(1);
  await page.keyboard.press("ArrowUp");
  await expect(button(page, "Move ChatGPT plan, 2 of 3")).toBeFocused();
  await page.reload();
  await expect.poll(names).toEqual(["Move Grok plan, 1 of 3", "Move ChatGPT plan, 2 of 3", "Move OpenAI key, 3 of 3"]);

  await page.goto("/");
  await picker(page).click();
  await expect(planGroups(page)).toHaveCount(2);
  await expect(planGroups(page).first()).toHaveAccessibleName("Your Grok plan");

  await openModels(page);
  const grip = button(page, "Move OpenAI key, 3 of 3");
  await grip.scrollIntoViewIfNeeded();
  const from = (await grip.boundingBox())!;
  const to = (await button(page, "Move Grok plan, 1 of 3").boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  /* At a hand's pace: the list goes by how fast and which way the row moves. */
  for (let step = 1; step <= 20; step += 1) {
    await page.mouse.move(from.x + from.width / 2, from.y + ((to.y - from.y) * step) / 20);
    await page.waitForTimeout(30);
  }
  await page.mouse.up();
  await expect.poll(names).toEqual(["Move OpenAI key, 1 of 3", "Move Grok plan, 2 of 3", "Move ChatGPT plan, 3 of 3"]);
  await page.reload();
  await expect.poll(names).toEqual(["Move OpenAI key, 1 of 3", "Move Grok plan, 2 of 3", "Move ChatGPT plan, 3 of 3"]);
});

test("a member whose workspace turns it off can only take things away, and loses nothing", async ({
  addPerson, browserName, page, request, signIn,
}) => {
  const owner = await addPerson();
  await signIn({ seat: "member", workspaceId: owner.workspaceId! });
  await openModels(page);
  await connect(page, request, "ChatGPT");
  await saveKey(page, "OpenAI", `good-key-${browserName}`);
  const allow = async (allowed: boolean) =>
    (await elsewhere(owner)).mutation(api.membership.workspaceSettings.setOwnConnections, {
      expectedWorkspaceId: owner.workspaceId as Id<"workspaces">,
      allowed,
    });

  await allow(false);
  await expect(plan(page, "ChatGPT")).toContainText("Connected, but not in use");
  await expect(page.getByText("Your workspace turned off using your own plans. Nothing was deleted.")).toBeVisible();
  await expect(page.getByText(`Ends in ${browserName.slice(-4)} · Not in use`)).toBeVisible();
  await expect(page.getByRole("button", { name: /^(Connect|Add|Replace|Pause|Resume) / })).toHaveCount(0);
  await expect(button(page, "Disconnect ChatGPT")).toBeVisible();
  await expect(button(page, "Remove OpenAI key")).toBeVisible();
  await page.goto("/");
  await picker(page).click();
  await expect(planGroups(page)).toHaveCount(0);

  await allow(true);
  await openModels(page);
  await expect(plan(page, "ChatGPT")).toContainText("Connected · Plus");
  await expect(page.getByText(`Ends in ${browserName.slice(-4)} · Working`)).toBeVisible();
});

test("an owner switches it off and on by keyboard, and a member never sees the switch", async ({ page, signIn }) => {
  const owner = await signIn();
  await page.goto("/settings/workspace");
  await expect(membersSwitch(page)).toHaveAttribute("aria-checked", "true");
  await membersSwitch(page).focus();
  await page.keyboard.press("Space");
  await expect(membersSwitch(page)).toHaveAttribute("aria-checked", "false");
  await page.reload();
  await expect(membersSwitch(page)).toHaveAttribute("aria-checked", "false");
  /* The owner's own are never held back. */
  await openModels(page);
  await expect(button(page, "Connect ChatGPT")).toBeVisible();

  await signIn({ seat: "member", workspaceId: owner.workspaceId! });
  await page.goto("/settings/workspace");
  await expect(page.getByRole("heading", { level: 1, name: "Preferences" })).toBeVisible();
  await expect(membersSwitch(page)).toHaveCount(0);
});
