import type { Locator, Page } from "@playwright/test";

import { expect, test as base } from "./support/fixtures";

type Way = "sent" | "received";

/** Holds messages on the page's live connection, as a dropped network does. */
async function holdableConnection(page: Page) {
  const held: (() => void)[] = [];
  let holding: Way | null = null;
  await page.routeWebSocket(/\/api\/[^/]+\/sync$/, (socket) => {
    const server = socket.connectToServer();
    const pass = (way: Way, deliver: () => void) => {
      if (holding === way) held.push(deliver);
      else deliver();
    };
    socket.onMessage((message) => pass("sent", () => server.send(message)));
    server.onMessage((message) => pass("received", () => socket.send(message)));
  });
  return {
    hold: (way: Way) => {
      holding = way;
    },
    release: () => {
      holding = null;
      for (const deliver of held.splice(0)) deliver();
    },
  };
}

type Card = {
  open: Locator;
  dialog: Locator;
  problem: Locator;
  connection: Awaited<ReturnType<typeof holdableConnection>>;
};

const test = base.extend<{
  /** Asks for companies in a new chat and gives back one company's card. */
  cardIn: (chat: "saved" | "incognito") => Promise<Card>;
}>({
  cardIn: async ({ page, setReply, signIn }, provide, { project, title }) => {
    await provide(async (chat) => {
      const question = `Who repairs coolers near 94539? ${title} ${project.name}`;
      const answer = "Cal West is the closest.";
      await setReply({
        to: question,
        title: "Walk-in cooler repair",
        steps: [{ tool: "search_companies", input: { zip: "94539" } }, { text: answer }],
      });
      await signIn();
      const connection = await holdableConnection(page);
      await page.goto("/");
      if (chat === "incognito") await page.getByRole("button", { name: "Go incognito" }).click();
      const box = page.getByPlaceholder(chat === "incognito" ? "Ask incognito" : "Ask anything");
      await box.fill(question);
      await box.press("Enter");
      await expect(page.getByText(answer)).toBeVisible();
      const dialog = page.getByRole("dialog");
      return {
        open: page.getByRole("button", { name: "Request service from Cal West Service Inc" }),
        dialog,
        problem: dialog.getByLabel("What's wrong?"),
        connection,
      };
    });
  },
});

async function fillIn({ dialog, problem }: Card, words: string) {
  await dialog.getByLabel("Equipment").fill("Walk-in cooler");
  await problem.fill(words);
  await dialog.getByText("Today", { exact: true }).click();
  await dialog.getByLabel("Contact name").fill("Dana Ortiz");
  await dialog.getByLabel("Contact phone").fill("415-555-0199");
}

test("closing the form keeps what was typed, until Cancel", async ({ page, cardIn }) => {
  const card = await cardIn("saved");
  const { open, dialog, problem } = card;
  await open.click();
  await fillIn(card, "Warm since this morning");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  await open.click();
  await expect(problem).toHaveValue("Warm since this morning");
  await expect(dialog.getByRole("radio", { name: "Today" })).toBeChecked();
  await expect(dialog.getByLabel("Contact phone")).toHaveValue("415-555-0199");
  await problem.fill("Warm, and now it leaks");
  await page.mouse.click(5, 5);
  await expect(dialog).toBeHidden();

  await open.click();
  await expect(problem).toHaveValue("Warm, and now it leaks");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();

  await open.click();
  await expect(problem).toHaveValue("");
});

test.describe("when the connection drops", () => {
  // Each stall has to outlast the five seconds before the form offers a way out.
  test.describe.configure({ timeout: 90_000 });

  for (const { chat, way } of [
    { chat: "saved", way: "sent" },
    { chat: "incognito", way: "received" },
  ] as const) {
    test(`a request in ${chat === "saved" ? "a saved" : "an incognito"} chat can be closed, picked up again, and is recorded once`, async ({
      page,
      cardIn,
    }) => {
      const card = await cardIn(chat);
      const { open, dialog, connection } = card;
      await open.click();
      await fillIn(card, "Warm since this morning");
      connection.hold(way);
      await dialog.getByRole("button", { name: "Submit request" }).click();
      await dialog.getByRole("button", { name: "Close" }).click();
      await expect(dialog).toBeHidden();

      await open.click();
      await expect(dialog.getByText("Still saving.")).toBeVisible();
      connection.release();
      await expect(dialog.getByText("Request recorded for your team.")).toBeVisible();

      await page.goto("/requests");
      await expect(page.getByRole("button", { name: /Cal West Service Inc/ })).toHaveCount(1);
    });
  }

  test("a second job keeps its form", async ({ page, cardIn }) => {
    const card = await cardIn("saved");
    const { open, dialog, problem, connection } = card;
    await open.click();
    await fillIn(card, "Warm since this morning");
    connection.hold("received");
    await dialog.getByRole("button", { name: "Submit request" }).click();
    await dialog.getByRole("button", { name: "Close" }).click();
    connection.release();
    await expect(page.getByText("Request recorded for your team.")).toBeVisible();

    connection.hold("received");
    await open.click();
    await dialog.getByRole("button", { name: "Start another job" }).click();
    await fillIn(card, "The freezer next to it is warm too");
    await dialog.getByRole("button", { name: "Submit request" }).click();
    await expect(dialog.getByText("Still saving.")).toBeVisible();
    await expect(problem).toHaveValue("The freezer next to it is warm too");
    connection.release();
    await expect(dialog.getByText("Request recorded for your team.")).toBeVisible();

    await page.goto("/requests");
    await expect(page.getByRole("button", { name: /Cal West Service Inc/ })).toHaveCount(2);
  });
});
