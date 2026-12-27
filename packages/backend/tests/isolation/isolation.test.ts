import { describe, expect, test } from "bun:test";

import { AREAS } from "./areas";
import { controlProblem, intrusions } from "./lib/cases";
import { applySettings } from "./lib/world";

/* Beta's people, two people who left Acme for Beta, and a platform admin call
   every workspace function with their own ids and with every mix of Acme's.
   Nothing of Acme's may change, no row may point at Acme, and each caller must
   get exactly what they would get if Acme did not exist. The same call from
   inside Acme must work. */

const setup = { areas: AREAS };

describe.each(["invite_only", "public"] as const)("workspace isolation (%s)", (accessMode) => {
  applySettings(accessMode);

  for (const area of AREAS) {
    for (const entry of area.cases) {
      const name = entry.when ? `${entry.name} (${entry.when})` : entry.name;

      test(`${name} is closed to everyone outside the workspace`, async () => {
        expect(await intrusions(setup, area, entry)).toEqual([]);
      });

      test(`${name} works inside the workspace`, async () => {
        expect(await controlProblem(setup, area, entry)).toBeNull();
      });
    }
  }
});
