import { expect, test } from "./support/fixtures";

test("a member finds a company, then opens the chat again from the sidebar", async ({ page, setReply, signIn }) => {
  const question = "Who repairs walk-in coolers near 94539?";
  const answer = "Bay Master Appliance Services is the closest of these.";
  await setReply({
    to: question,
    title: "Walk-in cooler repair",
    steps: [{ tool: "search_companies", input: { zip: "94539" } }, { text: answer }],
  });
  await signIn();
  await page.goto("/");

  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await expect(page.getByText(answer)).toBeVisible();
  await expect(page.getByText("Cal West Service Inc")).toBeVisible();

  await page.goto("/");
  await page.getByRole("button", { name: "Walk-in cooler repair", exact: true }).click();
  await expect(page).toHaveURL(/\/thread\//);
  await expect(page.getByText(question)).toBeVisible();
  await expect(page.getByText(answer)).toBeVisible();
});

test("a reply that fails says why, and Try again gets an answer", async ({ browserName, page, setReply, signIn }) => {
  const question = `Why is my fryer beeping? Asked in ${browserName}.`;
  const refusal = "This model is offline for maintenance.";
  const answer = "Most fryers beep when the oil is ready.";
  await setReply({ to: question, steps: [{ status: 400, message: refusal }] });
  await signIn();
  await page.goto("/");

  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await expect(page.getByText(refusal)).toBeVisible();

  await setReply({ to: question, steps: [{ text: answer }] });
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText(answer)).toBeVisible();
  await expect(page.getByText(refusal)).toBeHidden();
});
