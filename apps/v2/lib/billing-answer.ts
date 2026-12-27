/* Autumn's client never throws. A refusal comes back as `{ error }`, and a
   card that needs its owner (declined, 3D Secure) as a page to pay on, which
   the client is already opening. Every purchase and cancellation reads its
   answer here, so neither can pass for a success. */

type Answer<T> = { data: T | null; error: unknown; statusCode?: number };

/** No clear answer came back, so it may have gone through. */
export class UnconfirmedError extends Error {}

/** What the billing service said yes to. Throws its refusal when it said no,
 *  and UnconfirmedError when nobody can say. Only a 4xx is a clear no, except
 *  429: Autumn sends it while another payment for them is still running. */
export async function billingAnswer<T>(call: Promise<Answer<T>>): Promise<T> {
  const { data, error, statusCode = 0 } = await call.catch(
    (lost: unknown): Answer<T> => ({ data: null, error: lost }),
  );
  if (data && !error) return data;
  if (error && statusCode >= 400 && statusCode < 500 && statusCode !== 429) throw error;
  throw new UnconfirmedError("Billing sent no clear answer.", { cause: error });
}

/** "done" once the saved card was charged, "paying" while the browser is on
 *  its way to Stripe to finish. Throws when the charge was refused. */
export async function chargeCard(
  call: Promise<Answer<object>>,
): Promise<"done" | "paying"> {
  const answer = await billingAnswer(call);
  return "checkout_url" in answer && answer.checkout_url ? "paying" : "done";
}
