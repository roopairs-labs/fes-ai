import { api } from "@whirl/backend/convex/_generated/api";

import { actAs } from "./orders/team";
import { expect, test } from "./support/fixtures";

test("a member who sends too fast is told why, and keeps what they typed", async ({ page, signIn }) => {
  const member = await signIn();
  const server = await actAs(member);
  for (let sent = 0; sent < 20; sent++) {
    await server.mutation(api.messages.sendUserMessage, { content: `Note ${sent + 1}` });
  }

  await page.goto("/");
  const box = page.getByPlaceholder("Ask anything");
  await box.fill("One more thing");
  await box.press("Enter");

  await expect(
    page.getByText("You're sending messages too quickly. Please wait a moment and try again."),
  ).toBeVisible();
  await expect(box).toHaveValue("One more thing");
});
