/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { createComposioClient } from "../connectors/composioApi";
import { sendEmail } from "../email";
import { checkPlaceConflict } from "../fes/placeCheck";
import { callOpenRouterImageGeneration } from "../inference/image";
import { createExaAnswerTool } from "../inference/search";
import { createWeatherTool } from "../inference/weather";
import { createWebFetchTool } from "../inference/webFetch";
import { checkOpenRouterKey } from "../modelKeys/openrouter";
import { searchCatalog } from "../procurement/catalog";
import { createZincSandboxClient } from "../procurement/zincSandbox";
import schema from "../schema";
import { grantPlan } from "../slots/billing";
import { supermemoryRequest } from "../supermemory";

/* What we take from someone else's server. An answer is read up to a limit: a
   job has 64 MB of memory, and one that fills it ends on the spot. The reply
   stops halfway, or a card never finishes. */

const MIB = 1024 * 1024;
/** Longer than every limit, so a client without one is seen reading it all. */
const LONG_MIB = 48;

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const person = (name: string, role?: string) => ({
  subject: name,
  issuer: ISSUER,
  tokenIdentifier: `${ISSUER}|${name}`,
  ...(role ? { role } : {}),
});

/** Every server answers with `json`, and then spaces for as long as someone
 *  reads. JSON may end in spaces, so an answer read to its end is a good one. */
function longAnswers({ status = 200, json = "{}", mib = LONG_MIB } = {}) {
  const seen = { answers: 0, mib: 0 };
  const spaces = new Uint8Array(MIB / 4).fill(0x20);
  vi.stubGlobal("fetch", async () => {
    seen.answers += 1;
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => controller.enqueue(new TextEncoder().encode(json)),
      pull(controller) {
        if (sent >= mib) return controller.close();
        sent += 0.25;
        seen.mib = Math.max(seen.mib, sent);
        controller.enqueue(spaces);
      },
    });
    return new Response(body, { status, headers: { "Content-Type": "application/json" } });
  });
  return seen;
}

const says = (words: string) => expect.objectContaining({ message: expect.stringContaining(words) });
const call = { toolCallId: "call", messages: [] } as never;

const askWeather = async () =>
  createWeatherTool({ defaultLocation: { timeZone: "America/Los_Angeles" }, onResult: async () => {}, onNoResult: async () => {} }).execute!(
    { location: "Fremont" },
    call,
  );
const paint = () => callOpenRouterImageGeneration({ apiKey: "test", prompt: "a cooler", inputReferences: [] });
const searchWeb = async () =>
  createExaAnswerTool({ apiKey: "test", onAnswer: async () => {} }).execute!({ query: "How cold is a cooler?" }, call);
const readPage = async () => {
  const url = "https://example.com/manual";
  return createWebFetchTool({ apiKey: "test", links: async () => [url], onFetch: async () => {} }).execute!({ urls: [url] }, call);
};
const email = () => sendEmail({ to: "pat@example.com", subject: "Hi", html: "<p>Hi</p>", text: "Hi" });
const askZinc = () => createZincSandboxClient({ apiKey: "zn_test_1", maxAttempts: 1 }).send("GET", "/orders/1");
const remember = () => supermemoryRequest({ path: "/v4/profile", method: "POST" });
const asAdmin = () => convexTest(schema, modules).withIdentity(person("ada", "admin"));

async function dictate() {
  const t = convexTest(schema, modules);
  const bob = t.withIdentity(person("bob"));
  const { pathname, search } = new URL(await bob.mutation(api.messages.generateAttachmentUploadUrl, {}));
  const upload = await t.fetch(pathname + search, { method: "POST", headers: { "Content-Type": "audio/webm" }, body: "a clip" });
  const { storageId: clip } = (await upload.json()) as { storageId: Id<"_storage"> };
  return bob.action(api.transcription.transcribe, { clip, mimeType: "audio/webm" });
}

async function readFreeCost() {
  vi.stubEnv("POSTHOG_PERSONAL_API_KEY", "test");
  vi.stubEnv("POSTHOG_FREE_COST_ENDPOINT", "https://posthog.test/run");
  vi.resetModules();
  return (await import("../posthog")).fetchFreeUserDailyCost();
}

/** The list is refreshed over one that is already saved. */
async function refreshZeroRetention() {
  const t = convexTest(schema, modules);
  await t.mutation(internal.zeroRetention.saveZdrSnapshot, { slugs: ["a/kept"] });
  await t.action(internal.zeroRetention.refresh, {});
  return t.query(internal.zeroRetention.zdrSnapshot, {});
}

beforeEach(() => {
  for (const key of ["OPENROUTER_API_KEY", "COMPOSIO_API_KEY", "RESEND_API_KEY", "SUPERMEMORY_API_KEY"]) vi.stubEnv(key, "test");
  vi.stubEnv("RESEND_FROM_EMAIL", "FES AI <hello@example.com>");
  for (const level of ["log", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("an answer over the limit is given up on", () => {
  test.each<[name: string, limitMib: number, ask: () => Promise<unknown>, ends: unknown]>([
    ["weather", 4, askWeather, says("Its answer was too long to read.")],
    ["the city against ZIP check", 4, () => checkPlaceConflict({ zip: "11211", place: "Buffalo, NY" }), { conflict: false }],
    ["a picture", 30, paint, says("larger than 30 MiB")],
    ["dictation", 4, dictate, says("larger than 4 MiB")],
    ["web search", 16, searchWeb, says("larger than 16 MiB")],
    ["the page reader", 16, readPage, says("larger than 16 MiB")],
    ["store search", 4, () => searchCatalog("water filter", "homedepot"), says("larger than 4 MiB")],
    ["a Zinc test order", 4, askZinc, says("Couldn't reach Zinc.")],
    ["the check of a person's own key", 4, () => checkOpenRouterKey("test"), "unreachable"],
    ["the model lookup in the console", 4, () => asAdmin().action(api.models.detect, { slug: "a/b" }), says("larger than 4 MiB")],
    ["the models that keep no data", 4, refreshZeroRetention, { count: 1, stale: false }],
    ["connecting an app", 4, () => createComposioClient("test").getToolkit("gmail"), says("larger than 4 MiB")],
    ["the app list in the console", 4, () => asAdmin().action(api.composio.searchCatalog, {}), says("Couldn't reach Composio.")],
    ["an email", 4, email, { ok: true, id: null }],
    ["memory", 4, remember, says("larger than 4 MiB")],
    ["a prize pass", 4, () => grantPlan("bob", "plus", Date.now()), says("incomplete confirmation")],
    ["what free chats cost", 4, readFreeCost, null],
  ])("%s, at %i MiB", async (_name, limitMib, ask, ends) => {
    const seen = longAnswers();
    expect(await ask().catch((error: unknown) => error)).toEqual(ends);
    expect(seen.answers).toBeGreaterThan(0);
    expect(seen.mib).toBeLessThanOrEqual(limitMib + 0.5);
  });
});

test("weather isn't asked again after an answer that is too long", async () => {
  const seen = longAnswers();
  await askWeather().catch(() => {});
  expect(seen.answers).toBe(1);
});

describe("an error that goes on and on still says what went wrong", () => {
  test.each<[name: string, ask: () => Promise<unknown>, ends: unknown]>([
    ["a picture", paint, says("image generation failed (500)")],
    ["dictation", dictate, says("Voice input couldn't transcribe that. Try again?")],
    ["web search", searchWeb, says("Exa Answer request failed (500)")],
    ["the page reader", readPage, says("Exa Contents request failed (500)")],
    ["an email", email, { ok: false, error: "HTTP 500", maybeSent: true }],
    ["memory", remember, says("failed with 500")],
  ])("%s", async (_name, ask, ends) => {
    const seen = longAnswers({ status: 500, json: "" });
    expect(await ask().catch((error: unknown) => error)).toEqual(ends);
    expect(seen.mib).toBeLessThanOrEqual(4.5);
  });
});

describe("a large answer that is a good one still comes through", () => {
  test("a 16 MiB picture", async () => {
    const picture = "A".repeat(Math.ceil((16 * MIB) / 3) * 4);
    longAnswers({ json: JSON.stringify({ data: [{ b64_json: picture, media_type: "image/png" }] }), mib: 0 });
    const { images } = await paint();
    expect(images.map((image) => image.blob.size)).toEqual([Math.ceil((16 * MIB) / 3) * 3]);
  });

  test("15 MiB of web pages", async () => {
    longAnswers({ json: JSON.stringify({ answer: "41 °F or colder.", citations: [] }), mib: 15 });
    expect(await searchWeb()).toContain("41 °F or colder.");
  });
});

test.each<[name: string, ask: () => Promise<unknown>]>([
  ["connecting an app", () => createComposioClient("test").getToolkit("gmail")],
  ["the app list in the console", () => asAdmin().action(api.composio.searchCatalog, {})],
  ["web search", searchWeb],
  ["the page reader", readPage],
])("%s takes a redirect for a failed answer and goes no further", async (_name, ask) => {
  const asked: unknown[] = [];
  vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
    asked.push(init?.redirect);
    return new Response(null, { status: 307, headers: { Location: "https://elsewhere.example/" } });
  });
  expect(await ask().catch((error: unknown) => error)).toEqual(says("307"));
  expect(asked).toEqual(["manual"]);
});

test("nothing else reads an outside answer without a limit", () => {
  const sources = import.meta.glob<string>(["../**/*.ts", "!../**/*.test.ts", "!../_generated/**"], {
    query: "?raw",
    import: "default",
    eager: true,
  });
  const read = /(\w*)\)*\.(text|json|arrayBuffer|blob|bytes|formData)\(\)/;
  const comment = /^\s*(\*|\/\/|\/\*)/;
  /** Not an outside answer: a request sent to us, a file from our own storage, a validator. */
  const ours = new Set(["req", "request", "blob", "audio", "file", "v"]);
  const unlimited = Object.entries(sources).flatMap(([file, source]) =>
    source.split("\n").flatMap((line, index) => {
      const from = comment.test(line) ? null : read.exec(line);
      return from && !ours.has(from[1]) ? [`${file.slice(3)}:${index + 1} ${line.trim()}`] : [];
    }),
  );
  expect(unlimited, "read it with readTextCapped or readJsonCapped (inference/urlSafety.ts)").toEqual([]);
});
