import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

import { actAs } from "../orders/team";
import { interceptConvex } from "../support/convex-traffic";
import { expect, test } from "../support/fixtures";
import { TRACKER_KEY, TRACKER_URL } from "../support/tracker";

const LOGO = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

test("only the apps and skills an agent may use can be tagged in its chats", async ({ addPerson, page, request, setReply, signIn }, { project }) => {
  const asked = `what is open, ${project.name}?`;
  const edited = `what is late, ${project.name}?`;
  await setReply({ to: asked, steps: [{ text: "Two work orders." }] });
  await setReply({ to: edited, steps: [{ text: "Nothing is late." }] });
  const convex = await interceptConvex(page);
  const owner = await actAs(await signIn());
  for (const name of ["Oak Street", "Pine Street"]) {
    await owner.mutation(api.mcpServers.addServer, {
      name,
      url: `${TRACKER_URL}/mcp`,
      headers: [{ key: "Authorization", value: `Bearer ${TRACKER_KEY}` }],
    });
  }
  const staff = await actAs(await addPerson({ seat: "platform-admin" }));
  for (const name of ["Belt sizes", "Coil charts"]) {
    const upload = await request.post(await owner.mutation(api.integrations.generateUploadUrl, {}), {
      data: LOGO,
      headers: { "Content-Type": "image/png" },
    });
    const { storageId }: { storageId: Id<"_storage"> } = await upload.json();
    const { id } = await owner.mutation(api.skills.create, { name, author: "Kitchen Co", logoId: storageId, instructions: name });
    const asked = await staff.query(api.skills.getRequest, { id });
    await staff.mutation(api.skills.reviewRequest, { id, decision: "approve", updatedAt: asked?.updatedAt });
    await owner.action(api.skillStore.install, { id });
  }
  await owner.mutation(api.agents.createAgent, {
    name: "Oak Crew",
    instructions: "Look after Oak Street.",
    tools: { builtin: [], integrations: ["Oak Street"] },
    skills: ["Belt sizes"],
    permissions: { mode: "ask_before_actions" },
    trigger: { kind: "chat" },
  });

  await page.goto("/");
  const message = page.getByPlaceholder("Ask anything");
  const oak = page.getByRole("menuitem", { name: "Oak Street" });
  const pine = page.getByRole("menuitem", { name: "Pine Street" });
  const belts = page.getByRole("menuitem", { name: "Belt sizes" });
  const coils = page.getByRole("menuitem", { name: "Coil charts" });
  await message.pressSequentially("@");
  await expect(oak).toBeVisible();
  await expect(pine).toBeVisible();
  await expect(coils).toBeVisible();

  /* Tagged first, and then the agent is picked. */
  await message.fill(`@Oak Street @Pine Street @Belt sizes @Coil charts ${asked}`);
  await page.getByRole("button", { name: "Choose an agent" }).click();
  await page.getByRole("menuitem", { name: "Oak Crew" }).click();
  await expect(page.getByRole("button", { name: /^Agent: Oak Crew/ })).toBeVisible();
  await message.press("Enter");
  await expect(page.getByText("Two work orders.")).toBeVisible();

  /* In the agent's chat. */
  await message.pressSequentially("@");
  await expect(oak).toBeVisible();
  await expect(pine).toHaveCount(0);
  await expect(belts).toBeVisible();
  await expect(coils).toHaveCount(0);
  await message.fill("");
  /* The menu is opened afresh for each list. */
  const openList = async (list: string) => {
    await expect(page.getByRole("menu")).toHaveCount(0);
    await page.getByRole("button", { name: /^Attach files/ }).click();
    await page.getByRole("menuitem", { name: list }).click();
  };
  const close = async () => {
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
  };
  await openList("Integrations");
  await expect(oak).toBeVisible();
  await expect(pine).toHaveCount(0);
  await close();
  await openList("Skills");
  await expect(belts).toBeVisible();
  await expect(coils).toHaveCount(0);
  await close();

  await page.getByText(asked).hover();
  await page.getByRole("button", { name: "Edit message" }).click();
  await page.getByRole("textbox", { name: "Edit message" }).fill(`@Pine Street @Oak Street @Coil charts @Belt sizes ${edited}`);
  await page.keyboard.press("Enter");
  await expect(page.getByText("Nothing is late.")).toBeVisible();

  const tags = [
    ...convex.sent(api.messages.sendUserMessage),
    ...convex.sent(api.messages.updateUserMessage),
  ].map(({ integrations, skills }) => [...(integrations ?? []), ...(skills ?? [])].map(({ name }) => name));
  expect(tags).toEqual([
    ["Oak Street", "Belt sizes"],
    ["Oak Street", "Belt sizes"],
  ]);
});
