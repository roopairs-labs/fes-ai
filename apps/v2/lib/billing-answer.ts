/* Autumn's client never throws. A refusal comes back as `{ error }`, and a
   card that needs its owner (declined, 3D Secure) as a page to pay on, which
   the client is already opening. Every purchase and cancellation reads its
   answer here, so neither can pass for a success. */

type Answer<T> = { data: T | null; error: unknown };

/** What the billing service said yes to. Throws when it said no. */
export async function billingAnswer<T>(call: Promise<Answer<T>>): Promise<T> {
  const { data, error } = await call;
  if (error || !data) throw error ?? new Error("Billing sent no answer.");
  return data;
}

/** "done" once the saved card was charged, "paying" while the browser is on
 *  its way to Stripe to finish. Throws when the charge was refused. */
export async function chargeCard(
  call: Promise<Answer<object>>,
): Promise<"done" | "paying"> {
  const answer = await billingAnswer(call);
  return "checkout_url" in answer && answer.checkout_url ? "paying" : "done";
}
