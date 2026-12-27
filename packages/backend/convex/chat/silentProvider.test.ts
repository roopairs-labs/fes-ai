/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";

/* OpenRouter takes a request and never answers it. Whoever is waiting has to
   hear so and be able to try again, and a picture has to give back its place
   among the background jobs, since Convex runs only a few at once. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };
const OPENROUTER = "https://openrouter.ai/api/v1";
// Fakes, split so the secret scan doesn't read them as real keys.
const BOB_KEY = "sk-or-" + "test-bob";
const SHARED_KEY = "sk-or-" + "test-shared";
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
/** Convex itself ends an action after this long, and doesn't start it again. */
const ACTION_LIMIT = 30 * MINUTE;

// Waits use real time, and a busy CI machine can take seconds to load the backend.
vi.setConfig({ testTimeout: 30_000 });
const eventually = (check: () => unknown) => vi.waitFor(check, { timeout: 10_000 });

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

/** Runs `cut` once we cancel the request, or once Convex would end the action. */
function whenCut(signal: AbortSignal | null | undefined, cut: (reason: unknown) => void) {
  const timer = setTimeout(() => cut(new Error("Convex ended the action")), ACTION_LIMIT);
  signal?.addEventListener("abort", () => {
    clearTimeout(timer);
    cut(signal.reason);
  });
}

type Answer = (signal?: AbortSignal | null) => Promise<Response>;

const never: Answer = (signal) => new Promise((_, reject) => whenCut(signal, reject));

const stopsHalfway: Answer = async (signal) =>
  new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"text": "the walk'));
        whenCut(signal, (reason) => controller.error(reason));
      },
    }),
  );

const after =
  (ms: number, body: unknown): Answer =>
  async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    return Response.json(body);
  };

/** Answers each clip and picture with `answer`. Gives back when each request
 *  went out and when we cancelled it. */
function fakeOpenRouter(answer: Answer) {
  const requests: { sentAt: number; cancelledAt?: number }[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(OPENROUTER, "");
    if (path === "/key") return Response.json({ data: { label: "test" } });
    if (path !== "/images" && path !== "/audio/transcriptions") return Response.json({}, { status: 400 });
    const request: (typeof requests)[number] = { sentAt: Date.now() };
    requests.push(request);
    init?.signal?.addEventListener("abort", () => (request.cancelledAt = Date.now()));
    return await answer(init?.signal);
  });
  return requests;
}
type Requests = ReturnType<typeof fakeOpenRouter>;

/** How long the one request was waited for before we cancelled it. */
function waited(requests: Requests) {
  expect(requests).toHaveLength(1);
  return (requests[0]!.cancelledAt ?? Infinity) - requests[0]!.sentAt;
}

// Load the turn's module graph once, outside any timer pump (see
// membership/deferredAccess.test.ts: a cold load can outlast the pump cap).
beforeAll(async () => {
  const entries = ["/convex/messages.ts", "/convex/inference.ts", "/convex/transcription.ts"];
  await Promise.all(entries.map((path) => modules[path]!()));
}, 120_000);

beforeEach(() => {
  vi.useFakeTimers();
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  vi.stubEnv("MODEL_KEY_ENCRYPTION_KEY", btoa(String.fromCharCode(...bytes)));
  vi.stubEnv("OPENROUTER_API_KEY", SHARED_KEY);
  vi.stubEnv("AUTUMN_SECRET_KEY", "");
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("dictation", () => {
  /** Sends a clip the way the composer does. `heard` is the words, or what the
   *  composer is told went wrong, once either is there. */
  async function dictate(t: T) {
    const bob = t.withIdentity(BOB);
    const { pathname, search } = new URL(await bob.mutation(api.messages.generateAttachmentUploadUrl, {}));
    const upload = await t.fetch(pathname + search, {
      method: "POST",
      headers: { "Content-Type": "audio/webm" },
      body: "a clip",
    });
    const { storageId: clip } = (await upload.json()) as { storageId: Id<"_storage"> };
    const result: { heard?: unknown } = {};
    void bob.action(api.transcription.transcribe, { clip, mimeType: "audio/webm" }).then(
      ({ text }) => (result.heard = text),
      (error: { data?: unknown }) => (result.heard = error.data ?? "Server Error"),
    );
    const kept = () => t.run(async (ctx) => (await ctx.db.system.get(clip)) !== null);
    return { result, kept };
  }

  test.each([
    ["never answers", never],
    ["stops halfway through its answer", stopsHalfway],
  ])("OpenRouter %s: the person is told, and the clip is deleted", async (_name, answer) => {
    const t = setup();
    const requests = fakeOpenRouter(answer);
    const { result, kept } = await dictate(t);
    await eventually(() => expect(requests).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(ACTION_LIMIT);

    await eventually(() => expect(result.heard).toBeDefined());
    expect(result.heard).toBe("Voice input took too long to answer. Try again?");
    expect(waited(requests)).toBeLessThanOrEqual(2 * MINUTE);
    expect(await kept()).toBe(false);
  });

  test("OpenRouter gives up on a provider after 60 seconds: whatever it says then is still heard", async () => {
    const t = setup();
    const requests = fakeOpenRouter(after(70 * SECOND, { text: "the walk-in is warm" }));
    const { result } = await dictate(t);
    await eventually(() => expect(requests).toHaveLength(1));

    await vi.advanceTimersByTimeAsync(70 * SECOND);
    await eventually(() => expect(result.heard).toBe("the walk-in is warm"));
  });
});

describe("a picture from the Image model", () => {
  const PICTURE = { data: [{ b64_json: "iVBORw0KGgo=" }], usage: { cost: 0.01 } };

  async function ask(t: T) {
    const bob = t.withIdentity(BOB);
    await bob.action(api.modelKeys.manage.save, { provider: "openrouter", apiKey: BOB_KEY });
    const { threadId, assistantId, streamId } = await bob.mutation(api.messages.sendUserMessage, {
      content: "draw a walk-in cooler",
      options: { model: "Image", thinking: false, search: false },
    });
    return {
      reply: () => t.run((ctx) => ctx.db.get(assistantId)),
      stop: () =>
        bob.mutation(api.messages.updateAssistantMessage, {
          threadId,
          messageId: assistantId,
          streamId: streamId as string,
          content: "",
          status: "stopped",
        }),
      billed: async () => {
        const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
        return jobs.some(({ name }) => name.includes("finalizeAssistantTurn"));
      },
    };
  }

  /** Runs every background job to its end, `step` ms of the clock at a time. */
  const settle = (t: T, step: number) => t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(step));

  test("never made: the reply ends, says so and isn't billed", async () => {
    const t = setup();
    const requests = fakeOpenRouter(never);
    const { reply, billed } = await ask(t);
    await settle(t, SECOND);

    expect(await reply()).toMatchObject({
      status: "error",
      content: "This image took too long, so I stopped waiting for it. Try again.",
    });
    expect(waited(requests)).toBeLessThanOrEqual(6 * MINUTE);
    expect(await billed()).toBe(false);
  });

  test("made in four minutes: it lands", async () => {
    const t = setup();
    fakeOpenRouter(after(4 * MINUTE, PICTURE));
    const { reply, billed } = await ask(t);
    await settle(t, SECOND);

    expect(await reply()).toMatchObject({ status: "complete", attachments: [{ type: "image/png" }] });
    expect(await billed()).toBe(true);
  });

  test("Stop ends the request at once", async () => {
    const t = setup();
    const requests = fakeOpenRouter(async (signal) => {
      await chat.stop();
      return await never(signal);
    });
    const chat = await ask(t);
    await settle(t, 20);

    expect((await chat.reply())?.status).toBe("stopped");
    expect(waited(requests)).toBeLessThanOrEqual(3 * SECOND);
  });
});
