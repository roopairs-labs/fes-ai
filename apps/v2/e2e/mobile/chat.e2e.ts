import { expect, test } from "../support/fixtures";

/* A small phone, where the side panel covers the whole chat. */
test.use({ viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true });

test("an old chat with a page in it opens on its messages, not on the page", async ({ page, setReply, signIn }) => {
  const question = "Make a training page for the dish room.";
  const answer = "The training page is ready.";
  await setReply({
    to: question,
    steps: [
      { takes: 3_000, tool: "createHtmlPage", input: { title: "Dish room training", html: "<h1>Scrape, rack, run</h1>" } },
      { text: answer },
    ],
  });
  await signIn();
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByRole("button", { name: "Send message" }).tap();

  /* While it's being written, it opens by itself. */
  const close = page.getByRole("button", { name: "Close page" });
  await close.tap();
  await expect(page.getByText(answer)).toBeVisible();

  await page.reload();
  const card = page.getByRole("button", { name: /Dish room training.*Open/ });
  await expect(card).toBeVisible();
  await expect(page.getByText(answer)).toBeVisible();
  await expect(close).toBeHidden();
  await card.tap();
  await expect(close).toBeVisible();
});

test("the page can't end up a little to the left", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/");
  await expect(page.getByPlaceholder("Ask anything")).toBeVisible();

  /* A browser moves a page sideways like this to bring a field into view, and
     nothing moves it back. */
  const moved = await page.getByRole("main").evaluate((main) => {
    main.scrollLeft = 100;
    return main.scrollLeft;
  });
  expect(moved).toBe(0);
});
