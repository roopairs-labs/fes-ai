import type { Page } from "@playwright/test";

import { expect, test } from "./support/fixtures";

/* Searching the stores, from chat and from a purchase request. support/stores.ts
   answers for them, with one made-up product each. */

const CHECK = "Check the words, then press Search.";

const found = (words: string) => `“${words}” at Home Depot, Lowe's and Amazon · 3 products`;

async function ask(page: Page, question: string) {
  await page.getByPlaceholder(/^Ask (anything|incognito)$/).fill(question);
  await page.getByRole("button", { name: "Send" }).click();
}

test("a search in the person's own words shows products, and one fills in a purchase request", async ({ page, setReply, signIn }) => {
  const question = "Find 2 Vulcan fryer thermostats";
  await setReply({
    to: question,
    steps: [
      { tool: "search_stores", input: { product: "Vulcan fryer thermostat", quantity: 2 } },
      { text: "Match the model number before you request one." },
    ],
  });
  await signIn();
  await page.goto("/");

  await ask(page, question);
  await expect(page.getByText(found("Vulcan fryer thermostats"))).toBeVisible();
  await page.getByRole("button", { name: "Request purchase: Sample Commercial Fryer Thermostat" }).click();
  await expect(page.getByLabel("Product link")).toHaveValue(
    "https://www.lowes.com/pd/Sample-Fryer-Thermostat/1000000001",
  );
  await expect(page.getByLabel("Quantity")).toHaveValue("2");
});

test("a reply that only asks something back ends with the search, one press away", async ({ page, setReply, signIn }) => {
  const question = "Find a Vulcan fryer thermostat";
  const answer = "Is your fryer electric or gas?";
  await setReply({ to: question, steps: [{ text: answer }] });
  await signIn();
  await page.goto("/");

  await ask(page, question);
  await expect(page.getByText(answer)).toBeVisible();
  const search = page.getByRole("search", { name: "Store search" });
  await expect(search.getByLabel("Product name or model number")).toHaveValue("Vulcan fryer thermostat");
  await search.getByRole("button", { name: "Search" }).click();
  await expect(page.getByText(found("Vulcan fryer thermostat"))).toBeVisible();
});

test("a reply about a company has no store search under it", async ({ page, setReply, signIn }) => {
  const question = "Find a technician for my Vulcan fryer";
  const answer = "What's your ZIP code?";
  await setReply({ to: question, steps: [{ text: answer }] });
  await signIn();
  await page.goto("/");

  await ask(page, question);
  await expect(page.getByText(answer)).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy" }).last()).toBeVisible();
  await expect(page.getByRole("region", { name: /^Store search/ })).toHaveCount(0);
});

test("words the person didn't type wait for Search, and can go again after it", async ({ page, setReply, signIn }) => {
  const question = "Find a thermostat for the fryer in the photo";
  const next = "And a gasket for the same fryer";
  await setReply({ to: question, steps: [{ tool: "search_stores", input: { product: "Zephyr 7731 thermostat" } }, { text: CHECK }] });
  await setReply({ to: next, steps: [{ tool: "search_stores", input: { product: "Zephyr 7731 gasket" } }, { text: "Here they are." }] });
  await signIn();
  await page.goto("/");

  await ask(page, question);
  await expect(
    page.getByText("You didn't type “Zephyr” or “7731” in this chat, so check the search before it's sent."),
  ).toBeVisible();
  await expect(page.getByText(CHECK)).toBeVisible();
  await page.getByRole("search", { name: "Store search" }).getByRole("button", { name: "Search" }).click();
  await expect(page.getByText(found("Zephyr 7731 thermostat"))).toBeVisible();

  await ask(page, next);
  await expect(page.getByText(found("Zephyr 7731 gasket"))).toBeVisible();
});

test("words wait for Search until the person types them", async ({ page, setReply, signIn }) => {
  const question = "Find a gasket for one of our fryers";
  const typed = "The Quimby is a 4821. Find it a valve";
  /* Set first: the model also sees the earlier search with this message, and
     the first reply that fits is the one it gives. */
  await setReply({ to: typed, steps: [{ tool: "search_stores", input: { product: "Quimby 4821 valve" } }, { text: "Here they are." }] });
  await setReply({
    to: question,
    steps: [
      {
        tool: "askUserQuestion",
        input: {
          questions: [{ question: "Which fryer?", type: "single", options: [{ label: "Quimby 4821" }, { label: "Zanzibar 9907" }] }],
        },
      },
      { text: "Pick one." },
    ],
  });
  await setReply({ to: "Quimby 4821", steps: [{ tool: "search_stores", input: { product: "Quimby 4821 gasket" } }, { text: CHECK }] });
  await signIn();
  await page.goto("/");

  await ask(page, question);
  await page.getByRole("radio", { name: "Quimby 4821" }).click();
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByText("Check the search before it's sent.", { exact: true })).toBeVisible();
  await expect(page.getByText(CHECK)).toBeVisible();

  await ask(page, typed);
  await expect(page.getByText(found("Quimby 4821 valve"))).toBeVisible();
});

test("an incognito chat never searches, even when the assistant tries", async ({ page, setReply, signIn }) => {
  const question = "Find a Quimby knob";
  const answer = "I can't search the stores in this chat.";
  await setReply({ to: question, steps: [{ tool: "search_stores", input: { product: "Quimby knob" } }, { text: answer }] });
  await signIn();
  await page.goto("/");

  await page.getByRole("button", { name: /incognito/i }).first().click();
  await ask(page, question);
  await expect(page.getByText(answer)).toBeVisible();
  await expect(page.getByRole("region", { name: /^Store search/ })).toHaveCount(0);
});

test("a purchase request starts from a product found in the stores", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/orders");
  await page.getByRole("button", { name: "New purchase request" }).first().click();
  const request = page.getByRole("dialog", { name: "New purchase request" });

  await request.getByLabel("Product or model number").fill("Vulcan fryer thermostat");
  await request.getByRole("button", { name: "Search" }).click();
  await expect(request.getByText(found("Vulcan fryer thermostat"))).toBeVisible();
  await request.getByRole("button", { name: "Choose: Sample Fryer Thermostat" }).click();
  await expect(request.getByText("Chosen: Sample Fryer Thermostat, Home Depot, $84.20")).toBeFocused();
  await expect(request.getByLabel("Product link")).toHaveValue(
    "https://www.homedepot.com/p/Sample-Fryer-Thermostat/300000001",
  );
  await expect(request.getByLabel("What is it?")).toHaveValue("Sample Fryer Thermostat");

  await request.getByLabel("Spend up to").fill("120");
  await request.getByLabel("Ship to").fill("Store 12, 100 Main St, Pleasanton, CA 94566");
  await request.getByRole("button", { name: "Send for approval" }).click();
  await expect(request).toBeHidden();
  await expect(page.getByRole("button", { name: /Sample Fryer Thermostat/ })).toBeVisible();
});
