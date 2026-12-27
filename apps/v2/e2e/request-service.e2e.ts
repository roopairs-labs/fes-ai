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

type Asked = { ask: string; lookup: { tool: string; input: Record<string, string> }; answer: string; company: string };

const NEARBY: Asked = {
  ask: "Who repairs coolers near 94539?",
  lookup: { tool: "search_companies", input: { zip: "94539" } },
  answer: "Cal West is the closest.",
  company: "Cal West Service Inc",
};
const ONE_COMPANY: Asked = {
  ask: "What do you know about United Service Technologies?",
  lookup: { tool: "get_company", input: { slug: "united-service-technologies-inc" } },
  answer: "They repair cooking equipment.",
  company: "United Service Technologies, Inc",
};

const test = base.extend<{
  /** Asks about companies in a new chat and gives back one company's card. */
  cardIn: (chat: "saved" | "incognito", about?: Asked) => Promise<Card>;
}>({
  cardIn: async ({ page, setReply, signIn }, provide, { project, title }) => {
    await provide(async (chat, { ask, lookup, answer, company } = NEARBY) => {
      const question = `${ask} ${title} ${project.name}`;
      await setReply({ to: question, title: "Walk-in cooler repair", steps: [lookup, { text: answer }] });
      await signIn();
      const connection = await holdableConnection(page);
      await page.goto("/");
      if (chat === "incognito") await page.getByRole("button", { name: "Go incognito" }).click();
      const box = page.getByPlaceholder(chat === "incognito" ? "Ask incognito" : "Ask anything");
      await box.fill(question);
      await box.press("Enter");
      await expect(page.getByText(answer)).toBeVisible();
      const dialog = page.getByRole("dialog", { name: "Request service" });
      return {
        open: page.getByRole("button", { name: `Request service from ${company}` }),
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
  await dialog.getByLabel("Service ZIP").fill("94539");
  await dialog.getByLabel("Contact name").fill("Dana Ortiz");
  await dialog.getByLabel("Contact phone").fill("415-555-0199");
}

test("a company opened from a search has that search's brand and ZIP in its profile's form", async ({ page, setReply, cardIn }, { project }) => {
  const { dialog, problem } = await cardIn("saved", {
    ...NEARBY,
    ask: "Who repairs Hobart dishwashers near 94539?",
    lookup: { tool: "nearby", input: { equipmentBrand: "Hobart", zip: "94539" } },
  });
  const inLists = page.getByRole("button", { name: `Open profile for ${ONE_COMPANY.company}` });
  const open = page.getByRole("tabpanel").getByRole("button", { name: `Request service from ${ONE_COMPANY.company}` });
  const shows = async (brand: string, zip: string, typed: string) => {
    await open.click();
    await expect(dialog.getByLabel("Brand")).toHaveValue(brand);
    await expect(dialog.getByLabel("Service ZIP")).toHaveValue(zip);
    await expect(problem).toHaveValue(typed);
  };
  await inLists.click();
  await shows("Hobart", "94539", "");
  await problem.fill("Leaks at the door");
  await page.keyboard.press("Escape");

  const next = `And True freezers near 94110? ${project.name}`;
  await setReply({ to: next, steps: [{ tool: "nearby", input: { equipmentBrand: "True", zip: "94110" } }, { text: "The same two." }] });
  await page.getByPlaceholder("Ask anything").fill(next);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await expect(page.getByText("The same two.")).toBeVisible();
  await inLists.last().click();
  await shows("True", "94110", "");
  await page.keyboard.press("Escape");
  await inLists.first().click();
  await shows("Hobart", "94539", "Leaks at the door");
});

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

test("the card for one company opens the form from its button, and the profile from anywhere else", async ({
  page,
  cardIn,
}) => {
  const { open, dialog } = await cardIn("saved", ONE_COMPANY);
  const profile = page.getByRole("button", { name: "Close profile" });
  await open.click();
  await expect(dialog.getByText(ONE_COMPANY.company, { exact: true })).toBeVisible();
  await expect(profile).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // The name's button covers the whole card, so these words can only be clicked through it.
  await page.getByText(/^Service Companies · Lathrop, CA/).click({ force: true });
  await expect(profile).toBeVisible();
});

test.describe("on a phone", () => {
  // The profile covers the whole screen there, so the form has to open in front of it.
  test.use({ viewport: { width: 390, height: 844 } });

  test("a company's profile opens the form, and remembers the request", async ({ page, cardIn }) => {
    const card = await cardIn("saved", ONE_COMPANY);
    const { dialog } = card;
    await page.getByRole("button", { name: ONE_COMPANY.company, exact: true }).click();
    const open = page.getByRole("tabpanel").getByRole("button", { name: `Request service from ${ONE_COMPANY.company}` });
    await open.click();
    await fillIn(card, "Warm since this morning");
    await dialog.getByRole("button", { name: "Submit request" }).click();
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog).toBeHidden();

    await open.click();
    await expect(dialog.getByText("Request recorded for your team.")).toBeVisible();
  });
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
