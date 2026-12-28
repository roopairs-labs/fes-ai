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

test("View team requests keeps an incognito chat, and the message being written in it", async ({ page, cardIn }) => {
  const card = await cardIn("incognito");
  const { open, dialog } = card;
  const message = page.getByPlaceholder("Ask incognito");
  await message.fill("Who repairs ice machines?");
  await open.click();
  await fillIn(card, "Warm since this morning");
  await dialog.getByRole("button", { name: "Submit request" }).click();

  // After a release, a page that Next has to ask for is loaded from scratch.
  await page.route(/[?&]_rsc=/, (route) => route.abort());
  await dialog.getByRole("link", { name: "View team requests" }).click();
  await expect(page.getByRole("button", { name: /^Walk-in cooler.*Cal West Service Inc/ })).toBeVisible();
  await expect(dialog).toBeHidden();
  await page.goBack();
  await expect(page.getByText(NEARBY.answer)).toBeVisible();
  await expect(message).toHaveValue("Who repairs ice machines?");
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

test("a company's row and its profile share one form, and one receipt", async ({ page, cardIn }) => {
  const card = await cardIn("saved", { ...ONE_COMPANY, lookup: { tool: "nearby", input: { zip: "94539" } } });
  const { open: inRow, dialog, problem } = card;
  const inProfile = page.getByRole("tabpanel").getByRole("button", { name: `Request service from ${ONE_COMPANY.company}` });
  await inRow.first().click();
  await fillIn(card, "Warm since this morning");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: `Open profile for ${ONE_COMPANY.company}` }).first().click();
  await inProfile.click();
  await expect(problem).toHaveValue("Warm since this morning");
  await dialog.getByRole("button", { name: "Submit request" }).click();
  await dialog.getByRole("button", { name: "Done" }).click();
  await page.getByRole("button", { name: "Close profile" }).click();

  await inRow.first().click();
  await expect(dialog.getByText("Request recorded for your team.")).toBeVisible();
});

test("a search that comes in while the form is open leaves the form alone", async ({ page, setReply, cardIn }, { project }) => {
  const { problem } = await cardIn("saved", ONE_COMPANY);
  await page.getByRole("button", { name: ONE_COMPANY.company, exact: true }).click();
  await page.getByRole("tabpanel").getByRole("button", { name: `Request service from ${ONE_COMPANY.company}` }).click();
  await problem.fill("Warm since this morning");

  // On a wide screen a new search opens its map in the side panel. A second tab can ask while this one has the form open.
  const question = `${NEARBY.ask} Asked in a second tab, ${project.name}`;
  await setReply({ to: question, steps: [{ tool: "nearby", input: { zip: "94539" } }, { text: NEARBY.answer }] });
  const secondTab = await page.context().newPage();
  await secondTab.goto(page.url());
  // Until the chat has loaded, Enter sends nothing.
  await expect(secondTab.getByText(ONE_COMPANY.answer)).toBeVisible();
  await secondTab.getByPlaceholder("Ask anything").fill(question);
  await secondTab.getByPlaceholder("Ask anything").press("Enter");
  await expect(page.getByText(NEARBY.answer)).toBeVisible();
  await expect(problem).toHaveValue("Warm since this morning");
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
    await dialog.getByRole("button", { name: "Submit request" }).press("Enter");
    // Pressed while it saves, Tab must not get to the profile behind.
    for (let presses = 0; presses < 3; presses += 1) await page.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name: "Done" })).toBeVisible();
    await expect(dialog.locator(":focus")).toBeVisible();
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog).toBeHidden();

    await open.click();
    await expect(dialog.getByText("Request recorded for your team.")).toBeVisible();
  });

  test("a form opened while the map is still sliding away can be filled in", async ({ page, cardIn }) => {
    const { problem } = await cardIn("saved", { ...NEARBY, lookup: { tool: "nearby", input: { zip: "94539" } } });
    await page.getByRole("listitem").getByRole("button", { name: /United Service Technologies/ }).first().click();
    const openProfile = page.getByRole("dialog").getByRole("button", { name: `Open profile for ${ONE_COMPANY.company}` });
    const open = page.getByRole("tabpanel").getByRole("button", { name: `Request service from ${ONE_COMPANY.company}` });
    await openProfile.click();
    await expect(open).toBeVisible();

    // The second time the profile is there at once, so the form can open before the map has gone.
    await page.getByRole("button", { name: "Back to map" }).click();
    await openProfile.click();
    await open.dispatchEvent("click");
    await expect(page.getByLabel("Close map")).toHaveCount(0);
    await problem.click();
    await page.keyboard.type("Warm since this morning");
    await expect(problem).toHaveValue("Warm since this morning");
  });

  test("View team requests leaves the profile behind, in an incognito chat too", async ({ page, cardIn }) => {
    const card = await cardIn("incognito", ONE_COMPANY);
    const { dialog } = card;
    await page.getByRole("button", { name: ONE_COMPANY.company, exact: true }).click();
    await page.getByRole("tabpanel").getByRole("button", { name: `Request service from ${ONE_COMPANY.company}` }).click();
    await fillIn(card, "Warm since this morning");
    await dialog.getByRole("button", { name: "Submit request" }).click();
    await dialog.getByRole("link", { name: "View team requests" }).click();
    // This click fails while the profile covers the request.
    await page.getByRole("button", { name: /^Walk-in cooler.*United Service Technologies, Inc/ }).click();
    await expect(page.getByRole("dialog").getByText("Warm since this morning")).toBeVisible();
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

  test("closing a receipt gives the focus back to the button", async ({ page, cardIn }) => {
    const card = await cardIn("saved", ONE_COMPANY);
    const { dialog, connection } = card;
    const company = page.getByRole("button", { name: ONE_COMPANY.company, exact: true });
    const open = page.getByRole("tabpanel").getByRole("button", { name: `Request service from ${ONE_COMPANY.company}` });
    await company.click();
    await open.click();
    await fillIn(card, "Warm since this morning");
    connection.hold("received");
    await dialog.getByRole("button", { name: "Submit request" }).click();
    await expect(dialog.getByRole("form")).toBeFocused();
    await dialog.getByRole("button", { name: "Close" }).click();
    await page.getByRole("button", { name: "Close profile" }).click();
    connection.release();
    await expect(page.getByText("Request recorded for your team.")).toBeVisible();

    // Opened again, the dialog starts on the receipt.
    await company.click();
    await open.press("Enter");
    await expect(dialog.getByRole("button", { name: "Done" })).toBeVisible();
    await expect(dialog.locator(":focus")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(open).toBeFocused();
  });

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
