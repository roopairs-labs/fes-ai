import { expect, test } from "./support/fixtures";

test.use({
  timezoneId: "America/Los_Angeles",
  viewport: { width: 360, height: 800 },
  isMobile: true,
  hasTouch: true,
});

test("a small phone shows the whole place name beside the location button", async ({ page, setReply, signIn }) => {
  const question = "Do I need to cover the patio tonight?";
  await setReply({ to: question, steps: [{ tool: "getWeather", input: {} }, { text: "It stays dry." }] });
  await signIn();
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("It stays dry.")).toBeVisible();

  await expect(page.getByRole("button", { name: "Use exact location" })).toBeVisible();
  const place = page.getByText("Los Angeles, California, United States");
  expect(await place.evaluate((node) => node.clientWidth - node.scrollWidth)).toBeGreaterThanOrEqual(0);
});
