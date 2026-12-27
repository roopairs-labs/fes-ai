import { expect, test } from "../support/fixtures";

const KEYBOARD_PX = 336;

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test("a toast shows above the phone's keyboard", async ({ page, signIn }) => {
  let failUpload = () => {};
  const pressedSend = new Promise<void>((resolve) => (failUpload = resolve));
  await page.route("**/uploads/file**", async (route) => {
    await pressedSend;
    await route.fulfill({ status: 500, body: "{}", headers: { "access-control-allow-origin": "*" } });
  });
  await signIn();
  await page.goto("/");
  await page.locator("input[type=file]").first().setInputFiles("app/apple-icon.png");
  await page.getByPlaceholder("Ask anything").fill("The fryer won't light. This is its plate.");

  // A keyboard makes the visual viewport smaller, and nothing else.
  await page.evaluate((keyboard) => {
    const viewport = window.visualViewport!;
    Object.defineProperty(viewport, "height", { get: () => window.innerHeight - keyboard });
    viewport.dispatchEvent(new Event("resize"));
  }, KEYBOARD_PX);
  await page.getByRole("button", { name: "Send message" }).click();
  failUpload();

  const toast = page.getByRole("group", { name: "That didn't send. A file didn't upload." });
  await expect(toast).toBeVisible();
  const { y, height } = (await toast.boundingBox())!;
  expect(y + height).toBeLessThan(844 - KEYBOARD_PX);
});
