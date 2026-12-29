import { describe, expect, test } from "bun:test";

import { useAuthzEnv } from "./lib/backend";
import { Stage, summarize } from "./lib/probe";
import { publicFunctions } from "./lib/surface";

/* Public mode turns the seat gate off, so each function's own sign-in check
   is all that stands between a signed-out caller and the data. Every public
   function is called twice: required arguments against sparse rows, and
   every argument against rows with every field filled. */

/** Product-wide settings, and the price list. Nothing here belongs to a person. */
const SAYS: Readonly<Record<string, string>> = {
  "autumn:listProducts": "ok (data) | egress 1",
  "deployment:current": "ok (data) | markers deployment.version",
  // No host app is registered, and neither says more than that.
  "hostApps/sessions:expectTicket": "ok (data)",
  "hostApps/signIn:redeem": "ok (data)",
  "models:tierAccess": "ok (data) | markers tierAccess.restrictedTiers",
};

describe("a signed-out caller (public mode)", () => {
  useAuthzEnv("public");

  for (const full of [false, true]) {
    test(`sees and changes nobody's rows (${full ? "every" : "required"} field)`, async () => {
      const stage = await Stage.open({ full });
      const wrong: string[] = [];
      for (const entry of await publicFunctions()) {
        const result = await stage.probe(entry, "visitor", { allArgs: full });
        const line = summarize(result);
        const { outcome } = result;
        const didSomething = entry.kind !== "query" && outcome.kind === "ok" && !outcome.empty;
        const expected = full && entry.key === "autumn:listProducts" ? "error SIGNED_OUT" : SAYS[entry.key];
        const right = expected ? line === expected : !line.includes(" | ") && !didSomething;
        if (!right) wrong.push(`${entry.key}: ${line}`);
      }
      expect(wrong).toEqual([]);
    }, 60_000);
  }
});
