// @ts-expect-error Bun provides this module to its runner, not the app's tsconfig.
import { describe, expect, test } from "bun:test";

import { buildCommands, type CommandMenuContext } from "@/components/composer-command-menu";
import { effectiveGates } from "@/lib/composer-gates";
import { CHAT_MODELS } from "@/lib/models";
import { isModelLocked, NO_PLAN_LOCKS, planLocks, type PlanLocks } from "@/lib/plan-locks";

const ALL: PlanLocks = {
  thinking: true,
  search: true,
  images: true,
  largeModels: true,
  largeUploads: true,
  compaction: true,
  connectedApps: true,
  customServers: true,
  skills: true,
  artifacts: true,
  memory: true,
  lockedChats: true,
};
const only = (capability: keyof PlanLocks): PlanLocks => ({ ...NO_PLAN_LOCKS, [capability]: true });

describe("what a plan locks", () => {
  test("nothing until the deployment says a capability is paid", () => {
    expect(planLocks(undefined, false)).toEqual(NO_PLAN_LOCKS);
    expect(planLocks(NO_PLAN_LOCKS, false)).toEqual(NO_PLAN_LOCKS);
  });

  test("nothing for a paid plan or one not known yet", () => {
    expect(planLocks(ALL, true)).toEqual(NO_PLAN_LOCKS);
    expect(planLocks(ALL, null)).toEqual(NO_PLAN_LOCKS);
  });

  test("exactly the switched-on capabilities for a free plan", () => {
    expect(planLocks(only("search"), false)).toEqual(only("search"));
  });
});

describe("locked models", () => {
  const restricted = new Set(["Auto", "Max", "Image"]);

  test("the image switch applies even when that tier is unrestricted in the console", () => {
    expect(isModelLocked("Image", { locks: only("images"), restricted: new Set(), paints: true })).toBe(true);
  });

  test("larger models and pictures lock apart", () => {
    const larger = { locks: only("largeModels"), restricted };
    expect(isModelLocked("Max", { ...larger, paints: false })).toBe(true);
    expect(isModelLocked("Image", { ...larger, paints: true })).toBe(false);

    const images = { locks: only("images"), restricted };
    expect(isModelLocked("Max", { ...images, paints: false })).toBe(false);
    expect(isModelLocked("Image", { ...images, paints: true })).toBe(true);
  });

  test("a tier the console left open stays open", () => {
    expect(isModelLocked("Basic", { locks: ALL, restricted, paints: false })).toBe(false);
  });

  test("a catalog model is paid only while its switch is on", () => {
    const catalog = "anthropic/claude-sonnet";
    expect(isModelLocked(catalog, { locks: NO_PLAN_LOCKS, restricted, paints: false })).toBe(false);
    expect(isModelLocked(catalog, { locks: only("largeModels"), restricted, paints: false })).toBe(true);
    expect(isModelLocked(catalog, { locks: only("images"), restricted, paints: true })).toBe(true);
  });
});

describe("what a send carries", () => {
  const heavy = CHAT_MODELS.find((model) => model.key === "Max");
  const chosen = { search: true, thinking: "high" } as const;

  test("the person's choice when nothing is locked", () => {
    expect(effectiveGates(heavy, chosen, NO_PLAN_LOCKS)).toEqual(chosen);
  });

  test("each lock turns off only its own gate", () => {
    expect(effectiveGates(heavy, chosen, only("search"))).toEqual({ search: false, thinking: "high" });
    expect(effectiveGates(heavy, chosen, only("thinking"))).toEqual({ search: true, thinking: "none" });
  });
});

describe("the / menu", () => {
  const context: CommandMenuContext = {
    model: "Max",
    setModel: () => {},
    searchAvailable: true,
    searchOn: false,
    setSearchOn: () => {},
    thinking: "low",
    setThinking: () => {},
    models: CHAT_MODELS,
    favorites: new Set(),
    isPaid: false,
    locked: () => false,
    locks: NO_PLAN_LOCKS,
    onFreeTier: false,
    integrations: [],
    skills: [],
    images: [],
    openBilling: () => {},
    onCompact: () => {},
  };
  const upgrades = (locks: PlanLocks) =>
    buildCommands(
      { ...context, locks },
      { mentionsFirst: false, searching: false, thinkingOpen: false, onToggleThinking: () => {} },
    )
      .filter((command) => command.locked)
      .map((command) => command.id);

  test("asks a free plan to upgrade for nothing that isn't switched on", () => {
    expect(upgrades(NO_PLAN_LOCKS)).toEqual([]);
  });

  test("asks for exactly what is", () => {
    expect(upgrades(only("compaction"))).toEqual(["thread:compact"]);
    expect(upgrades(only("thinking"))).toEqual(["gate:thinking"]);
    expect(upgrades(only("search"))).toEqual(["gate:search"]);
  });
});
