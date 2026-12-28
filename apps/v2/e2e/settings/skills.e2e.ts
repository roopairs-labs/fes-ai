import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

import { expect, test } from "../support/fixtures";
import { elsewhere } from "./helpers";

const LOGO = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

test("a skill is written, changed and switched off by keyboard", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/settings/skills");
  const newSkill = page.getByRole("button", { name: "New skill" });
  /* What's missing becomes part of a field's name. */
  const name = page.getByRole("textbox", { name: /^Name/ });
  const instructions = page.getByRole("textbox", { name: /^Instructions/ });

  await newSkill.press("Enter");
  await expect(name).toBeFocused();
  await page.getByRole("button", { name: "Cancel" }).press("Enter");
  await expect(newSkill).toBeFocused();

  await newSkill.press("Enter");
  await page.getByRole("button", { name: "Add skill" }).press("Enter");
  await expect(page.getByRole("main").getByRole("alert")).toHaveText([
    "Give the skill a name.",
    "Write what chats should do.",
  ]);
  await expect(name).toBeFocused();
  await name.fill("Weekly report");
  await page.getByRole("button", { name: "Add skill" }).press("Enter");
  await expect(instructions).toBeFocused();
  await instructions.fill("Wins, blockers, next week.");
  await page.getByRole("button", { name: "Add skill" }).press("Enter");
  await expect(page.getByText("Weekly report added.")).toBeVisible();
  await expect(newSkill).toBeFocused();

  const edit = page.getByRole("button", { name: "Edit Weekly report" });
  await edit.press("Enter");
  await expect(name).toBeFocused();
  await page.getByRole("button", { name: "Save" }).press("Enter");
  await expect(page.getByText("Weekly report saved.")).toBeVisible();
  await expect(edit).toBeFocused();

  const running = page.getByRole("switch", { name: "Weekly report", exact: true });
  await expect(running).toBeChecked();
  await running.press("Space");
  await expect(running).not.toBeChecked();
});

test("removing a ready-made skill says whether it can be added again", async ({ addPerson, page, request, signIn }) => {
  const person = await elsewhere(await signIn());
  const maker = await elsewhere(await addPerson());
  const staff = await elsewhere(await addPerson({ seat: "platform-admin" }));
  const upload = await request.post(await maker.mutation(api.integrations.generateUploadUrl, {}), {
    data: LOGO,
    headers: { "Content-Type": "image/png" },
  });
  const { storageId }: { storageId: Id<"_storage"> } = await upload.json();
  const skill = { name: "Belt sizes", author: "Kitchen Co", logoId: storageId, instructions: "Give the belt size." };
  const { id } = await maker.mutation(api.skills.create, skill);
  const asked = await staff.query(api.skills.getRequest, { id });
  await staff.mutation(api.skills.reviewRequest, { id, decision: "approve", updatedAt: asked?.updatedAt });
  await person.action(api.skillStore.install, { id });

  await page.goto("/settings/skills");
  await page.getByRole("button", { name: "Remove Belt sizes" }).click();
  await expect(page.getByRole("dialog", { name: "Remove Belt sizes?" })).toContainText(
    "Chats stop using it. You can add it again any time.",
  );
  await page.getByRole("button", { name: "Cancel" }).click();

  await maker.mutation(api.skills.update, { id, ...skill, instructions: "Give the belt size in inches." });
  await page.getByRole("button", { name: "Remove Unavailable skill" }).click();
  await expect(page.getByRole("dialog", { name: "Remove Unavailable skill?" })).toContainText(
    "Chats can't use it right now. You can only add it again if it becomes available again.",
  );
});
