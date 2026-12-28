import { expect, test } from "./support/fixtures";
import { PERSON_COOKIE, personCookie } from "./support/clerk-browser";
import { baseURL } from "./support/server";

const before = process.env.LEAVE_BEFORE === "1";
const renders = `${process.env.HOME}/.capy/artifacts/captain-fes-ai-captain/renders/FESA-95`;
const sizes = {
  desktop: { viewport: { width: 1280, height: 800 } },
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
};

for (const [size, device] of Object.entries(sizes)) {
  test.describe(size, () => {
    test.use(device);
    test("leaving changes the seat but not the member's saved chat", async ({
      addPerson, browserName, context, page, setReply, signIn,
    }) => {
      const old = await addPerson({ firstName: "Ana", lastName: "Moonbeam" });
      const sam = await signIn({ seat: "member", workspaceId: old.workspaceId! });
      const second = await addPerson({ firstName: "Pilar", lastName: "Ortiz" });
      const as = async (person: typeof sam) =>
        context.addCookies([{ name: PERSON_COOKIE, value: personCookie(person), url: baseURL }]);
      const title = "Test kitchen maintenance";
      const question = `When do I clean the demo coil? ${browserName} ${size} ${Date.now()}`;
      const answer = "Clean the demo coil on Friday.";
      await setReply({ to: question, title, steps: [{ text: answer }] });
      await page.goto("/");
      await page.getByPlaceholder("Ask anything").fill(question);
      await page.getByRole("button", { name: "Send message" }).click();
      await expect(page.getByText(answer)).toBeVisible();
      const saved = page.url();
      expect(saved).toContain("/thread/");

      await as(second);
      await page.goto("/settings/members");
      const form = page.getByRole("form", { name: "Invite someone" });
      await form.getByLabel("Email").fill(sam.email);
      await page.getByRole("button", { name: "Create invite link" }).click();
      await expect(page.getByLabel("Invite link")).toBeVisible();

      await as(old);
      await page.goto("/settings/members");
      await page.getByRole("button", { name: "Remove Sam Rivera" }).click();
      const removal = page.getByRole("dialog", { name: "Remove from team?" });
      await expect(removal).toContainText("This also disconnects their apps.");
      await page.screenshot({ path: `${renders}/${before ? "before" : "after"}-remove-${browserName}-${size}.png` });
      await removal.getByRole("button", { name: "Cancel" }).click();

      await as(sam);
      await page.goto("/settings/members");
      await page.getByRole("button", { name: "Leave", exact: true }).click();
      const leaving = page.getByRole("dialog", { name: "Leave workspace" });
      await expect(leaving).toContainText(before ? "including your own chats" : "Your own saved chats stay in your account.");
      await page.screenshot({ path: `${renders}/${before ? "before" : "after"}-leave-${browserName}-${size}.png` });
      if (before) return;

      await leaving.getByRole("button", { name: "Leave", exact: true }).click();
      await page.getByRole("button", { name: "Join Ortiz Restaurants" }).click();
      await page.goto(saved);
      await expect(page.getByText(answer)).toBeVisible();
      if (size === "desktop") {
        await expect(page.getByRole("button", { name: title, exact: true })).toBeVisible();
      }
    });
  });
}
