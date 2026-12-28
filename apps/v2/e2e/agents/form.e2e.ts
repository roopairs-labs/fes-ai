import type { Page, WebSocketRoute } from "@playwright/test";
import { api } from "@whirl/backend/convex/_generated/api";

import { elsewhere } from "../settings/helpers";
import { expect, test } from "../support/fixtures";

/* The window for making or changing an agent: what it says, and where it stays. */

const SIZES = {
  desktop: { viewport: { width: 1280, height: 800 } },
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
};
const RECIPE = {
  instructions: "Help the closing team.",
  tools: { builtin: [], integrations: [] },
  skills: [],
  permissions: { mode: "read_only" as const },
  trigger: { kind: "chat" as const },
};
const TEXT = "Start with the walk-in, then the fryers.";

const windows = (page: Page) => page.getByRole("dialog");
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const instructions = (page: Page) => windows(page).getByPlaceholder(/^e\.g\. Help our kitchen/);

/** To Agents from the message box, so that Back leads home. */
async function openAgents(page: Page) {
  await button(page, "Choose an agent").click();
  await page.getByRole("menuitem", { name: "Manage agents" }).click();
  await expect(page).toHaveURL("/agents");
}

/** Keeps what the server says from reaching the page while it's on hold. */
async function holdAnswers(page: Page) {
  let held: (() => void)[] | null = null;
  await page.routeWebSocket(/\/api\/[^/]+\/sync$/, (socket) => {
    const convex = socket.connectToServer();
    socket.onMessage((message) => convex.send(message));
    convex.onMessage((message) => {
      if (held) held.push(() => socket.send(message));
      else socket.send(message);
    });
  });
  return {
    hold: () => void (held = []),
    release() {
      const answers = held ?? [];
      held = null;
      for (const send of answers) send();
    },
  };
}

/** Leaves the person's list of agents out of what the server says, until `arrive`. */
async function holdAgents(page: Page) {
  let holding = true;
  let left = 0;
  let connection: WebSocketRoute | undefined;
  await page.routeWebSocket(/\/api\/[^/]+\/sync$/, (socket) => {
    const convex = socket.connectToServer();
    const lists = new Set<number>();
    connection = socket;
    socket.onMessage((message) => {
      for (const change of JSON.parse(String(message)).modifications ?? []) {
        if (change.udfPath === "agents:listAgents") lists.add(change.queryId);
      }
      convex.send(message);
    });
    convex.onMessage((message) => {
      const answer = JSON.parse(String(message));
      if (!holding || answer.type !== "Transition") return socket.send(message);
      const modifications = answer.modifications.filter((change: { queryId: number }) => !lists.has(change.queryId));
      left += answer.modifications.length - modifications.length;
      socket.send(JSON.stringify({ ...answer, modifications }));
    });
  });
  return {
    held: () => left > 0,
    /** A new connection asks again, and this time the answer gets through. */
    async arrive() {
      holding = false;
      await connection?.close({ code: 4000, reason: "Ask again" });
    },
  };
}

for (const [size, device] of Object.entries(SIZES)) {
  test.describe(size, () => {
    test.use(device);

    test("instructions that are too long stay whole, and saving says what the limit is", async ({ page, signIn }) => {
      const tooLong = `${"Check the seals. ".repeat(1_250)}Never open the gas valve.`;
      await signIn();
      await page.goto("/agents");
      await button(page, "New agent").click();
      await windows(page).getByPlaceholder("Walk-in Cooler Helper").fill("Night Crew");
      await instructions(page).focus();
      await page.evaluate((text) => document.execCommand("insertText", false, text), tooLong);
      await expect(instructions(page)).toHaveValue(tooLong);

      await button(page, "Create agent").click();
      const refusal = page.getByText("Keep the instructions under 20,000 characters.");
      await expect(refusal).toBeInViewport({ ratio: 1 });
      await refusal.click({ trial: true });
      await expect(instructions(page)).toHaveValue(tooLong);
    });

    test("with 20 agents, New agent and Copy say to delete one before anything is written", async ({ page, signIn }) => {
      const account = await elsewhere(await signIn());
      for (let crew = 1; crew <= 20; crew++) {
        await account.mutation(api.agents.createAgent, { ...RECIPE, name: `Crew ${crew}` });
      }
      await page.goto("/agents");
      await expect(button(page, "Edit Crew 20")).toBeVisible();
      const limit = page.getByText("You can have up to 20 agents. Delete one first.");
      await button(page, "New agent").click();
      await expect(limit).toHaveCount(1);
      await page.getByRole("button", { name: "Copy and edit" }).first().click();
      await expect(limit).toHaveCount(2);
      await expect(windows(page)).toHaveCount(0);

      await button(page, "Edit Crew 20").click();
      await expect(instructions(page)).toHaveValue(RECIPE.instructions);
    });

    test("New agent waits until it's known how many there are", async ({ page, signIn }) => {
      const account = await elsewhere(await signIn());
      for (let crew = 1; crew <= 20; crew++) {
        await account.mutation(api.agents.createAgent, { ...RECIPE, name: `Crew ${crew}` });
      }
      const agents = await holdAgents(page);
      await page.goto("/agents");
      await expect.poll(agents.held).toBe(true);
      await expect(button(page, "New agent")).toBeDisabled();

      await agents.arrive();
      await expect(button(page, "Edit Crew 20")).toBeVisible();
      await button(page, "New agent").click();
      await expect(page.getByText("You can have up to 20 agents. Delete one first.")).toBeVisible();
      await expect(windows(page)).toHaveCount(0);
    });

    test("a skill the agent has isn't called missing while the list loads", async ({ page, signIn }) => {
      const account = await elsewhere(await signIn());
      await account.mutation(api.customSkills.addSkill, { name: "Quote format", instructions: "Put the total first." });
      await account.mutation(api.agents.createAgent, { ...RECIPE, name: "Night Crew", skills: ["Quote format"] });
      const answers = await holdAnswers(page);
      await page.goto("/agents");
      await expect(button(page, "Edit Night Crew")).toBeVisible();

      answers.hold();
      await button(page, "Edit Night Crew").click();
      const skills = windows(page).getByRole("group", { name: "Skills" }).getByRole("button");
      await expect(skills).toHaveText(["Quote format"]);
      await button(page, "Cancel").click();
      await expect(windows(page)).toHaveCount(0);
      await button(page, "New agent").click();
      await expect(instructions(page)).toBeVisible();
      await expect(windows(page).getByText("No skills installed yet.")).toHaveCount(0);

      answers.release();
      await expect(skills).toHaveText(["Quote format"]);
    });

    test("Back puts the form away with its page, and Agents brings it back as it was", async ({ page, signIn }) => {
      await signIn();
      await page.goto("/");
      await openAgents(page);
      await button(page, "New agent").click();
      await instructions(page).fill(TEXT);

      await page.goBack();
      await expect(page).toHaveURL("/");
      await expect(windows(page)).toHaveCount(0);
      await page.getByPlaceholder("Ask anything").fill("Who repairs walk-in coolers?");

      await openAgents(page);
      await expect(instructions(page)).toHaveValue(TEXT);
      await button(page, "Cancel").click();
      await expect(windows(page)).toHaveCount(0);
      await button(page, "New agent").click();
      await expect(instructions(page)).toHaveValue("");
    });

    test("Back takes back a delete that wasn't confirmed", async ({ page, signIn }) => {
      const account = await elsewhere(await signIn());
      await account.mutation(api.agents.createAgent, { ...RECIPE, name: "Night Crew" });
      await page.goto("/");
      await openAgents(page);
      await button(page, "Delete Night Crew").click();
      await expect(windows(page)).toBeVisible();

      await page.goBack();
      await expect(windows(page)).toHaveCount(0);
      await openAgents(page);
      await expect(button(page, "Edit Night Crew")).toBeVisible();
      await expect(windows(page)).toHaveCount(0);
      expect((await account.query(api.agents.listAgents, {})).mine).toHaveLength(1);
    });
  });
}
