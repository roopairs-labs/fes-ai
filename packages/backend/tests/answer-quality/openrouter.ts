import type { Model } from "./chat";

/* The way out to OpenRouter. It counts every call and what it cost, and
   refuses the next one before a limit is passed. The key is added here, so
   nothing in the app ever holds it. */

export type Limits = { calls: number; dollars: number };
export type Used = { calls: number; dollars: number };

/** What a call is taken to cost until OpenRouter has said, in dollars. */
const UNKNOWN_COST = 0.005;
/** A status OpenRouter never sends, and one the app doesn't try again on. */
export const LIMIT_REACHED = 418;

export function meter(limits: Limits) {
  const used: Used = { calls: 0, dollars: 0 };
  let underWay = 0;
  let dearest = 0;
  /** Whether one more call fits, with those under way counted in. */
  const hasRoom = () => used.calls < limits.calls && used.dollars + (underWay + 1) * (dearest || UNKNOWN_COST) <= limits.dollars;

  const metered = (answer: Model): Model => async (request, init) => {
    if (!hasRoom()) return { status: LIMIT_REACHED, type: "application/json", body: '{"error":{"message":"The run reached its limit."}}' };
    used.calls += 1;
    underWay += 1;
    try {
      const response = await answer(request, init);
      const cost = costOf(response.body) ?? (response.status === 200 ? UNKNOWN_COST : 0);
      dearest = Math.max(dearest, cost);
      used.dollars += cost;
      return response;
    } catch (error) {
      // OpenRouter may still charge for an answer that broke off.
      used.dollars += dearest || UNKNOWN_COST;
      throw error;
    } finally {
      underWay -= 1;
    }
  };
  return { metered, used, hasRoom };
}

/** OpenRouter puts the price in the last piece of a streamed answer. */
function costOf(body: string): number | undefined {
  const [, cost] = [...body.matchAll(/"cost"\s*:\s*([\d.e-]+)/g)].at(-1) ?? [];
  return cost === undefined ? undefined : Number(cost);
}

/** The real thing. `send` is the fetch from before the app was cut off. */
export const openRouter =
  (key: string, send: typeof fetch): Model =>
  async (_request, init) => {
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${key}`);
    const response = await send("https://openrouter.ai/api/v1/chat/completions", { ...init, headers });
    return { status: response.status, type: response.headers.get("content-type") ?? "application/json", body: await response.text() };
  };
