import type { Page } from "@playwright/test";

import { expect, test } from "./support/fixtures";
import type { Person } from "./support/people";

/* One browser and two people. Signing in with a password never loads the page
   again by itself, so what the first one left has to be gone without that. */

const UNSENT = "The walk-in is at 48F and my landlord is";
const DANA = { firstName: "Dana", lastName: "Ortiz" };
const OMAR = { firstName: "Omar", lastName: "Haddad" };

const messageBox = (page: Page) => page.getByPlaceholder("Ask anything");
const menuOf = (page: Page, { firstName, lastName }: typeof DANA) =>
  page.getByRole("button", { name: new RegExp(`${firstName} ${lastName}`) });

async function useSignInForm(page: Page, { email }: Person) {
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Sign in to FES AI" });
  await dialog.getByRole("textbox", { name: "Email" }).fill(email);
  await dialog.getByLabel("Password", { exact: true }).fill("any password");
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();
}

/** Clerk hears that the session has run out, with the page still open. */
const endSession = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { Clerk: { handleUnauthenticated(): Promise<void> } }).Clerk.handleUnauthenticated(),
  );

test("after Log out, the next person starts on the front page with an empty message box", async ({
  page,
  signIn,
  addPerson,
}) => {
  await signIn(DANA);
  const omar = await addPerson(OMAR);
  await page.goto("/");
  await messageBox(page).fill(UNSENT);
  await page.getByRole("button", { name: "Integrations", exact: true }).click();
  await expect(page).toHaveURL("/integrations");

  await menuOf(page, DANA).click();
  await page.getByRole("menuitem", { name: "Log out" }).click();
  await useSignInForm(page, omar);
  await expect(page).toHaveURL("/");
  await expect(menuOf(page, OMAR)).toBeVisible();
  await expect(messageBox(page)).toHaveValue("");
});

test("after a session runs out, only the same person finds their unsent message", async ({
  page,
  signIn,
  addPerson,
}) => {
  const dana = await signIn(DANA);
  const omar = await addPerson(OMAR);
  await page.goto("/");
  await messageBox(page).fill(UNSENT);

  await endSession(page);
  await useSignInForm(page, dana);
  await expect(menuOf(page, DANA)).toBeVisible();
  await expect(messageBox(page)).toHaveValue(UNSENT);

  await endSession(page);
  await useSignInForm(page, omar);
  await expect(menuOf(page, OMAR)).toBeVisible();
  await expect(messageBox(page)).toHaveValue("");
});

/** Our server hears what the page sends this much later, in the same order. */
async function delayConvex(page: Page) {
  let delay = 0;
  await page.routeWebSocket(/\/api\/[^/]+\/sync$/, (socket) => {
    const convex = socket.connectToServer();
    socket.onMessage((message) => {
      if (delay) setTimeout(() => convex.send(message), delay);
      else convex.send(message);
    });
  });
  return (ms: number) => void (delay = ms);
}

test("a message sent right before Log out still arrives", async ({ page, signIn, setReply }, { project }) => {
  const delayBy = await delayConvex(page);
  const dana = await signIn(DANA);
  const question = `Is the walk-in safe at 45F? (${project.name})`;
  await setReply({ to: question, title: "Warm walk-in", steps: [{ text: "Not for long." }] });
  await page.goto("/");
  await messageBox(page).fill(question);
  delayBy(2_000);
  await messageBox(page).press("Enter");

  await menuOf(page, DANA).click();
  await page.getByRole("menuitem", { name: "Log out" }).click();
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  delayBy(0);
  await useSignInForm(page, dana);
  await expect(page.getByRole("button", { name: "Warm walk-in", exact: true })).toBeVisible();
});
