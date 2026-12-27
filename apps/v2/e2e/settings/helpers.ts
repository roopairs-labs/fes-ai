import type { Locator, Page } from "@playwright/test";
import { ConvexHttpClient } from "convex/browser";

import { expect } from "../support/fixtures";
import type { Person } from "../support/people";
import { CONVEX_URL, OUTSIDE_URL } from "../support/server";

export async function openSection(page: Page, name: string) {
  await page.getByRole("button", { name, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
}

/** Clicks the page's title, which takes the cursor out of any box it's in. */
export const clickAway = (page: Page) => page.getByRole("heading", { level: 1 }).click();

/** This person's account from outside their browser: another device, or a look
 *  at what's really stored. */
export async function elsewhere(person: Person): Promise<ConvexHttpClient> {
  const token = await fetch(`${OUTSIDE_URL}/token?user=${person.id}`);
  const client = new ConvexHttpClient(CONVEX_URL);
  client.setAuth(await token.text());
  return client;
}

/** What the browser tells a box when another window comes to the front. The
 *  cursor is still in it. */
export const switchWindows = (box: Locator) =>
  box.evaluate((input) => {
    input.dispatchEvent(new FocusEvent("blur"));
    input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });

/** Records every state a text box goes through from here on, looking once a
 *  frame. Call what it returns for the states so far. */
export async function film(box: Locator) {
  const reel = await box.evaluateHandle((input: HTMLInputElement | HTMLTextAreaElement) => {
    const states: { text: string; canType: boolean }[] = [];
    const look = () => {
      const now = { text: input.value, canType: !input.disabled && document.activeElement === input };
      const last = states.at(-1);
      if (last?.text !== now.text || last.canType !== now.canType) states.push(now);
      requestAnimationFrame(look);
    };
    look();
    return states;
  });
  return () => reel.jsonValue();
}
