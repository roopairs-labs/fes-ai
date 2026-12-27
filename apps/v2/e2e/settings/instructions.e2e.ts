import type { Page } from "@playwright/test";
import { api } from "@whirl/backend/convex/_generated/api";

import { interceptConvex } from "../support/convex-traffic";
import { expect, test } from "../support/fixtures";
import type { Person } from "../support/people";
import { clickAway, elsewhere, film, openSection, switchWindows } from "./helpers";

const SAVE = api.preferences.setPreferences;

const box = (page: Page) => page.getByLabel("Instructions for FES AI");
const saved = (page: Page) => page.getByText("Saved.", { exact: true });
const failure = (page: Page) =>
  page.getByRole("main").getByRole("alert").filter({ hasText: "Couldn't save your instructions." });
const failureElsewhere = (page: Page) =>
  page.getByText("Couldn't save your instructions. Your text is still in Settings.");

async function stored(person: Person) {
  const account = await elsewhere(person);
  return (await account.query(api.preferences.getPreferences, {}))?.text;
}

/** Nothing that was typed went away again, not even for a frame. */
function expectOnlyGrowth(states: { text: string }[]) {
  const lengths = states.map(({ text }) => text.length);
  expect(lengths, JSON.stringify(states)).toEqual([...lengths].sort((a, b) => a - b));
}

test("text from another tab shows up, and clicking in and out leaves it alone", async ({ page, signIn }) => {
  const convex = await interceptConvex(page);
  const person = await signIn();
  await page.goto("/settings");
  await box(page).fill("Old text.");
  await clickAway(page);
  await expect.poll(() => stored(person)).toBe("Old text.");

  const otherTab = await elsewhere(person);
  await otherTab.mutation(SAVE, { text: "New text, from another tab." });
  await expect(box(page)).toHaveValue("New text, from another tab.");

  await box(page).click();
  await clickAway(page);
  await openSection(page, "Account");
  expect(convex.sent(SAVE)).toEqual([{ text: "Old text." }]);
});

test("typing again during a slow save saves the newer text too", async ({ page, signIn }) => {
  const convex = await interceptConvex(page);
  const person = await signIn();
  await page.goto("/settings");
  convex.hold(SAVE);
  await box(page).fill("First version.");
  await clickAway(page);
  await expect.poll(() => convex.sent(SAVE)).toEqual([{ text: "First version." }]);
  await box(page).fill("Second version, the one I want.");
  await clickAway(page);
  convex.release(SAVE);

  await expect.poll(() => stored(person)).toBe("Second version, the one I want.");
  await expect(box(page)).toHaveValue("Second version, the one I want.");
});

test("the line under the box says Saving and Saved, and nothing moves", async ({ page, signIn }) => {
  const convex = await interceptConvex(page);
  await signIn();
  await page.goto("/settings");
  await expect(page.getByText("Saves by itself.")).toBeVisible();
  const height = () => box(page).evaluate((textarea) => textarea.closest("section")!.offsetHeight);
  const before = await height();

  convex.hold(SAVE);
  await box(page).fill("Call me first.");
  await expect(page.getByText("Saving…")).toBeVisible();
  expect(await height()).toBe(before);

  convex.release(SAVE);
  await expect(saved(page)).toBeVisible();
  expect(await height()).toBe(before);
});

test("a pause in typing saves, and leaves the text and the cursor alone", async ({ page, signIn }) => {
  const person = await signIn();
  await page.goto("/settings");
  await box(page).click();
  const states = await film(box(page));

  await page.keyboard.type("Call me ");
  await expect(saved(page)).toBeVisible();
  expect(await stored(person)).toBe("Call me");

  await page.keyboard.type("first.");
  await page.keyboard.press("ArrowLeft");
  await expect(saved(page)).toBeVisible();
  await page.keyboard.type("!");
  await expect(saved(page)).toBeVisible();
  expect(await stored(person)).toBe("Call me first!.");
  expectOnlyGrowth(await states());
});

test("switching windows saves, and leaves the text and the cursor alone", async ({ page, signIn }) => {
  const person = await signIn();
  await page.goto("/settings");
  await box(page).click();
  await page.keyboard.type("is my plumber. ");
  await page.keyboard.press("Home");
  await switchWindows(box(page));
  await expect(saved(page)).toBeVisible();

  await page.keyboard.type("Bay Cold ");
  await expect(box(page)).toHaveValue("Bay Cold is my plumber. ");
  await expect.poll(() => stored(person)).toBe("Bay Cold is my plumber.");
});

test("losing the connection while typing changes nothing in the box, and it saves after that", async ({ page, signIn }) => {
  const convex = await interceptConvex(page);
  const person = await signIn();
  await page.goto("/settings");
  await box(page).click();
  const states = await film(box(page));

  await page.keyboard.type("Call me ");
  await convex.disconnect();
  await page.keyboard.type("first.", { delay: 150 });

  await expect(saved(page)).toBeVisible();
  expect(await stored(person)).toBe("Call me first.");
  expectOnlyGrowth(await states());
  expect((await states()).filter(({ canType }) => !canType)).toEqual([]);
});

test("a failed save says so, and keeps the text until Try again works", async ({ page, signIn }) => {
  const convex = await interceptConvex(page);
  const person = await signIn();
  await page.goto("/settings");
  convex.fail(SAVE);
  await box(page).fill("I run three restaurants.");
  await clickAway(page);
  await expect(failure(page)).toBeVisible();

  await openSection(page, "Account");
  await expect(failureElsewhere(page)).toBeVisible();
  await openSection(page, "Preferences");
  await expect(box(page)).toHaveValue("I run three restaurants.");
  await expect(failure(page)).toBeVisible();

  convex.heal(SAVE);
  await failure(page).getByRole("button", { name: "Try again" }).click();
  await expect(saved(page)).toBeVisible();
  await expect(failure(page)).toBeHidden();
  expect(await stored(person)).toBe("I run three restaurants.");
});

test("a save that fails after Settings closed says so", async ({ page, signIn }) => {
  const convex = await interceptConvex(page);
  await signIn();
  await page.goto("/settings");
  convex.hold(SAVE);
  convex.fail(SAVE);
  await box(page).fill("Only call after 9.");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL("/");
  convex.release(SAVE);
  await expect(failureElsewhere(page)).toBeVisible();
});

test("closing Settings with text that couldn't be saved says so, and the text is still there", async ({ page, signIn }) => {
  const convex = await interceptConvex(page);
  const person = await signIn();
  await page.goto("/settings");
  convex.fail(SAVE);
  await box(page).fill("Only call after 9.");
  await page.keyboard.press("Escape");
  await expect(failure(page)).toBeVisible();
  await expect(failureElsewhere(page)).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(failureElsewhere(page)).toBeVisible();

  convex.heal(SAVE);
  await page.goBack();
  await expect(box(page)).toHaveValue("Only call after 9.");
  await failure(page).getByRole("button", { name: "Try again" }).click();
  await expect.poll(() => stored(person)).toBe("Only call after 9.");
});

for (const [way, goBack] of Object.entries({
  "the browser's Back button": (page: Page) => page.goBack(),
  "Back in the menu": (page: Page) => page.getByRole("button", { name: "Back", exact: true }).click(),
})) {
  test(`${way} while still typing keeps the text`, async ({ page, signIn }) => {
    const person = await signIn();
    await page.goto("/");
    await page.getByRole("button", { name: /Sam Rivera/ }).click();
    await page.getByRole("menuitem", { name: "Settings" }).click();
    await box(page).click();
    await page.keyboard.type("Call me first.");

    await goBack(page);

    await expect(page).toHaveURL("/");
    await expect.poll(() => stored(person)).toBe("Call me first.");
  });
}
