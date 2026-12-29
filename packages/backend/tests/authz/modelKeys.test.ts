import { describe, expect, test } from "bun:test";

import { api } from "../../convex/_generated/api";
import { modelKeyProvider } from "../../convex/modelKeys/tables";
import { as, attempt, newBackend, requestsSent, useAuthzEnv, type ActorName, type Backend } from "./lib/backend";
import { mark } from "./lib/cases";
import { copyFor } from "./lib/rows";
import { seedWorld, type World } from "./lib/world";

/* Saved model keys, one provider at a time. The sweep in coworkers.test.ts
   only ever names the first provider. */

const PROVIDERS = modelKeyProvider.members.map((member) => member.value);
const OTHERS: readonly ActorName[] = ["member", "admin", "owner", "outsider"];

/** The victim holds a key of every provider, each with its own marker. */
async function seedKeys(t: Backend, world: World) {
  for (const provider of PROVIDERS) {
    if (provider === "openrouter") continue;
    await copyFor(t, world, "userModelKeys", "victim", {
      provider,
      keyCipher: mark(`userModelKeys.${provider}.keyCipher`),
      last4: mark(`userModelKeys.${provider}.last4`),
    });
  }
}

const victimsKeys = (t: Backend) =>
  t.run(async (ctx) => await ctx.db.query("userModelKeys").collect());

describe("saved model keys", () => {
  useAuthzEnv("invite_only");

  test.each(OTHERS)("%s can't see, check or remove the victim's, of any provider", async (caller) => {
    const t = newBackend();
    const world = await seedWorld(t);
    await seedKeys(t, world);
    const before = await victimsKeys(t);
    expect(before.map((row) => row.provider).sort()).toEqual([...PROVIDERS].sort());

    const them = as(t, caller);
    for (const provider of PROVIDERS) {
      for (const call of [
        () => them.query(api.modelKeys.manage.settings, { provider }),
        () => them.action(api.modelKeys.manage.recheck, { provider }),
        () => them.mutation(api.modelKeys.manage.remove, { provider }),
      ]) {
        const outcome = await attempt(call);
        expect(JSON.stringify(outcome)).not.toContain("userModelKeys.");
      }
    }
    expect(await victimsKeys(t)).toEqual(before);
    expect(requestsSent()).toEqual([]);
  });
});
