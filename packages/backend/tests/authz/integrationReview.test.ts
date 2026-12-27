import { describe, expect, test } from "bun:test";

import { api } from "../../convex/_generated/api";
import { as, newBackend, PEOPLE, useAuthzEnv } from "./lib/backend";
import { seedWorld } from "./lib/world";

/* The console's review of submitted integrations. skillReview.test.ts has the
   same for skills. */

describe("reviewing integrations (invite_only)", () => {
  useAuthzEnv("invite_only");

  test("a decision that can't be made says why", async () => {
    const t = newBackend();
    await seedWorld(t);
    const id = await t.run((ctx) =>
      ctx.db.insert("integrations", {
        userId: PEOPLE.member.subject,
        name: "Gauge log",
        author: "Acme",
        mcpUrl: "https://gauges.example.com/mcp",
        enabled: false,
        status: "pending",
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    const decide = (decision: "approve" | "deny", note?: string) =>
      as(t, "staff").mutation(api.integrations.reviewRequest, { id, decision, note, updatedAt: 1 });

    for (const note of [undefined, "  "]) {
      await expect(decide("deny", note)).rejects.toMatchObject({
        data: "Give a reason for the denial.",
      });
    }
    await decide("deny", "Too vague");
    await expect(decide("approve")).rejects.toMatchObject({
      data: "This request has already been reviewed.",
    });
    await as(t, "member").mutation(api.integrations.remove, { id });
    await expect(decide("approve")).rejects.toMatchObject({
      data: "This integration was deleted, so there is nothing to review.",
    });
  });
});
