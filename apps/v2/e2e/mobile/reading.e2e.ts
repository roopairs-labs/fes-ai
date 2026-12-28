import { brokenWords } from "../support/broken-words";
import { expect, test } from "../support/fixtures";

/* What people have to read at phone and tablet size: whole words, and nothing
   past the edge of the screen. */

const PHONE = { viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true };
/* Held upright. The sidebar takes a third of this. */
const TABLET = { viewport: { width: 768, height: 1024 }, isMobile: true, hasTouch: true };

test("names and emails on Members stay whole, and a computer shows each person on one line", async ({ page, signIn }) => {
  const { email } = await signIn({ firstName: "Alexander", lastName: "Fitzgerald" });
  await page.goto("/settings/members");
  const person = page.getByRole("listitem").filter({ hasText: email });
  await expect(person).toBeVisible();

  for (const width of [610, 667, 768, 912, 1280]) {
    await page.setViewportSize({ width, height: 1024 });
    await expect.poll(() => brokenWords(person), `${width} wide`).toEqual([]);
  }
  const [name, role] = [person.getByText("Alexander Fitzgerald"), person.getByText("Owner", { exact: true })];
  const [left, right] = [(await name.boundingBox())!, (await role.boundingBox())!];
  expect(right.x).toBeGreaterThan(left.x + left.width);
});

test.describe("on a tablet", () => {
  test.use(TABLET);

  test("an agent's buttons stay on its card", async ({ page, signIn }) => {
    await signIn();
    await page.goto("/agents");
    const card = page.getByRole("article").first();
    const copy = card.getByRole("button", { name: "Copy and edit" });
    await expect(copy).toBeVisible();
    const [edge, button] = [(await card.boundingBox())!, (await copy.boundingBox())!];
    expect(button.x + button.width).toBeLessThan(edge.x + edge.width);
  });
});

test.describe("on a phone", () => {
  test.use(PHONE);

  test("a long email in Settings can be read to the end", async ({ page, signIn }) => {
    const { email } = await signIn({ firstName: "Alexandria", lastName: "Montgomery-Castellanos" });
    await page.goto("/settings/account");
    const address = page.getByText(email);
    await address.scrollIntoViewIfNeeded();
    await expect(address).toBeInViewport({ ratio: 0.99 });
    await expect(page.getByText("Email", { exact: true })).toBeInViewport({ ratio: 0.99 });
  });

  test("an agent with a long name fits the screen", async ({ page, signIn }) => {
    const name = "Walk-in Cooler and Freezer Troubleshooter for Every Kitchen";
    await signIn();
    await page.goto("/agents");
    await page.getByRole("button", { name: "New agent" }).tap();
    const form = page.getByRole("dialog", { name: "New agent" });
    await form.getByLabel("Name").fill(name);
    await form.getByLabel(/^Goal and instructions/).fill("Start with the safe checks.");
    await form.getByRole("button", { name: "Create agent" }).tap();
    await expect(form).toBeHidden();

    const card = page.getByRole("article").filter({ hasText: name });
    await card.scrollIntoViewIfNeeded();
    await expect(card).toBeInViewport({ ratio: 0.99 });
  });

  test("search names a chat that is in a folder with a long name", async ({ page, setReply, signIn }) => {
    const question = "What does E34 mean on our combi oven?";
    await setReply({ to: question, title: "Combi oven error E34", steps: [{ text: "Check the drain first." }] });
    await signIn();
    await page.goto("/");
    await page.getByPlaceholder("Ask anything").fill(question);
    await page.getByRole("button", { name: "Send message" }).tap();
    await expect(page.getByText("Check the drain first.")).toBeVisible();

    await page.goto("/history");
    await page.getByRole("button", { name: "Actions for Combi oven error E34" }).tap();
    await page.getByRole("menuitem", { name: "Move to folder" }).tap();
    await page.getByRole("menuitem", { name: "New folder…" }).tap();
    const folder = page.getByRole("dialog", { name: "New folder" });
    await folder.getByPlaceholder("Folder name").fill("Bayside Kitchen, Jack London Square, all equipment");
    await folder.getByRole("button", { name: "Create" }).tap();
    await expect(page.getByRole("button", { name: /^Bayside Kitchen/ })).toBeVisible();

    await page.getByRole("button", { name: "Search chats" }).tap();
    const found = page.getByRole("dialog").getByText("Combi oven error E34");
    await expect(found).toBeVisible();
    expect((await found.boundingBox())!.width).toBeGreaterThan(100);
  });
});
