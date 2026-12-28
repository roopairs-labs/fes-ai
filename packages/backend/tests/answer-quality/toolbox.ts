import type { Tool } from "ai";

import { fixtureTransport } from "../../../connectors/test/fixture-transport";
import { findBuiltinSkill, withBuiltinSkills } from "../../convex/builtinSkills";
import type { FesClient } from "../../convex/fes/client";
import { createLocatorTool, type LocatorDeps } from "../../convex/fes/locator";
import { LOCATOR_TOOL_NAME, type LocatorResult } from "../../convex/fes/locatorTypes";
import type { FesResult } from "../../convex/fes/schemas";
import { createFesTools } from "../../convex/fes/tools";
import { createLoadSkillTool, LOAD_SKILL_NAME } from "../../convex/inference/skills";
import type { StoreSearchResult } from "../../convex/storeSearch/types";
import { recordedGeocoder } from "./places";
import type { DirectoryRequest } from "./recordings";
import { madeUpStoreSearch } from "./stores";

export type SavedResult = FesResult | LocatorResult | StoreSearchResult;

export type Toolbox = {
  tools: Record<string, Tool>;
  /** What each call saved for the cards, by tool call id. */
  saved: Map<string, SavedResult>;
};

/** The app's own tools for one turn: the directory, the manufacturer
 *  locators, the playbooks and the store search. `said` is what the person
 *  wrote, and `requests` collects what leaves the app. */
export function createToolbox(directory: FesClient, { said, requests }: { said: readonly string[]; requests: DirectoryRequest[] }): Toolbox {
  const saved = new Map<string, SavedResult>();
  const save = async (write: { toolCallId: string; result?: SavedResult }) => {
    if (write.result) saved.set(write.toolCallId, write.result);
  };
  return {
    saved,
    tools: {
      ...createFesTools({ client: directory, onPhase: save, geo: recordedGeocoder }),
      [LOCATOR_TOOL_NAME]: createLocatorTool({ deps: recordedLocators(), onPhase: save, geo: recordedGeocoder }),
      [LOAD_SKILL_NAME]: createLoadSkillTool({
        skills: withBuiltinSkills([]),
        fetchSkill: async (name) => findBuiltinSkill(name),
        onLoaded: async () => {},
      }),
      ...madeUpStoreSearch({ said, requests, onResult: (toolCallId, result) => void saved.set(toolCallId, result) }),
    },
  };
}

/** The locators over the pages saved in packages/connectors/fixtures, which
 *  were captured for ZIP 94122. */
function recordedLocators(): LocatorDeps {
  const cache = new Map<string, unknown>();
  let clock = Date.parse("2026-12-23T12:00:00Z");
  return {
    store: {
      get: async (key) => cache.get(key),
      set: async (key, value) => void cache.set(key, value),
    },
    transport: fixtureTransport().transport,
    claimHostSend: async () => 0,
    sleep: async (ms) => void (clock += ms),
    now: () => clock,
  };
}
