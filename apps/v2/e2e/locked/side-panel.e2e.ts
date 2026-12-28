import { expect, test } from "../support/fixtures";
import { lockChat, PASSWORD, pickInChatMenu } from "./helpers";

test("locking a chat closes what was open beside it", async ({ browserName, page, setReply, signIn }) => {
  const question = `Who fixes ice machines near 94539? Asked in ${browserName}.`;
  const title = "Ice machine repair";
  await setReply({
    to: question,
    title,
    /* The map only opens by itself while the reply is still going. */
    steps: [
      { tool: "search_companies", input: { zip: "94539" } },
      { wait: 3_000, text: "Start with the closest one." },
    ],
  });
  await signIn();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await expect(page.getByText("Start with the closest one.")).toBeVisible();
  await expect(page.getByRole("button", { name: `Actions for ${title}` })).toBeAttached();

  const map = page.getByRole("complementary", { name: "Map" });
  await expect(map).toBeVisible();

  await lockChat(page);
  await expect(page.getByText("Start with the closest one.")).toBeVisible();
  await expect(map).toHaveCount(0);

  await pickInChatMenu(page, title, "Lock now");
  await expect(page.getByRole("heading", { name: "This chat is locked" })).toBeVisible();
  await expect(page.getByRole("complementary")).toHaveCount(1);

  await page.getByRole("main").getByRole("button", { name: "Unlock" }).click();
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  /* The button waits until the chat's lock has loaded. Enter does nothing before that. */
  await page.getByRole("dialog").getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(page.getByText("Start with the closest one.")).toBeVisible();
  await expect(map).toHaveCount(0);
});
