/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";

import { api, internal } from "../_generated/api";
import schema from "../schema";

/* The browser reports the person's timezone on every load, and each turn
   reads it: without it the model is handed the server's UTC clock. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const ANN = { subject: "ann", issuer: ISSUER, tokenIdentifier: `${ISSUER}|ann` };
const DEVICE = { timeZone: "America/Los_Angeles", locale: "en-US" };

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

const rows = (t: T) => t.run(async (ctx) => await ctx.db.query("userContext").collect());

/** Marks the saved row, so a later write shows as a changed updatedAt. */
async function stamp(t: T) {
  await t.run(async (ctx) => {
    const row = await ctx.db.query("userContext").unique();
    await ctx.db.patch(row!._id, { updatedAt: 1 });
  });
}

describe("the person's timezone", () => {
  test("a reported timezone is what the next turn reads", async () => {
    const t = setup();
    const ann = t.withIdentity(ANN);
    await ann.mutation(api.userContext.report, DEVICE);
    const sent = await ann.mutation(api.messages.sendUserMessage, { content: "what time is it" });

    const turn = await t.query(internal.inference.getRequestForStream, {
      streamId: sent.streamId,
      userId: "ann",
    });

    expect(turn).toMatchObject(DEVICE);
  });

  test("it replaces the UTC a units pick saved first, and keeps the units", async () => {
    const t = setup();
    const ann = t.withIdentity(ANN);
    await ann.mutation(api.userContext.setUnitsSystem, { unitsSystem: "imperial" });

    await ann.mutation(api.userContext.report, DEVICE);

    expect(await rows(t)).toMatchObject([{ ...DEVICE, unitsSystem: "imperial" }]);
  });

  test("the same report again writes nothing, with a units pick saved", async () => {
    const t = setup();
    const ann = t.withIdentity(ANN);
    await ann.mutation(api.userContext.setUnitsSystem, { unitsSystem: "imperial" });
    await ann.mutation(api.userContext.report, DEVICE);
    await stamp(t);

    await ann.mutation(api.userContext.report, DEVICE);

    expect(await rows(t)).toMatchObject([{ updatedAt: 1 }]);
  });

  test("a new timezone is saved", async () => {
    const t = setup();
    const ann = t.withIdentity(ANN);
    await ann.mutation(api.userContext.report, DEVICE);

    await ann.mutation(api.userContext.report, { ...DEVICE, timeZone: "America/New_York" });

    expect(await rows(t)).toMatchObject([{ timeZone: "America/New_York" }]);
  });
});
