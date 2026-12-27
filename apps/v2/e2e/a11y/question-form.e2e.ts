import type { Locator, Page } from "@playwright/test";

import { expect, test as base } from "../support/fixtures";

const SITE = {
  header: "Site",
  question: "Which kitchen is this for?",
  type: "single",
  options: [{ label: "Oakland" }, { label: "Fremont" }],
};
const TRIED = {
  header: "Tried",
  question: "What have you tried?",
  type: "multi",
  options: [{ label: "Power cycle" }, { label: "Cleaned the coil" }],
};
const PHOTO = { header: "Photo", question: "Can you attach a photo?", type: "attachment" };
const MODEL = { header: "Model", question: "What is the model number?", type: "text" };

const test = base.extend<{
  /** Sends a message from the keyboard, has the model answer it with these
   *  questions, and waits for the form. The cursor stays in the message box
   *  unless `meanwhile` moves it. */
  ask: (message: string, questions: (typeof MODEL)[], meanwhile?: () => Promise<void>) => Promise<void>;
}>({
  ask: async ({ page, setReply, signIn }, provide) => {
    await provide(async (message, questions, meanwhile) => {
      await setReply({
        to: message,
        steps: [{ tool: "askUserQuestion", input: { questions } }, { text: "Over to you." }],
      });
      await signIn();
      await page.goto("/");
      await page.getByPlaceholder("Ask anything").fill(message);
      await page.getByPlaceholder("Ask anything").press("Enter");
      await meanwhile?.();
      await page.getByLabel("Dismiss and type your own reply").waitFor();
    });
  },
});

/* Each test goes through a form from start to end. That takes about 15
   seconds, and longer on a busy machine. */
test.describe.configure({ timeout: 60_000 });

test("a whole form is answered from the keyboard, and focus follows the questions", async ({ page, ask }) => {
  await ask("The walk-in cooler is warm.", [SITE, TRIED, PHOTO, MODEL], () => typeOn(page));
  const { keyboard } = page;
  const next = page.getByRole("button", { name: "Next" });

  const site = page.getByRole("radiogroup", { name: SITE.question });
  const kitchen = (name: string) => site.getByRole("radio", { name, exact: true });
  await expect(page.getByPlaceholder("Ask anything")).toHaveCount(0);
  await expect(site).toBeFocused();
  /* What a screen reader reads: the question and each answer to it, once. */
  await expect(site).toMatchAriaSnapshot(`
    - radiogroup "Which kitchen is this for?":
      - /children: equal
      - paragraph: Which kitchen is this for?
      - radio "Oakland"
      - radio "Fremont"
      - radio "Something else…"
  `);
  /* A caret left behind in the message box has Orca read the question again. */
  expect(await page.evaluate(() => getSelection()?.rangeCount)).toBe(0);

  await keyboard.press("Tab");
  await expect(kitchen("Oakland")).toBeFocused();
  await expect(kitchen("Oakland")).not.toBeChecked();
  await keyboard.press("ArrowDown");
  await expect(kitchen("Fremont")).toBeFocused();
  await expect(kitchen("Fremont")).toBeChecked();
  await keyboard.press("Tab");
  await expect(next).toBeFocused();
  await keyboard.press("Shift+Tab");
  await expect(kitchen("Fremont")).toBeFocused();

  /* On to the last option, back off it, and then into its box. */
  await keyboard.press("ArrowDown");
  await expect(kitchen("Something else…")).toBeChecked();
  await expect(kitchen("Something else…")).toBeFocused();
  await keyboard.press("ArrowUp");
  await expect(kitchen("Fremont")).toBeChecked();
  await keyboard.press("ArrowDown");
  await keyboard.press("Tab");
  await expect(site.getByRole("textbox", { name: "Something else…" })).toBeFocused();
  await keyboard.type("The food truck");
  await expect(kitchen("Something else…")).toBeChecked();
  await keyboard.press("Enter");

  const tried = page.getByRole("group", { name: TRIED.question });
  const fix = (name: string) => tried.getByRole("checkbox", { name, exact: true });
  await expect(tried).toBeFocused();
  for (const name of ["Power cycle", "Cleaned the coil", "Something else…"]) {
    await keyboard.press("Tab");
    await expect(fix(name)).toBeFocused();
    await keyboard.press("Space");
    await expect(fix(name)).toBeChecked();
  }
  await keyboard.press("Tab");
  await expect(tried.getByRole("textbox", { name: "Something else…" })).toBeFocused();
  await keyboard.type("Called the installer");
  await fix("Power cycle").press("Space");
  await expect(fix("Power cycle")).not.toBeChecked();
  await next.press("Enter");

  const photo = page.getByRole("group", { name: PHOTO.question });
  await expect(photo).toBeFocused();
  await photo
    .locator("input[type=file]")
    .setInputFiles({ name: "door.txt", mimeType: "text/plain", buffer: Buffer.from("Not the photo") });
  await photo.getByRole("button", { name: "Remove door.txt" }).press("Enter");
  await expect(photo).toBeFocused();
  await next.press("Enter");

  const model = page.getByRole("textbox", { name: MODEL.question });
  await expect(model).toBeFocused();
  await page.getByRole("button", { name: "Back" }).press("Enter");
  await expect(photo).toBeFocused();
  await next.press("Enter");
  await expect(model).toBeFocused();
  await keyboard.type("WIC-4");
  await keyboard.press("Enter");

  await expect(
    page.getByText(
      "Site: The food truck Tried: Cleaned the coil; Called the installer Photo: (no files attached) Model: WIC-4",
    ),
  ).toBeVisible();
  await expect(page.getByPlaceholder("Ask anything")).toBeFocused();
});

test("with a mouse, Next waits for an answer and Something else goes on into its box", async ({ page, ask }) => {
  const search = page.getByRole("dialog").getByRole("textbox");
  await ask("The ice machine leaks.", [SITE, TRIED], async () => {
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await search.fill("ice");
  });
  /* A question that comes while someone types elsewhere leaves them there. */
  await page.keyboard.type(" machine");
  await expect(search).toHaveValue("ice machine");
  await expect(search).toBeFocused();

  /* One that is waiting when the page opens takes focus. */
  await page.reload();
  const site = page.getByRole("radiogroup", { name: SITE.question });
  await comeToRest(site);

  /* Next is dimmed, and stays as it is under the mouse. */
  const next = page.getByRole("button", { name: "Next" });
  const look = () => next.screenshot({ animations: "disabled" });
  await expect(next).toBeDisabled();
  const dimmed = await look();
  await next.hover();
  await page.mouse.down();
  expect(dimmed.equals(await look())).toBe(true);
  await page.mouse.up();
  await expect(page.getByText("1 of 2 · Site")).toBeVisible();

  const first = site.getByRole("radio", { name: "Oakland" });
  await first.click();
  await expect(next).toBeEnabled();
  expect(await focusContrast(first)).toBe(1);

  /* On the words, as people do. The option is see-through and lies over them,
     so an ordinary click would wait for it to go. A forced one doesn't wait
     for the form to stop moving either, hence comeToRest. */
  await site.getByText("Something else…").click({ force: true });
  await expect(site.getByRole("textbox")).toBeFocused();
  await page.keyboard.type("The food truck");
  await next.click();
  const tried = page.getByRole("group", { name: TRIED.question });
  await comeToRest(tried);
  await tried.getByText("Something else…").click({ force: true });
  await expect(tried.getByRole("textbox")).toBeFocused();

  await page.getByRole("button", { name: "Back" }).click();
  await comeToRest(site);
  await site.getByRole("textbox").click();
  await expect(site.getByRole("textbox")).toBeFocused();
});

test("an answer that fails to send can be changed and sent again", async ({ page, ask }) => {
  await ask("The fryer trips the breaker.", [MODEL, SITE], () =>
    page.evaluate(() => {
      const mark = ({ target }: Event) => target instanceof Element && target.setAttribute("data-scrolled", "");
      document.addEventListener("scroll", mark, true);
    }),
  );
  const model = page.getByRole("textbox", { name: MODEL.question });
  const site = page.getByRole("radiogroup", { name: SITE.question });
  const done = page.getByRole("button", { name: "Done" });
  await comeToRest(model);
  /* Two bytes a letter, and the server refuses a message over 1,000,000. */
  await model.fill("é".repeat(500_001));
  await model.press("Enter");
  await comeToRest(site);
  /* Neither question scrolled the form when it took focus. */
  await expect(page.locator("[data-scrolled]", { has: page.locator("form") })).toHaveCount(0);

  await site.getByRole("radio", { name: "Oakland" }).press("Space");
  await done.press("Enter");
  await expect(page.getByText("This message is too long to send.")).toBeVisible();
  await expect(done).toBeFocused();

  await page.getByRole("button", { name: "Back" }).press("Enter");
  await model.fill("FRY-2");
  await model.press("Enter");
  await done.press("Enter");
  await expect(page.getByPlaceholder("Ask anything")).toBeFocused();
});

for (const colorScheme of ["light", "dark"] as const) {
  test.describe(`in ${colorScheme} mode`, () => {
    test.use({ colorScheme });

    test("focus is easy to see on an option and in both text boxes", async ({ page, ask }) => {
      /* The cursor is out of the message box, as after a click on an empty
         part of the page. The question takes focus from there too. */
      await ask(`The dish machine is cold, ${colorScheme}.`, [SITE, MODEL], () =>
        page.getByPlaceholder("Ask anything").blur(),
      );
      await expect(page.getByRole("radiogroup", { name: SITE.question })).toBeFocused();
      const first = page.getByRole("radio", { name: "Oakland" });
      const other = page.getByRole("radio", { name: "Something else…" });
      const box = page.getByRole("textbox", { name: "Something else…" });
      const model = page.getByRole("textbox", { name: MODEL.question });
      await page.keyboard.press("Tab");
      expect(await focusContrast(first)).toBeGreaterThanOrEqual(3);
      await page.getByRole("radio", { name: "Fremont" }).press("ArrowDown");
      expect(await focusContrast(other)).toBeGreaterThanOrEqual(3);
      await box.press("x");
      expect(await focusContrast(box)).toBeGreaterThanOrEqual(3);
      await box.press("Enter");
      await model.press("x");
      expect(await focusContrast(model)).toBeGreaterThanOrEqual(3);
    });
  });
}

/** Presses a key the moment a choice takes focus, as someone still typing does.
 *  The message box is on its way out by then, and would take the focus along. */
async function typeOn(page: Page): Promise<void> {
  await page.evaluate(() => {
    document.addEventListener("focusin", function press({ target }) {
      if (!(target instanceof Element) || !target.matches("[role=radiogroup]")) return;
      document.removeEventListener("focusin", press);
      setTimeout(() => target.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true })));
    });
  });
}

/** Waits until a control that has focus has been still for 20 frames. The two
 *  that Playwright waits for are not enough: when a row grows, the form only
 *  starts to follow it a few frames later. */
async function comeToRest(control: Locator): Promise<void> {
  await expect(control).toBeFocused();
  await control.evaluate(async (element) => {
    let last = "";
    for (let still = 0; still < 20; still++) {
      await new Promise(requestAnimationFrame);
      const place = JSON.stringify(element.getBoundingClientRect());
      if (place !== last) still = 0;
      last = place;
    }
  });
}

/** How far focus stands out: the contrast between the same pixels with and
 *  without it, for the weakest pixel of a line drawn all the way round. */
async function focusContrast(control: Locator): Promise<number> {
  await comeToRest(control);
  const { x, y, width, height } = (await control.boundingBox())!;
  const shoot = async () => {
    const clip = { x: x - 4, y: y - 4, width: width + 8, height: height + 8 };
    const png = await control.page().screenshot({ clip, scale: "css", animations: "disabled" });
    return png.toString("base64");
  };
  const focused = await shoot();
  await control.blur();
  const resting = await shoot();
  return control.page().evaluate(
    async ({ shots, line }) => {
      const [before, after] = await Promise.all(
        shots.map(async (shot) => {
          const bytes = Uint8Array.from(atob(shot), (char) => char.charCodeAt(0));
          const image = await createImageBitmap(new Blob([bytes]));
          const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height });
          const context = canvas.getContext("2d")!;
          context.drawImage(image, 0, 0);
          const { data } = context.getImageData(0, 0, image.width, image.height);
          return Array.from({ length: data.length / 4 }, (_, pixel) => {
            const [red, green, blue] = [0, 1, 2].map((channel) => {
              const value = data[pixel * 4 + channel] / 255;
              return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
          });
        }),
      );
      const contrast = before.map((light, pixel) => {
        const [dark, bright] = [light, after[pixel]].sort((a, b) => a - b);
        return (bright + 0.05) / (dark + 0.05);
      });
      return contrast.sort((a, b) => b - a)[line];
    },
    { shots: [resting, focused], line: Math.round(2 * (width + height)) },
  );
}
