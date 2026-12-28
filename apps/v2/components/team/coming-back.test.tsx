// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterEach, describe, expect, test } from "bun:test";

import type { AccessRequestRow, Placement, WorkspaceOption } from "@/lib/team-api";
import { mountInTest } from "./mount-in-test";
import { AccessRequestCard } from "./team-parts";

/* A request from someone who left a workspace that only they were in. */

const ID = "diner" as WorkspaceOption["workspaceId"];
const LEFT = "They left Sam's Diner , where they were the only person.";

const request = (leftEmpty: AccessRequestRow["leftEmpty"]): AccessRequestRow => ({
  requestId: "r1" as never,
  email: "sam@diner.test",
  name: "Sam",
  company: "Sam's Diner",
  role: null,
  note: null,
  status: "pending",
  decidedAt: null,
  createdAt: 1,
  leftEmpty,
});

const workspace = (fields: Partial<WorkspaceOption> = {}): WorkspaceOption => ({
  workspaceId: ID,
  name: "Sam's Diner",
  kind: "company",
  hasOwner: false,
  ownerEmail: null,
  memberCount: 0,
  memberCountCapped: false,
  createdAt: 1,
  ...fields,
});

let page: Awaited<ReturnType<typeof mountInTest>> | null = null;
afterEach(async () => {
  await page?.unmount();
  page = null;
});

async function show(leftEmpty: AccessRequestRow["leftEmpty"], workspaces: WorkspaceOption[]) {
  const decided: (Placement | undefined)[] = [];
  const card = (left: AccessRequestRow["leftEmpty"], options: WorkspaceOption[]) => (
    <AccessRequestCard
      request={request(left)}
      workspaces={options}
      onDecide={(_decision, placement) => decided.push(placement)}
    />
  );
  page = await mountInTest(card(leftEmpty, workspaces));
  return { page, decided, update: page.render, card };
}

describe("someone coming back to a workspace only they were in", () => {
  test("the card says so and starts on that workspace, as an admin", async () => {
    const { page, decided } = await show({ workspaceId: ID, name: "Sam's Diner" }, [workspace()]);
    expect(page.text()).toContain(LEFT);
    expect(page.text()).toContain("make them its owner under Workspaces without an owner.");
    expect(page.text().match(/Sam's Diner \(Empty\)/g)).toHaveLength(1);
    await page.press("Approve");
    expect(decided).toEqual([{ kind: "existing_workspace", workspaceId: ID, role: "admin" }]);
  });

  test("also when that workspace isn't on a page that has loaded", async () => {
    const { page, decided } = await show({ workspaceId: ID, name: "Sam's Diner" }, []);
    expect(page.text()).toContain("Sam's Diner (Empty)");
    await page.press("Approve");
    expect(decided).toEqual([{ kind: "existing_workspace", workspaceId: ID, role: "admin" }]);
  });

  test("once someone else is in it, the card starts on a new company like any other", async () => {
    const { page, decided, update, card } = await show({ workspaceId: ID, name: "Sam's Diner" }, [workspace()]);
    await update(card(null, [workspace({ memberCount: 1, hasOwner: true })]));
    expect(page.text()).not.toContain("They left");
    await page.press("Approve as owner");
    expect(decided).toEqual([{ kind: "new_workspace", name: "Sam's Diner" }]);
  });

  test("anyone else starts on a new company, and nothing is said", async () => {
    const { page, decided } = await show(null, [workspace()]);
    expect(page.text()).not.toContain("They left");
    await page.press("Approve as owner");
    expect(decided).toEqual([{ kind: "new_workspace", name: "Sam's Diner" }]);
  });
});
