/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import { MODEL_IDS } from "../inference/billing";
import schema from "../schema";

/* A saved OpenRouter key that doesn't work, met in a locked chat. The tab
   saves the error line it is sent as the failed reply, so that line has to be
   the add-a-key prompt, as in a normal chat (rejectedModelKey.test.ts). */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };
const PROVIDER = { provider: "openrouter" } as const;
// Fakes, split so the secret scan doesn't read them as real keys.
const BOB_KEY = "sk-or-" + "test-bob-0001";
const SHARED_KEY = "sk-or-" + "test-shared";

const KEY_TURNED_DOWN = "__MODEL_KEY__:key_invalid";

async function setup() {
  const t = convexTest(schema, modules);
  await t.run((ctx) => ctx.db.insert("zeroRetentionModels", { slugs: [MODEL_IDS.Fast], updatedAt: 1 }));
  return t;
}
type T = Awaited<ReturnType<typeof setup>>;

const refusal = (code: number, message: string) => Response.json({ error: { code, message } }, { status: code });

/** OpenRouter refuses the revoked keys, vouches for the rest, and fails every
 *  model request with `failure`. */
function fakeOpenRouter(failure = refusal(400, "not expected")) {
  const revoked = new Set<string>();
  const requests: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace("https://openrouter.ai/api/v1", "");
    const key = (new Headers(init?.headers).get("authorization") ?? "").replace("Bearer ", "");
    requests.push(path);
    if (revoked.has(key)) return refusal(401, "User not found.");
    return path === "/key" ? Response.json({ data: { label: "test" } }) : failure.clone();
  });
  return { revoked, requests };
}

const saveKey = (t: T) =>
  t.withIdentity(BOB).action(api.modelKeys.manage.save, { ...PROVIDER, apiKey: BOB_KEY });

const savedStatus = async (t: T) =>
  (await t.withIdentity(BOB).query(api.modelKeys.manage.settings, PROVIDER))?.key?.status;

/** One locked turn, driven the way a tab does it. */
async function lockedTurn(t: T) {
  const { threadId, assistantId } = await t.run(async (ctx) => {
    const now = Date.now();
    const lock = { version: 1 as const, salt: "c2FsdA", iterations: 1, passwordWrapped: "aXY.d3JhcA", recoveryWrapped: "aXY.d3JhcA" };
    const threadId = await ctx.db.insert("threads", { userId: "bob", title: "Locked chat", createdAt: now, updatedAt: now, lock });
    const assistantId = await ctx.db.insert("messages", {
      threadId,
      userId: "bob",
      role: "assistant",
      content: "",
      status: "streaming",
      model: "Fast",
      lockedAttemptId: "attempt-1",
      createdAt: now,
      updatedAt: now,
    });
    return { threadId, assistantId };
  });
  const response = await t.withIdentity(BOB).fetch("/locked-stream", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      threadId,
      assistantId,
      attemptId: "attempt-1",
      model: "Fast",
      thinking: false,
      messages: [{ role: "user", content: "why is the walk-in warm" }],
    }),
  });
  const events = (await response.text()).trim().split("\n").map((line) => JSON.parse(line) as unknown);
  // The handler settles its books after the body closes.
  await new Promise((resolve) => setTimeout(resolve, 50));
  return { events, reply: await t.run((ctx) => ctx.db.get(assistantId)) };
}

beforeEach(() => {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  vi.stubEnv("MODEL_KEY_ENCRYPTION_KEY", btoa(String.fromCharCode(...bytes)));
  vi.stubEnv("OPENROUTER_API_KEY", "");
  vi.stubEnv("AUTUMN_SECRET_KEY", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("a saved key that doesn't work, in a locked chat", () => {
  test("refused during the reply: the tab gets the prompt and the key reads invalid", async () => {
    const t = await setup();
    const openRouter = fakeOpenRouter();
    await saveKey(t);
    openRouter.revoked.add(BOB_KEY);

    const { events } = await lockedTurn(t);

    expect(events).toEqual([{ t: "error", message: KEY_TURNED_DOWN }]);
    expect(await savedStatus(t)).toBe("invalid");
  });

  test("already known to be bad: the prompt, and nothing is sent to the model", async () => {
    const t = await setup();
    const openRouter = fakeOpenRouter();
    await saveKey(t);
    openRouter.revoked.add(BOB_KEY);
    await lockedTurn(t);
    openRouter.requests.length = 0;

    const { events, reply } = await lockedTurn(t);

    expect(events).toEqual([{ t: "error", message: KEY_TURNED_DOWN }]);
    expect(reply).toMatchObject({ status: "error", content: KEY_TURNED_DOWN });
    expect(openRouter.requests).toEqual([]);
  });

  test("with a shared key set, trying again still asks for a fresh key, not a first one", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", SHARED_KEY);
    const t = await setup();
    const openRouter = fakeOpenRouter();
    await saveKey(t);
    openRouter.revoked.add(BOB_KEY);
    await lockedTurn(t);

    const { events } = await lockedTurn(t);

    expect(events).toEqual([{ t: "error", message: KEY_TURNED_DOWN }]);
  });
});

test("no key anywhere: the prompt to add one", async () => {
  const t = await setup();
  fakeOpenRouter();
  expect((await lockedTurn(t)).events).toEqual([{ t: "error", message: "__MODEL_KEY__:no_key" }]);
});

test("only a shared key: locked chats still say they need the person's own", async () => {
  vi.stubEnv("OPENROUTER_API_KEY", SHARED_KEY);
  const t = await setup();
  fakeOpenRouter();
  expect((await lockedTurn(t)).events).toEqual([
    { t: "error", message: expect.stringContaining("Locked chats run on your own OpenRouter key") },
  ]);
});

test("no credits: the provider's words, and the key is left alone", async () => {
  const t = await setup();
  const openRouter = fakeOpenRouter(refusal(402, "This request requires more credits."));
  await saveKey(t);
  openRouter.requests.length = 0;

  const { events } = await lockedTurn(t);

  expect(events).toEqual([{ t: "error", message: "This request requires more credits." }]);
  expect(openRouter.requests).toEqual(["/chat/completions"]);
  expect(await savedStatus(t)).toBe("valid");
});

test("a failure that comes once the reply has opened: the provider's words", async () => {
  const t = await setup();
  const failure = { error: { code: 502, message: "The model is overloaded." } };
  fakeOpenRouter(
    new Response(`data: ${JSON.stringify(failure)}\n\n`, { headers: { "content-type": "text/event-stream" } }),
  );
  await saveKey(t);

  expect((await lockedTurn(t)).events).toEqual([{ t: "error", message: failure.error.message }]);
});
