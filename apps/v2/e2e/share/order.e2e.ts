import type { Page } from "@playwright/test";

import { expect, test } from "../support/fixtures";

const NAMES = ["Company list", "Repair budget left", "Closing checklist"];

/** The three cards' names, from the top of the page down. */
async function fromTheTop(page: Page) {
  const places = await Promise.all(
    NAMES.map(async (name) => ({ name, y: (await page.getByText(name, { exact: true }).first().boundingBox())!.y })),
  );
  return places.sort((one, other) => one.y - other.y).map(({ name }) => name);
}

test("cards with no words between them keep their order in a shared chat and its transcript", async ({
  browserName,
  page,
  setReply,
  signIn,
}) => {
  const question = `Who can fix the cooler, and what is left to spend? Asked in ${browserName}.`;
  const answer = "Those are the three cards above.";
  await setReply({
    to: question,
    title: "Cooler repair",
    steps: [
      { tool: "search_companies", input: { zip: "94539" } },
      {
        tool: "createChart",
        input: {
          type: "bar",
          title: "Repair budget left",
          categories: ["Store 12", "Store 19"],
          series: ["Budget left"],
          values: [[1200, 300]],
        },
      },
      { tool: "createDocument", input: { title: "Closing checklist", content: "Turn off the fryer." } },
      { text: answer },
    ],
  });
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
  await expect(page.getByText(answer)).toBeVisible();
  for (const name of NAMES) await expect(page.getByText(name, { exact: true }).first()).toBeVisible();
  await expect.poll(() => fromTheTop(page)).toEqual(NAMES);

  await page.goto(`${link}/raw`);
  await expect(page.locator("pre")).toContainText(answer);
  const transcript = await page.locator("pre").innerText();
  expect([...NAMES].sort((one, other) => transcript.indexOf(one) - transcript.indexOf(other))).toEqual(NAMES);
});
