import type { Page } from "@playwright/test";

import { expect, test } from "../support/fixtures";

/** Narrow enough that the last settings tab starts off the screen. */
const SMALL_PHONE = { width: 320, height: 640 };
/** Longer than anything in the app takes to move. */
const SETTLE_MS = 900;

/** The most frames in a row in which something moved inside `frame` while
 *  `act` ran. A jump is one, or two when it takes React two steps. A slide is
 *  nearly every frame until it lands. */
async function framesSliding(page: Page, selector: string, act: () => Promise<unknown>, frame = "html") {
  const watch = await page.evaluateHandle(([selector, around]) => {
    let last = "";
    let run = 0;
    let longest = 0;
    let frame = 0;
    const look = () => {
      const box = document.querySelector(selector)?.getBoundingClientRect();
      const from = document.querySelector(around)?.getBoundingClientRect();
      const place = box?.width && from ? [box.x - from.x, box.y - from.y, box.width].map(Math.round).join(" ") : "";
      run = last && place !== last ? run + 1 : 0;
      longest = Math.max(longest, run);
      last = place;
      frame = requestAnimationFrame(look);
    };
    look();
    return () => {
      cancelAnimationFrame(frame);
      return longest;
    };
  }, [selector, frame]);
  await act();
  await page.waitForTimeout(SETTLE_MS);
  return watch.evaluate((stop) => stop());
}

test.beforeEach(({ page }) => page.emulateMedia({ reducedMotion: "reduce" }));

test("a menu, the sidebar and the message box change without sliding", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/");
  const ask = page.getByPlaceholder("Ask anything");
  await expect(ask).toBeVisible();

  const menu = await framesSliding(page, "[role=menu]", () =>
    page.getByRole("button", { name: "Sam Rivera" }).press("Enter"),
  );
  expect.soft(menu).toBeLessThan(3);
  await page.keyboard.press("Escape");

  const sidebar = await framesSliding(page, "#app-sidebar", () =>
    page.getByRole("button", { name: "Collapse sidebar" }).press("Enter"),
  );
  expect.soft(sidebar).toBeLessThan(3);

  const messageBox = await framesSliding(page, "textarea", () => ask.fill("Too long for one line. ".repeat(6)));
  expect.soft(messageBox).toBeLessThan(3);
});

test("a chart, a sent message and a side panel appear without sliding", async ({ page, setReply, signIn }) => {
  const ask = page.getByPlaceholder("Ask anything");
  const chart = { type: "bar", title: "Repairs", categories: ["May", "June"], series: ["Repairs"], values: [[4, 9]] };
  await setReply({
    to: "Chart my repairs",
    steps: [{ tool: "createChart", input: chart }, { text: `${"- June\n".repeat(25)}\nThat is all.` }],
  });
  await setReply({
    to: "Who fixes coolers",
    steps: [{ tool: "search_companies", input: { near: { zip: "94539" } } }, { text: "These are closest." }],
  });
  await signIn();
  await page.goto("/");

  /* Inside the chart, because the reply under it pushes the whole chart up. */
  const drawChart = async () => {
    await ask.fill("Chart my repairs");
    await ask.press("Enter");
    await expect(page.getByText("That is all.")).toBeVisible();
  };
  const bars = await framesSliding(page, ".recharts-bar-rectangle path", drawChart, ".recharts-surface");
  expect.soft(bars).toBeLessThan(3);

  const sentMessage = await framesSliding(page, "[data-slot=message-scroller-content]", async () => {
    await ask.fill("Who fixes coolers near me?");
    await ask.press("Enter");
  });
  expect.soft(sentMessage).toBeLessThan(3);

  /* The company's panel takes over from the map's, and the chat stays put. */
  await expect(page.getByText("These are closest.")).toBeVisible();
  const chatBesidePanel = await framesSliding(page, ".chat-dock", () =>
    page.getByRole("button", { name: /^Open profile/ }).first().click(),
  );
  expect.soft(chatBesidePanel).toBe(0);
});

test("the settings strip on a small phone jumps to the chosen tab", async ({ page, signIn }) => {
  await page.setViewportSize(SMALL_PHONE);
  await signIn();
  await page.goto("/settings");
  await expect(page.getByLabel("Instructions for FES AI")).toBeEnabled();
  const tab = page.getByRole("navigation", { name: "Settings" }).getByRole("button", { name: "Usage" });
  await expect(tab).not.toBeInViewport();
  /* Not click(), which would scroll the strip before the app does. */
  const strip = await framesSliding(page, "[role=navigation][aria-label=Settings] button", () => tab.dispatchEvent("click"));
  await expect(tab).toBeInViewport({ ratio: 0.99 });
  expect(strip).toBeGreaterThan(0);
  expect(strip).toBeLessThan(3);
});

test("the wave on the About page is a still picture", async ({ page }) => {
  await page.goto("/about");
  const wave = page.locator("canvas");
  /* The logo on top follows the device's own setting, not the test's. */
  const picture = () => wave.screenshot({ mask: [page.getByRole("img", { name: "FES AI" })] });
  await expect(wave).toBeVisible();
  await page.waitForTimeout(SETTLE_MS);
  const first = await picture();
  await page.waitForTimeout(SETTLE_MS);
  expect(first.equals(await picture())).toBe(true);
});
