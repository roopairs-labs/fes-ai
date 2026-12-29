// @ts-expect-error Bun provides this module to its runner, not the app's tsconfig.
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";

import AuthLayout from "@/app/(auth)/layout";
import PayingForAiPage, { generateMetadata } from "@/app/about/paying-for-ai/page";
import sitemap from "@/app/sitemap";
import { MarketingShell } from "@/components/marketing/marketing-shell";

/* The page about paying for AI, and every way to it, follows the plans the
   server says are on for everyone. The pages read the backend over HTTP, so
   that call is what these tests answer. */

let active = false;
const navigation = { ...(await import("next/navigation")) };
mock.module("next/navigation", () => ({
  ...navigation,
  usePathname: () => (active ? "/about" : navigation.usePathname()),
}));
beforeAll(() => {
  active = true;
});
afterAll(() => {
  active = false;
});

const realFetch = globalThis.fetch;
const realUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
afterEach(() => {
  globalThis.fetch = realFetch;
  if (realUrl === undefined) delete process.env.NEXT_PUBLIC_CONVEX_URL;
  else process.env.NEXT_PUBLIC_CONVEX_URL = realUrl;
});

function backendSays(features: { billing?: boolean; aiPlans?: string[]; keyProviders?: string[] } | Error) {
  process.env.NEXT_PUBLIC_CONVEX_URL = "http://127.0.0.1:3210";
  globalThis.fetch = (async () => {
    if (features instanceof Error) throw features;
    return Response.json({ status: "success", value: { billing: false, ...features }, logLines: [] });
  }) as unknown as typeof fetch;
}

const wordsIn = (html: string) =>
  html.replace(/<script[^>]*>[^]*?<\/script>/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&gt;/g, ">").replace(/\s+/g, " ");

const pageWords = async () => wordsIn(renderToStaticMarkup(await PayingForAiPage()));
const listed = async () => (await sitemap()).some(({ url }) => url.endsWith("/about/paying-for-ai"));
/** As the page is built, which waits for the answer. */
async function menu() {
  const page = await renderToReadableStream(<MarketingShell>{null}</MarketingShell>);
  await page.allReady;
  return wordsIn(await new Response(page).text());
}

test("a backend that never answers holds up neither the forms nor a page", () => {
  process.env.NEXT_PUBLIC_CONVEX_URL = "http://127.0.0.1:3210";
  globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch;
  expect(AuthLayout({ children: null })).not.toBeInstanceOf(Promise);
  const page = wordsIn(renderToStaticMarkup(<MarketingShell>The page itself</MarketingShell>));
  expect(page).toContain("The page itself");
  expect(page).toContain("Pricing");
  expect(page).not.toContain("Paying for AI");
});

describe("while no plan is on for everyone", () => {
  /* The second is a backend from before there was anything to say. */
  test.each<{ aiPlans?: string[] }>([{ aiPlans: [] }, {}])("with %j there is no page, no sitemap entry and no menu link", async (features: { aiPlans?: string[] }) => {
    backendSays(features);
    await expect(PayingForAiPage()).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
    expect(await generateMetadata()).toEqual({});
    expect(await listed()).toBe(false);
    expect(await menu()).not.toContain("Paying for AI");
  });

  test("a backend that can't be asked takes neither the menu nor the sitemap down", async () => {
    backendSays(new Error("connect ECONNREFUSED"));
    expect(await menu()).toContain("Pricing");
    expect((await sitemap()).length).toBeGreaterThan(5);
    expect(await listed()).toBe(false);
  });
});

describe("while a plan is on for everyone", () => {
  test("the page is in the sitemap and the menu", async () => {
    backendSays({ aiPlans: ["chatgpt"] });
    expect(await listed()).toBe(true);
    expect(await menu()).toContain("Paying for AI");
    expect(await generateMetadata()).toMatchObject({ alternates: { canonical: "/about/paying-for-ai" } });
  });

  test.each([
    [["chatgpt"], "ChatGPT", /Grok|xAI|Claude|Anthropic/],
    [["grok"], "Grok", /ChatGPT|OpenAI|Codex|Claude|Anthropic/],
    [["claude"], "Claude", /ChatGPT|OpenAI|Codex|Grok|xAI/],
  ])("with %j it names %s and no other provider", async (aiPlans: string[], name: string, others: RegExp) => {
    backendSays({ aiPlans });
    const page = await pageWords();
    expect(page).toContain(`If you already pay for ${name}, you can connect that plan`);
    expect(page).toContain(`Your messages go to ${name} under your own account's privacy settings.`);
    expect(page).not.toMatch(others);
  });

  test.each<[string[], string | null]>([
    [["openrouter"], null],
    [["openrouter", "openai"], "OpenAI"],
    [["openrouter", "anthropic"], "Anthropic"],
    [["openrouter", "openai", "anthropic"], "OpenAI or Anthropic"],
  ])("with keys for %j, it mentions only those", async (keyProviders: string[], names: string | null) => {
    backendSays({ aiPlans: ["grok"], keyProviders });
    const page = await pageWords();
    expect(page).toContain("Add your OpenRouter key");
    if (names) expect(page).toContain(`You can add your own ${names} key too.`);
    else expect(page).not.toMatch(/OpenAI|Anthropic/);
  });

  test("credits are only there where there is billing", async () => {
    backendSays({ aiPlans: ["chatgpt", "grok", "claude"] });
    const page = await pageWords();
    expect(page).toContain("ChatGPT, Grok or Claude");
    expect(page).not.toMatch(/credits/i);

    backendSays({ aiPlans: ["chatgpt"], billing: true });
    expect(await pageWords()).toContain("your workspace can buy credits");
  });

  test("nothing here asks for prices, so a billing provider that's down takes nothing with it", async () => {
    backendSays({ aiPlans: ["chatgpt"], billing: true });
    const answer = globalThis.fetch;
    const asked: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      asked.push(JSON.parse(String(init?.body)).path);
      return await answer(input, init);
    }) as typeof fetch;
    await pageWords();
    expect(await listed()).toBe(true);
    expect(await menu()).toContain("Paying for AI");
    expect([...new Set(asked)]).toEqual(["features:get"]);
  });
});
