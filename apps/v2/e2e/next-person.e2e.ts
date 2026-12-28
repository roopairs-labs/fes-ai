import type { Page } from "@playwright/test";
import { api } from "@whirl/backend/convex/_generated/api";

import { interceptConvex } from "./support/convex-traffic";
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

const requestForm = (page: Page) => page.getByRole("dialog", { name: "New purchase request" });
const openOrders = (page: Page) => page.getByRole("button", { name: "Orders", exact: true }).click();
const newRequest = (page: Page) => page.getByRole("button", { name: "New purchase request" }).first().click();

/** Sends a request that gets no answer, closes its form and goes to a chat. */
async function leaveUnsentRequest(page: Page) {
  const convex = await interceptConvex(page);
  const form = requestForm(page);
  await page.goto("/orders");
  await newRequest(page);
  await form.getByLabel("Product link").fill("https://www.homedepot.com/p/Hammer-Drill/317191212");
  await form.getByLabel("What is it?").fill("Hammer drill");
  await form.getByLabel("Spend up to").fill("450");
  await form.getByLabel("Ship to").fill("Harbor Street, 100 Main St");
  convex.hold(api.procurement.request);
  await form.getByRole("button", { name: "Send for approval" }).click();
  await form.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "New", exact: true }).click();
  await expect(messageBox(page)).toBeVisible();
  return convex;
}

test("after a session runs out, the next person sees nothing of an unsent purchase request", async ({
  page,
  signIn,
  addPerson,
}) => {
  const { workspaceId } = await signIn(DANA);
  const omar = await addPerson({ ...OMAR, seat: "admin", workspaceId: workspaceId! });
  await leaveUnsentRequest(page);

  await endSession(page);
  await useSignInForm(page, omar);
  await expect(menuOf(page, OMAR)).toBeVisible();
  await openOrders(page);
  await expect(page.getByText("No orders yet")).toBeVisible();
  await newRequest(page);
  await expect(requestForm(page).getByRole("button", { name: "Send for approval" })).toBeEnabled();
  await expect(requestForm(page).getByLabel("What is it?")).toHaveValue("");
  await expect(requestForm(page).getByLabel("Ship to")).toHaveValue("");
});

test("a purchase request refused while its sender was signed out is theirs to send again", async ({ page, signIn }) => {
  const dana = await signIn(DANA);
  const convex = await leaveUnsentRequest(page);

  await endSession(page);
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  convex.release(api.procurement.request);
  await useSignInForm(page, dana);
  await openOrders(page);
  await newRequest(page);
  const form = requestForm(page);
  await expect(form.getByLabel("What is it?")).toHaveValue("Hammer drill");
  await expect(form.getByRole("alert")).toBeVisible();
  // Not toHaveCount, which would wait for the message to go away.
  expect(await page.getByText(/Your purchase request/).count()).toBe(0);

  await form.getByRole("button", { name: "Send for approval" }).click();
  await expect(form).toBeHidden();
  await expect(page.getByRole("listitem").filter({ hasText: "Hammer drill" })).toHaveCount(1);
  const [first, second, ...others] = convex.sent(api.procurement.request);
  expect(second.requestKey).toBe(first.requestKey);
  expect(others).toEqual([]);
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
