import type { Page } from "@playwright/test";
import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

import { elsewhere } from "./settings/helpers";
import { interceptConvex } from "./support/convex-traffic";
import { expect, test } from "./support/fixtures";
import type { Person } from "./support/people";

/* Making and changing agents. What someone wrote in the form is only lost when
   they say so: not by closing it, going Back, a refused save or another tab. */

const RECIPE = {
  instructions: "Help the closing team.",
  tools: { builtin: [], integrations: [] },
  skills: [],
  permissions: { mode: "read_only" as const },
  trigger: { kind: "chat" as const },
};
const WALK_IN = "Start with the walk-in.";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const instructions = (page: Page) => page.getByRole("textbox", { name: "Goal and instructions" });
const windows = (page: Page) => page.getByRole("dialog");
const question = (page: Page) => page.getByRole("dialog", { name: "Discard your changes?" });

/** Gives them agents with these names, and returns their account. */
async function withAgents(person: Person, ...names: string[]) {
  const account = await elsewhere(person);
  for (const name of names) await account.mutation(api.agents.createAgent, { ...RECIPE, name });
  return account;
}

test("closing a changed form asks first, and staying keeps what was written", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/agents");
  await button(page, "New agent").click();
  await instructions(page).fill(WALK_IN);

  await page.keyboard.press("Escape");
  await question(page).getByRole("button", { name: "Cancel" }).click();
  await expect(question(page)).toBeHidden();
  await expect(instructions(page)).toHaveValue(WALK_IN);

  await page.keyboard.press("Escape");
  await question(page).getByRole("button", { name: "Discard" }).click();
  await expect(windows(page)).toHaveCount(0);

  // The next form starts empty. Nothing is in it, so closing it asks nothing.
  await button(page, "New agent").click();
  await expect(instructions(page)).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(windows(page)).toHaveCount(0);
});

test("instructions that are too long are refused in the form, with all of them still there", async ({ page, signIn }) => {
  const tooLong = `${"x".repeat(20_000)} Never open the gas valve.`;
  await signIn();
  await page.goto("/agents");
  await button(page, "New agent").click();
  await page.getByRole("textbox", { name: "Name" }).fill("Night Crew");
  await instructions(page).fill(tooLong);
  await button(page, "Create agent").click();
  await expect(windows(page).getByRole("alert")).toContainText("20,000");
  await expect(instructions(page)).toHaveValue(tooLong);
});

test("saving an older copy doesn't undo an edit from another tab", async ({ page, signIn }) => {
  const account = await withAgents(await signIn(), "Night Crew");
  await page.goto("/agents");
  await button(page, "Edit Night Crew").click();
  await expect(instructions(page)).toHaveValue(RECIPE.instructions);

  const saved = async () => (await account.query(api.agents.listAgents, {})).mine;
  const [agent] = await saved();
  const id = agent!.key as Id<"agents">;
  await account.mutation(api.agents.updateAgent, { ...RECIPE, id, name: "Night Crew", instructions: WALK_IN });

  await page.getByRole("textbox", { name: "Name" }).fill("Closing Crew");
  await button(page, "Save").click();
  await expect(windows(page).getByRole("alert")).toHaveText(
    "This agent changed since you opened it. Open it again to see the latest.",
  );
  expect(await saved()).toMatchObject([{ name: "Night Crew", instructions: WALK_IN }]);
});

test("a save that takes long doesn't close the form opened after it", async ({ page, signIn }) => {
  const account = await withAgents(await signIn(), "Night Crew", "Day Crew");
  const convex = await interceptConvex(page);
  convex.hold(api.agents.updateAgent);
  await page.goto("/agents");
  await button(page, "Edit Night Crew").click();
  await button(page, "Save").click();
  await page.keyboard.press("Escape");
  await expect(windows(page)).toHaveCount(0);

  await button(page, "Edit Day Crew").click();
  await instructions(page).fill(WALK_IN);
  convex.release(api.agents.updateAgent);
  await expect(page.getByText("Agent saved.")).toBeVisible();
  await button(page, "Save").click();
  await expect(windows(page)).toHaveCount(0);
  const { mine } = await account.query(api.agents.listAgents, {});
  expect(mine.find((agent) => agent.name === "Day Crew")?.instructions).toBe(WALK_IN);
});

test("with 20 agents, New agent says to delete one first", async ({ page, signIn }) => {
  await withAgents(await signIn(), ...Array.from({ length: 20 }, (_, index) => `Crew ${index + 1}`));
  await page.goto("/agents");
  await expect(button(page, "Edit Crew 20")).toBeVisible();
  await button(page, "New agent").click();
  await expect(page.getByText("You can have up to 20 agents. Delete one first.")).toBeVisible();
  await expect(windows(page)).toHaveCount(0);
});

test("the form and the delete question keep their words and size while they close", async ({ page, signIn }) => {
  await withAgents(await signIn(), "Night Crew");
  await page.goto("/agents");
  for (const [open, title] of [
    ["Edit Night Crew", "Edit Night Crew"],
    ["Delete Night Crew", "Delete Night Crew?"],
  ] as const) {
    await button(page, open).click();
    const opened = page.getByRole("dialog", { name: title });
    await expect(opened).toBeVisible();
    /* Looks once a frame until the window is gone. */
    const looks = await opened.evaluateHandle((node: HTMLElement) => {
      const seen = new Set<string>();
      const look = () => {
        if (!node.isConnected) return;
        seen.add(`${node.querySelector("h2")?.textContent} ${node.offsetHeight}px`);
        requestAnimationFrame(look);
      };
      look();
      return seen;
    });
    await page.keyboard.press("Escape");
    await expect(windows(page)).toHaveCount(0);
    const seen = await looks.evaluate((set) => [...set]);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain(title);
  }
});

test("the next person on this browser doesn't get the last person's agent", async ({ page, signIn }) => {
  await signIn({ firstName: "Ann" });
  await page.goto("/");
  await button(page, "Choose an agent").click();
  await page.getByRole("menuitem", { name: /^Equipment Help/ }).click();
  await expect(page.getByRole("button", { name: /^Agent: Equipment Help/ })).toBeVisible();

  // Clerk changes who is here without loading the page again.
  await signIn({ firstName: "Ben" });
  await page.evaluate(() => (window as unknown as { Clerk: { load(): Promise<void> } }).Clerk.load());
  await expect(button(page, "Choose an agent")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Agent: / })).toHaveCount(0);
});

test.describe("Back on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  const openAgents = async (page: Page) => {
    await button(page, "Choose an agent").click();
    await page.getByRole("menuitem", { name: "Manage agents" }).click();
    await expect(button(page, "New agent")).toBeVisible();
  };

  test("puts the form away, and Agents brings it back as it was", async ({ page, signIn }) => {
    await signIn();
    await page.goto("/");
    await openAgents(page);
    await button(page, "New agent").click();
    await instructions(page).fill(WALK_IN);
    await page.goBack();
    await expect(windows(page)).toHaveCount(0);
    await expect(page.getByPlaceholder("Ask anything")).toBeVisible();

    await button(page, "Choose an agent").click();
    await page.getByRole("menuitem", { name: "Manage agents" }).click();
    await expect(instructions(page)).toHaveValue(WALK_IN);
  });

  test("takes back a delete that wasn't confirmed", async ({ page, signIn }) => {
    const account = await withAgents(await signIn(), "Night Crew");
    await page.goto("/");
    await openAgents(page);
    await button(page, "Delete Night Crew").click();
    await expect(windows(page)).toBeVisible();
    await page.goBack();
    await expect(windows(page)).toHaveCount(0);
    await openAgents(page);
    await expect(windows(page)).toHaveCount(0);
    expect((await account.query(api.agents.listAgents, {})).mine).toHaveLength(1);
  });
});
