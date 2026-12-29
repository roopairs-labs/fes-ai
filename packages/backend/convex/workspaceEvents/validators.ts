import { v, type Infer } from "convex/values";

import { roleValidator } from "../membership/validators";
import { modelKeyProvider } from "../modelKeys/tables";
import { moduleKeyValidator } from "../workspaceModules/tables";

/* The changes a workspace keeps a record of. A new kind is added here, and
   deployed, before anything writes it. */

// Their name at the time, so the line still reads after they rename or leave.
const person = { userId: v.string(), name: v.optional(v.string()) };
const invited = { email: v.string(), role: roleValidator };

export const workspaceEventValidator = v.union(
  v.object({ kind: v.literal("member_joined"), ...person, role: roleValidator }),
  v.object({ kind: v.literal("member_left"), ...person, role: roleValidator }),
  v.object({ kind: v.literal("member_removed"), ...person, role: roleValidator }),
  v.object({ kind: v.literal("role_changed"), ...person, from: roleValidator, to: roleValidator }),
  v.object({ kind: v.literal("invite_sent"), ...invited }),
  v.object({ kind: v.literal("invite_role_changed"), email: v.string(), from: roleValidator, to: roleValidator }),
  v.object({ kind: v.literal("invite_cancelled"), ...invited }),
  v.object({ kind: v.literal("module_switched"), ...person, module: moduleKeyValidator, on: v.boolean() }),
  v.object({ kind: v.literal("workspace_renamed"), from: v.string(), to: v.string() }),
  v.object({ kind: v.literal("own_connections_switched"), on: v.boolean() }),
  v.object({ kind: v.literal("company_key_saved"), provider: modelKeyProvider }),
  v.object({ kind: v.literal("company_key_replaced"), provider: modelKeyProvider }),
  v.object({ kind: v.literal("company_key_removed"), provider: modelKeyProvider }),
);

export type WorkspaceEvent = Infer<typeof workspaceEventValidator>;
