import { expect, test } from "../support/fixtures";

test("a shared chat says a company list isn't shown, above the words about it", async ({
  browserName,
  page,
  setReply,
  signIn,
}) => {
  const question = `Who fixes walk-in coolers near 94539? Asked in ${browserName}.`;
  const answer = "The list above has their phone numbers.";
  await setReply({ to: question, steps: [{ tool: "search_companies", input: { zip: "94539" } }, { text: answer }] });
  await signIn();
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await expect(page.getByText(answer)).toBeVisible();
  await expect(page.getByText("Cal West").first()).toBeVisible();
  await page.getByRole("button", { name: "Share this conversation" }).click();
  await page.getByRole("button", { name: "Create link" }).click();
  const link = (await page.getByRole("button", { name: "Open", exact: true }).getAttribute("href"))!;

  await signIn({ firstName: "Ann" });
  await page.goto(link);
  await expect(page.getByText(answer)).toBeVisible();
  const hidden = page.getByText("Company list", { exact: true });
  await expect(hidden).toBeVisible();
  await expect(page.getByText("Hidden in shared chats")).toBeVisible();
  await expect(page.getByText("Cal West")).toHaveCount(0);
  expect((await hidden.boundingBox())!.y).toBeLessThan((await page.getByText(answer).boundingBox())!.y);

  await page.goto(`${link}/raw`);
  await expect(page.locator("pre")).toContainText("*Company list. Hidden in shared chats.*");
});

test("a continued chat still says that a company list was there", async ({ browserName, page, setReply, signIn }) => {
  const question = `Who repairs ice machines near 94539? Asked in ${browserName}.`;
  const answer = "Call the first one on the list.";
  await setReply({ to: question, steps: [{ tool: "search_companies", input: { zip: "94539" } }, { text: answer }] });
  await signIn();
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await expect(page.getByText(answer)).toBeVisible();
  await page.getByRole("button", { name: "Share this conversation" }).click();
  await page.getByRole("button", { name: "Create link" }).click();
  const link = (await page.getByRole("button", { name: "Open", exact: true }).getAttribute("href"))!;

  await signIn({ firstName: "Ann" });
  await page.goto(link);
  await page.getByRole("button", { name: "Continue this chat" }).click();
  await expect(page).toHaveURL(/\/thread\//);
  await expect(page.getByText(answer)).toBeVisible();
  const hidden = page.getByText("Company list. Hidden in shared chats.", { exact: true });
  await expect(hidden).toBeVisible();
  await expect(page.getByText("Cal West")).toHaveCount(0);
  expect((await hidden.boundingBox())!.y).toBeLessThan((await page.getByText(answer).boundingBox())!.y);
});
