import { expect, test } from "../support/fixtures";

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
