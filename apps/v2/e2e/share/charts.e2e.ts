import { expect, test } from "../support/fixtures";

test("a chart in a shared chat is on the share page, in its plain text and in a continued chat", async ({
  browserName,
  page,
  setReply,
  signIn,
}) => {
  const question = `Chart what each store has left. Asked in ${browserName}.`;
  const answer = "Store 19 is nearly out.";
  await setReply({
    to: question,
    title: "Repair budgets",
    steps: [
      {
        tool: "createChart",
        input: {
          type: "bar",
          title: "Repair budget left",
          categories: ["Store 12", "Store 19"],
          series: ["Budget left"],
          values: [[1200, 300]],
          format: "currency",
          currency: "USD",
        },
      },
      { text: answer },
    ],
  });
  const chart = page.locator("svg.recharts-surface");

  await signIn();
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await expect(page.getByText(answer)).toBeVisible();
  await expect(chart).toBeVisible();
  await page.getByRole("button", { name: "Share this conversation" }).click();
  await page.getByRole("button", { name: "Create link" }).click();
  const link = (await page.getByRole("button", { name: "Open", exact: true }).getAttribute("href"))!;

  await signIn({ firstName: "Ann" });
  await page.goto(`${link}/raw`);
  await expect(page.locator("pre")).toContainText("| Store 19 | $300 |");

  await page.goto(link);
  await expect(page.getByText(answer)).toBeVisible();
  await expect(chart).toBeVisible();

  await page.getByRole("button", { name: "Continue this chat" }).click();
  await expect(page).toHaveURL(/\/thread\//);
  await expect(page.getByText(answer)).toBeVisible();
  await expect(chart).toBeVisible();
});
