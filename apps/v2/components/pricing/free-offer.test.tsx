// @ts-expect-error Bun provides this module to its runner, not the app's tsconfig.
import { afterEach, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import AboutPricing from "@/app/about/pricing/page";
import { readPublicOffer } from "@/lib/public-offer";
import { FreeOffer } from "./free-offer";

/* The public pricing page offers what the server gives, and paid plans only
   where they can be bought. The page reads the backend over HTTP, so that
   call is what these tests answer. */

const realFetch = globalThis.fetch;
const realUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.NEXT_PHASE;
  if (realUrl === undefined) delete process.env.NEXT_PUBLIC_CONVEX_URL;
  else process.env.NEXT_PUBLIC_CONVEX_URL = realUrl;
});

function backendSays(features: object | Error, products: object[] = []) {
  process.env.NEXT_PUBLIC_CONVEX_URL = "http://127.0.0.1:3210";
  globalThis.fetch = (async (url: string) => {
    if (features instanceof Error) throw features;
    const value = url.endsWith("/action")
      ? { data: { list: products }, error: null }
      : features;
    return Response.json({ status: "success", value, logLines: [] });
  }) as unknown as typeof fetch;
}

function words(node: React.ReactElement): string {
  return renderToStaticMarkup(node).replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
}

test("billing off: the free offer with the server's number, and nothing to buy", async () => {
  backendSays({ billing: false, search: true, memory: false, freeMessagesPerDay: 30 });
  const page = words(await AboutPricing());
  expect(page).toContain("FES AI is free right now. There are no paid plans.");
  expect(page).toContain("30 free messages a day for each person, shared by your team");
  expect(page).not.toMatch(/Mini|Turbo|Mega|Platinum|\$5|15 free|forever/);
});

test("billing on: publishes only the plan price read from the catalog", async () => {
  backendSays({ billing: true, search: true, memory: true, freeMessagesPerDay: 30 }, [
    { id: "turbo", items: [{ type: "price", interval: "month", price: 16.75 }] },
    { id: "mini", items: [] },
  ]);
  const page = words(await AboutPricing());
  expect(page).toContain("Get Turbo");
  expect(page).toContain("$16.75");
  expect(page).not.toMatch(/Get Mini|no paid plans|15 free/);
});

test("a build that can't reach the backend still finishes, with no paid plans", async () => {
  process.env.NEXT_PHASE = "phase-production-build";
  backendSays(new Error("connect ECONNREFUSED"));
  expect(await readPublicOffer()).toEqual({ paidPlans: false });
  expect(words(await AboutPricing())).toContain("Free messages every day");
});

test("on a live site a failed read throws, so the last good page stays up", async () => {
  backendSays(new Error("connect ECONNREFUSED"));
  await expect(readPublicOffer()).rejects.toThrow("ECONNREFUSED");
});

test("no shared model key: it says you bring your own", () => {
  const offer = words(<FreeOffer offer={{ paidPlans: false, freeMessagesPerDay: null }} action={null} />);
  expect(offer).toContain("your own OpenRouter key");
  expect(offer).not.toMatch(/free messages/i);
});
