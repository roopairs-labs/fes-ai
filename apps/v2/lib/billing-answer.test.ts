// @ts-expect-error Bun provides this module to its runner, not the app's tsconfig.
import { describe, expect, test } from "bun:test";

import { billingAnswer, chargeCard, UnconfirmedError } from "./billing-answer";

/* Autumn's client never throws. These are the shapes it answers with. */
const REFUSED = {
  data: null,
  error: { message: "Your card was declined.", code: "card_declined" },
  statusCode: 400,
};
/* It may have gone through: the answer never got back. */
const LOST = {
  data: null,
  error: { message: "Connection lost while action was in flight", code: "convex_action_failed" },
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

  test("an answer that got lost is unconfirmed, not a refusal", async () => {
    const answers = [LOST, { ...LOST, statusCode: 500 }, { ...LOST, statusCode: 429 }, { data: null, error: null }];
    for (const answer of answers) {
      await expect(billingAnswer(Promise.resolve(answer))).rejects.toBeInstanceOf(UnconfirmedError);
    }
  });
});

describe("chargeCard", () => {
  test("done, once the charge went through", async () => {
    expect(await chargeCard(Promise.resolve(DONE))).toBe("done");
  });

  test("paying, when Stripe needs the person first", async () => {
    expect(await chargeCard(Promise.resolve(PAY_FIRST))).toBe("paying");
  });

  test("a declined card throws its refusal, and a lost answer says so", async () => {
    await expect(chargeCard(Promise.resolve(REFUSED))).rejects.toEqual(REFUSED.error);
    await expect(chargeCard(Promise.resolve(LOST))).rejects.toBeInstanceOf(UnconfirmedError);
  });
});
