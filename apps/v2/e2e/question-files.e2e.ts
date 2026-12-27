import type { Page } from "@playwright/test";

import { expect, test } from "./support/fixtures";

const asksForPhoto = [
  {
    tool: "askUserQuestion",
    input: { questions: [{ question: "Can you attach a photo of the rating plate?", type: "attachment" }] },
  },
  { text: "The form is ready for your photo." },
];

const photoIn = (page: Page) => page.getByRole("img", { name: "apple-icon.png" });

async function askAndAttachPhoto(page: Page, problem: string) {
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(problem);
  await page.getByPlaceholder("Ask anything").press("Enter");

  const picker = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach files", exact: true }).click();
  await (await picker).setFiles("app/apple-icon.png");
  await expect(photoIn(page)).toBeVisible();
}

test("a question's photo is still there after a look at another page", async ({ page, setReply, signIn }) => {
  const problem = "The fryer in my kitchen won't light.";
  const answer = "That rating plate is from a Pitco gas fryer.";
  await setReply({ to: problem, title: "Fryer won't light", steps: asksForPhoto });
  await setReply({ to: "(attached: apple-icon.png)", steps: [{ text: answer }] });
  await signIn();
  await askAndAttachPhoto(page, problem);

  await page.getByRole("button", { name: "Agents", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Agents", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Fryer won't light", exact: true }).click();
  await expect(photoIn(page)).toBeVisible();

  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByText(answer)).toBeVisible();
  await expect(page.getByRole("button", { name: "View apple-icon.png" })).toBeVisible();
});

test("a retry that asks something else leaves the first question's photo out", async ({
  browserName,
  page,
  setReply,
  signIn,
}) => {
  const problem = `The oven in my kitchen won't heat. Asked in ${browserName}.`;
  const color = "The pilot flame is a weak yellow.";
  const answer = "A yellow flame isn't getting enough air.";
  await setReply({ to: problem, steps: asksForPhoto });
  await setReply({ to: color, steps: [{ text: answer }] });
  await signIn();
  await askAndAttachPhoto(page, problem);

  await setReply({
    to: problem,
    steps: [
      {
        tool: "askUserQuestion",
        input: { questions: [{ question: "What color is the pilot flame?", type: "text" }] },
      },
      { text: "Tell me what you see." },
    ],
  });
  await page.getByText("The form is ready for your photo.").hover();
  await page.getByRole("button", { name: "Retry message" }).click();
  await page.getByPlaceholder("Type your answer").fill(color);
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByText(answer)).toBeVisible();
  await expect(page.getByRole("button", { name: "View apple-icon.png" })).toBeHidden();
});
