import { expect, test } from "./support/fixtures";

test("a question's photo is still there after a look at another page", async ({ page, setReply, signIn }) => {
  const problem = "The fryer in my kitchen won't light.";
  const answer = "That rating plate is from a Pitco gas fryer.";
  await setReply({
    to: problem,
    title: "Fryer won't light",
    steps: [
      {
        tool: "askUserQuestion",
        input: { questions: [{ question: "Can you attach a photo of the rating plate?", type: "attachment" }] },
      },
      { text: "The form is ready for your photo." },
    ],
  });
  await setReply({ to: "(attached: apple-icon.png)", steps: [{ text: answer }] });
  await signIn();
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(problem);
  await page.getByPlaceholder("Ask anything").press("Enter");

  const picker = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach files", exact: true }).click();
  await (await picker).setFiles("app/apple-icon.png");
  const photo = page.getByRole("img", { name: "apple-icon.png" });
  await expect(photo).toBeVisible();

  await page.getByRole("button", { name: "Agents", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Agents", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Fryer won't light", exact: true }).click();
  await expect(photo).toBeVisible();

  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByText(answer)).toBeVisible();
  await expect(page.getByRole("button", { name: "View apple-icon.png" })).toBeVisible();
});
