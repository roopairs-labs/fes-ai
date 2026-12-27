import type { Page } from "@playwright/test";

import { expect, test } from "./support/fixtures";

/** How much width each company name gets, and whether a button leaves its row,
 *  once the side panel has stopped moving. */
async function rowsAtRest(page: Page) {
  const measure = () =>
    page.locator("li[data-slug]").evaluateAll((rows) =>
      rows.map((row) => ({
        nameWidth: row.querySelector("[title]")!.getBoundingClientRect().width,
        sticksOut: [...row.querySelectorAll("a, button")].some(
          (action) => action.getBoundingClientRect().right > row.getBoundingClientRect().right,
        ),
      })),
    );
  let rows = await measure();
  await expect(async () => {
    const before = rows;
    rows = await measure();
    expect(rows).toEqual(before);
  }).toPass({ intervals: [300] });
  return rows;
}

test("beside the map in a mid-size window, names keep their room and buttons stay in their row", async ({
  page,
  setReply,
  signIn,
}) => {
  const question = "Which companies repair ovens near 94539?";
  /* The map only opens by itself while the reply is still going, so the reply
     doesn't end right after the results. */
  await setReply({
    to: question,
    steps: [
      { tool: "nearby", input: { zip: "94539" } },
      { wait: 3_000, text: "These are the closest ones." },
    ],
  });
  await signIn();
  await page.setViewportSize({ width: 1024, height: 800 });
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await expect(page.getByRole("button", { name: "Resize panel" })).toBeVisible();

  for (const width of [1024, 1060, 1100]) {
    await page.setViewportSize({ width, height: 800 });
    const names = (await rowsAtRest(page)).map(({ nameWidth }) => nameWidth);
    expect(Math.min(...names), `the narrowest name in a ${width}px window`).toBeGreaterThan(190);
  }

  await page.setViewportSize({ width: 820, height: 800 });
  expect((await rowsAtRest(page)).filter(({ sticksOut }) => sticksOut)).toEqual([]);
});
