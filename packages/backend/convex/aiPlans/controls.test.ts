import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import { as, connectPlan, setOwnConnections, setup, workspace, type T } from "./controls.fixtures";
import { usableToken } from "./refresh";
import { actionCtx, agreed, startStandIn, stubPlanEnv } from "./standIn.fixtures";

/* Pause and the workspace's own setting, for a connected plan. */

const OWNER = { userId: "ann", provider: "chatgpt" as const };
const plans = (t: T, who = "ann") => as(t, who).query(api.aiPlans.connections.list, {});
const chatgptOf = async (t: T, who = "ann") => (await plans(t, who)).find(({ provider }) => provider === "chatgpt");
const menu = async (t: T, who = "ann") => (await as(t, who).query(api.aiPlans.menu.list, {})).map((plan) => plan.provider);
const pause = (t: T, paused: boolean, who = "ann") =>
  as(t, who).mutation(api.aiPlans.connections.setPaused, { provider: "chatgpt", paused });
const rows = (t: T) => t.run((ctx) => ctx.db.query("aiPlanConnections").collect());
const inUse = (t: T, userId = "ann") => t.query(internal.aiPlans.connections.inUse, { userId, provider: "chatgpt" });
const models = (t: T) => t.query(internal.aiPlans.connections.models, OWNER);

beforeEach(() => stubPlanEnv("chatgpt,grok"));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a paused plan", () => {
  test("leaves the menu and refuses the server, and keeps its tokens for Resume", async () => {
    const t = setup();
    await connectPlan(t, "ann");
    const [before] = await rows(t);

    await pause(t, true);
    expect(await chatgptOf(t)).toMatchObject({ status: "connected", paused: true });
    expect(await menu(t)).toEqual([]);
    expect(await inUse(t)).toEqual({ problem: "paused" });
    expect(await models(t)).toEqual({ problem: "paused" });
    await expect(usableToken(actionCtx(t), OWNER)).rejects.toMatchObject({ problem: "paused" });
    expect((await rows(t))[0]!.state).toEqual(before!.state);

    await pause(t, false);
    expect(await chatgptOf(t)).not.toHaveProperty("paused");
    expect(await menu(t)).toEqual(["chatgpt"]);
    expect(await inUse(t)).toMatchObject({ id: before!._id });
  });

  test("stops a reply that is running at its next request, without asking the provider", async () => {
    const t = setup();
    const standIn = startStandIn();
    await connectPlan(t, "ann");
    const first = await usableToken(actionCtx(t), OWNER);
    await pause(t, true);
    await expect(usableToken(actionCtx(t), OWNER, { id: first.id })).rejects.toMatchObject({ problem: "paused" });
    expect(standIn.refreshed).toEqual([]);
  });

  test("is only ever the caller's own", async () => {
    const t = setup();
    await connectPlan(t, "ann");
    await connectPlan(t, "bob");
    await pause(t, true, "bob");
    expect(await chatgptOf(t, "ann")).not.toHaveProperty("paused");
    expect(await inUse(t, "ann")).toHaveProperty("id");
    expect(await inUse(t, "bob")).toEqual({ problem: "paused" });
  });

  test("two tabs end on the last press", async () => {
    const t = setup();
    await connectPlan(t, "ann");
    await Promise.all([pause(t, true), pause(t, true)]);
    expect(await chatgptOf(t)).toMatchObject({ paused: true });
    await pause(t, false);
    await pause(t, false);
    expect(await chatgptOf(t)).not.toHaveProperty("paused");
  });

  test("can still be disconnected", async () => {
    const t = setup();
    await connectPlan(t, "ann");
    await pause(t, true);
    await as(t, "ann").mutation(api.aiPlans.connections.disconnect, { provider: "chatgpt" });
    expect(await rows(t)).toEqual([]);
  });
});

describe("a workspace that doesn't allow people's own plans", () => {
  async function switchedOff() {
    const t = setup();
    await workspace(t, { olive: "owner", ann: "member", ada: "admin" });
    await connectPlan(t, "ann");
    await setOwnConnections(t, "olive", false);
    return t;
  }

  test("uses a member's connected plan no more, and deletes nothing", async () => {
    const t = await switchedOff();
    expect(await chatgptOf(t)).toMatchObject({ status: "connected", workspaceOff: true });
    expect(await menu(t)).toEqual([]);
    expect(await inUse(t)).toEqual({ problem: "workspace_off" });
    expect(await models(t)).toEqual({ problem: "workspace_off" });
    await expect(usableToken(actionCtx(t), OWNER)).rejects.toMatchObject({ problem: "workspace_off" });
    expect(await rows(t)).toHaveLength(1);

    await setOwnConnections(t, "olive", true);
    expect(await menu(t)).toEqual(["chatgpt"]);
    expect(await inUse(t)).toHaveProperty("id");
  });

  test("a member can't connect, and is told why", async () => {
    const t = await switchedOff();
    startStandIn();
    await expect(as(t, "ann").action(api.aiPlans.signIn.connect, agreed("grok"))).rejects.toThrow(
      "Your workspace turned off",
    );
    expect(await t.run((ctx) => ctx.db.query("aiPlanSignIns").collect())).toEqual([]);
    expect((await plans(t)).find(({ provider }) => provider === "grok")).toEqual({
      provider: "grok",
      status: "not_connected",
      workspaceOff: true,
    });
  });

  test("a sign-in that was waiting when it was switched off connects nothing", async () => {
    vi.useFakeTimers();
    const t = setup();
    await workspace(t, { olive: "owner", ann: "member" });
    const standIn = startStandIn();
    await as(t, "ann").action(api.aiPlans.signIn.connect, agreed("chatgpt"));
    standIn.signIn = "approved";
    await setOwnConnections(t, "olive", false);
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(20_000));
    expect(await rows(t)).toEqual([]);
    expect(standIn.polls).toBe(0);
    expect(await t.run((ctx) => ctx.db.query("aiPlanSignIns").collect())).toEqual([]);
  });

  test("an approval that lands after the switch is revoked, not kept", async () => {
    vi.useFakeTimers();
    const t = setup();
    await workspace(t, { olive: "owner", ann: "member" });
    const standIn = startStandIn();
    await as(t, "ann").action(api.aiPlans.signIn.connect, agreed("chatgpt"));
    standIn.signIn = "approved";
    standIn.beforeTokens = () => setOwnConnections(t, "olive", false);
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(20_000));
    expect(await rows(t)).toEqual([]);
    expect(standIn.revoked.length).toBeGreaterThan(0);
  });

  test("Disconnect still works", async () => {
    const t = await switchedOff();
    await as(t, "ann").mutation(api.aiPlans.connections.disconnect, { provider: "chatgpt" });
    expect(await rows(t)).toEqual([]);
  });

  test("leaves owners, admins and people in other workspaces as they were", async () => {
    const t = await switchedOff();
    await workspace(t, { zoe: "member" });
    for (const who of ["olive", "ada", "zoe"]) {
      await connectPlan(t, who);
      expect(await inUse(t, who)).toHaveProperty("id");
    }
  });

  test("changes nothing while plans and own keys are switched off", async () => {
    const t = await switchedOff();
    vi.stubEnv("FES_AI_PLANS", "");
    expect(await plans(t)).toEqual([]);
    expect(await as(t, "ann").query(api.modelKeys.menu.state, {})).toEqual({
      controls: false,
      workspaceOff: false,
      onOpenRouterKey: false,
      sharedKey: false,
      held: [],
    });
  });
});
