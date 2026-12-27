import type { Infer } from "convex/values";

import type { moduleNameValidator } from "./tables";

/* The one list of workspace modules. The server's access check, the Team
   page's Access dialog, Settings, the home chat's setup and the sidebar all
   read it, so a module is named and described in one place. The keys are the
   ones the server stores and accepts (tables.ts): a key with no entry here
   fails the typecheck, and so does an entry with no key. The phone tab bar
   (mobile/tab-sections.ts) places modules by hand, and a test in
   module-setup.test.tsx fails if one has no place there.

   Plain data with type-only imports, so the web app can import it too. */

export type ModuleKey = Infer<typeof moduleNameValidator>;

/** One on or off value per module. */
export type ModuleFlags = Record<ModuleKey, boolean>;

/* needsSeat: Orders and Service requests belong to a workspace, so only its
   people have them. Integrations and Agents work for everyone, and an admin
   can turn them off for a member. */
export const MODULES: Record<ModuleKey, { label: string; description: string; needsSeat: boolean }> = {
  integrations: {
    label: "Integrations",
    description: "Connect apps like Gmail and QuickBooks, so chats can work with them.",
    needsSeat: false,
  },
  agents: {
    label: "Agents",
    description: "Chat with saved helpers that have their own goal, sources and permissions.",
    needsSeat: false,
  },
  orders: {
    label: "Orders",
    description: "Request parts and supplies for approval. Nothing is bought automatically.",
    needsSeat: true,
  },
  requests: {
    label: "Service requests",
    description: "Record service requests for your team. This does not contact the Service Company.",
    needsSeat: true,
  },
};

/** In the order people see them. */
export const MODULE_KEYS = Object.keys(MODULES) as readonly ModuleKey[];

/** One value per module, so no caller can leave a module out. */
export function perModule<T>(value: (module: ModuleKey) => T): Record<ModuleKey, T> {
  return Object.fromEntries(MODULE_KEYS.map((module) => [module, value(module)])) as Record<ModuleKey, T>;
}

export const ALL_MODULES: ModuleFlags = perModule(() => true);
export const NO_MODULES: ModuleFlags = perModule(() => false);
/** What people without a seat have, and what shows until the server answers. */
export const SEATLESS_MODULES: ModuleFlags = perModule((module) => !MODULES[module].needsSeat);

/** What a saved row says. One from before a module had a switch has no value
 *  for it, and that means on. */
export function savedModules(row: Partial<ModuleFlags>): ModuleFlags {
  return perModule((module) => row[module] ?? true);
}

/** The names as a sentence reads them: "Orders and Service requests". */
export function moduleLabels(modules: readonly ModuleKey[]): string {
  const labels = modules.map((module) => MODULES[module].label);
  const last = labels.pop() ?? "";
  return labels.length > 0 ? `${labels.join(", ")} and ${last}` : last;
}
