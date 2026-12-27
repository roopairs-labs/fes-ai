// @ts-expect-error Bun provides this module to its runner, not the app's tsconfig.
import { describe, expect, test } from "bun:test";

import { billingAnswer, chargeCard } from "./billing-answer";

/* Autumn's client never throws. These are the shapes it answers with. */
const REFUSED = {
  data: null,
  error: { message: "Your card was declined.", code: "card_declined" },
};
const DONE = {
  data: { customer_id: "user_olivia", product_ids: ["mega"], code: "ok", message: "ok" },
  error: null,
};
const PAY_FIRST = {
  data: { ...DONE.data, checkout_url: "https://invoice.stripe.com/i/made-up" },
  error: null,
};

describe("billingAnswer", () => {
  test("hands back what the billing service said yes to", async () => {
    expect(await billingAnswer(Promise.resolve(DONE))).toEqual(DONE.data);
  });

  test("a refusal throws, so it can't pass for a success", async () => {
    await expect(billingAnswer(Promise.resolve(REFUSED))).rejects.toEqual(REFUSED.error);
  });

  test("no answer at all throws too", async () => {
    await expect(billingAnswer(Promise.resolve({ data: null, error: null }))).rejects.toThrow();
  });
});

describe("chargeCard", () => {
  test("done, once the charge went through", async () => {
    expect(await chargeCard(Promise.resolve(DONE))).toBe("done");
  });

  test("paying, when Stripe needs the person first", async () => {
    expect(await chargeCard(Promise.resolve(PAY_FIRST))).toBe("paying");
  });

  test("a declined card and a lost connection both throw", async () => {
    await expect(chargeCard(Promise.resolve(REFUSED))).rejects.toEqual(REFUSED.error);
    await expect(chargeCard(Promise.reject(new Error("offline")))).rejects.toThrow("offline");
  });
});
