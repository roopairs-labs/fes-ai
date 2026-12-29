// @ts-expect-error Bun provides this module to its runner, not the app's tsconfig.
import { expect, test } from "bun:test";

import { CHAT_MODELS } from "@/lib/models";
import { NO_PLAN_LOCKS } from "@/lib/plan-locks";
import { buildCommands, type CommandMenuContext } from "./composer-command-menu";

/* On the shared key one model serves every reply, so the "/" menu must not
   offer a choice that changes nothing. */

const noop = () => {};

function commandIds(over: Partial<CommandMenuContext>, thinkingOpen = false) {
  const context: CommandMenuContext = {
    model: "Max",
    setModel: noop,
    searchAvailable: true,
    searchOn: false,
    setSearchOn: noop,
    thinking: "low",
    setThinking: noop,
    models: CHAT_MODELS,
    favorites: new Set(),
    isPaid: null,
    locked: () => false,
    locks: NO_PLAN_LOCKS,
    onFreeTier: false,
    integrations: [{ serverId: "s1", name: "Gmail", logoUrl: null }],
    skills: [],
    images: [],
    openBilling: noop,
    onCompact: noop,
    onLock: noop,
    ...over,
  };
  return buildCommands(context, {
    mentionsFirst: false,
    searching: false,
    thinkingOpen,
    onToggleThinking: noop,
  }).map((command) => command.id);
}

test("with your own key the menu offers models and thinking", () => {
  const ids = commandIds({}, true);
  expect(ids).toContain("model:Max");
  expect(ids).toContain("gate:thinking");
  expect(ids).toContain("gate:thinking:low");
});

test("on the free plan it leaves out models and thinking, and keeps the rest", () => {
  expect(commandIds({ model: "Fast", onFreeTier: true }, true)).toEqual([
    "thread:compact",
    "gate:search",
    "thread:lock",
    "integration:s1",
  ]);
});
