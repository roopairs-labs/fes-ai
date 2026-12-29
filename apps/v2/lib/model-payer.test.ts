// @ts-expect-error Bun provides this module to its runner, not the app's tsconfig.
import { describe, expect, test } from "bun:test";

import { PLATINUM_FREE_MODEL_KEY } from "@whirl/backend/convex/inference/billing";
import { payerOf, PLATINUM_INCLUDED_MODEL, type PayerFacts } from "./model-payer";
import { NO_KEY_STATE } from "./own-models";

const paid: PayerFacts = {
  state: { ...NO_KEY_STATE, controls: true, sharedKey: true },
  billing: true,
  isPaid: true,
  includedModel: null,
  freeModel: null,
};
const who = (facts: Partial<PayerFacts>, key = "Max") => payerOf({ key }, { ...paid, ...facts });

describe("who pays for a model in the menu", () => {
  test("their own key, wherever it is what answers", () => {
    expect(payerOf({ key: "x", own: { kind: "key", provider: "openai" } }, paid)).toBe("key");
    expect(who({ state: { ...paid.state, onOpenRouterKey: true, sharedKey: false } })).toBe("key");
  });

  test("Credits only where a reply is really charged", () => {
    expect(who({})).toBe("credits");
    expect(who({ billing: false })).toBeNull();
    expect(who({ isPaid: null })).toBeNull();
    expect(who({ isPaid: false })).toBeNull();
    expect(who({ state: { ...paid.state, sharedKey: false } })).toBeNull();
    expect(who({ includedModel: PLATINUM_INCLUDED_MODEL }, PLATINUM_INCLUDED_MODEL)).toBeNull();
    expect(who({ includedModel: PLATINUM_INCLUDED_MODEL }, "Max")).toBe("credits");
  });

  test("Free for the free tier's one model, and nothing for the rest", () => {
    expect(who({ isPaid: false, freeModel: "Basic" }, "Basic")).toBe("free");
    expect(who({ isPaid: false, freeModel: "Basic" }, "Max")).toBeNull();
    expect(who({ billing: false, freeModel: "Basic" }, "Basic")).toBe("free");
  });

  test("the model named Free isn't marked Free a second time", () => {
    expect(who({ isPaid: false, freeModel: "Fast" }, "Fast")).toBeNull();
  });

  test("a plan's model is named by its group", () => {
    expect(payerOf({ key: "x", own: { kind: "plan", provider: "chatgpt" } }, paid)).toBeNull();
  });

  test("nothing is said while plans and keys are switched off", () => {
    expect(who({ state: NO_KEY_STATE })).toBeNull();
  });

  test("the model Platinum includes is the server's", () => {
    expect(PLATINUM_INCLUDED_MODEL).toBe(PLATINUM_FREE_MODEL_KEY);
  });
});
