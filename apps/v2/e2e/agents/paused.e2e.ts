import { api } from "@whirl/backend/convex/_generated/api";

import { actAs } from "../orders/team";
import { expect, test } from "../support/fixtures";

test("the form for an agent says which skills and servers chats can't use", async ({ page, signIn }) => {
  const owner = await actAs(await signIn());
  const server = await owner.mutation(api.mcpServers.addServer, { name: "Shop Directory", url: "https://fes.directory/mcp" });
  await owner.mutation(api.mcpServers.setServerEnabled, { id: server, enabled: false });
  const skill = await owner.mutation(api.customSkills.addSkill, { name: "Quote format", instructions: "Put the total first." });
  await owner.mutation(api.customSkills.addSkill, { name: "Weekly report", instructions: "Three lines." });
  await owner.mutation(api.customSkills.setSkillEnabled, { id: skill, enabled: false });

  await page.goto("/agents");
  await page.getByRole("button", { name: "New agent" }).click();
  const form = page.getByRole("dialog", { name: "New agent" });
  const skills = form.getByRole("group", { name: "Skills" });
  const servers = form.getByRole("group", { name: "Integrations" });
  await expect(skills.getByRole("button")).toHaveText(["Weekly report", "Quote format (paused)"]);
  await expect(servers.getByRole("button")).toHaveText(["Shop Directory (paused)"]);

  await form.getByPlaceholder("Walk-in Cooler Helper").fill("Cooler Desk");
  await form.getByPlaceholder(/^e\.g\. Help our kitchen/).fill("Ask which store first.");
  await skills.getByRole("button", { name: "Quote format (paused)" }).click();
  await form.getByRole("button", { name: "Create agent" }).click();
  await expect(form).toHaveCount(0);

  await owner.mutation(api.customSkills.removeSkill, { id: skill });
  await page.getByRole("button", { name: "Edit Cooler Desk" }).click();
  const edited = page.getByRole("dialog", { name: "Edit Cooler Desk" }).getByRole("group", { name: "Skills" });
  await expect(edited.getByRole("button")).toHaveText(["Weekly report", "Quote format (not available)"]);
});
