/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";

/* Voice typing on the person's own OpenRouter key. A refused key is theirs to
   fix, so they are told where, and it is marked like a refused chat turn marks
   it (rejectedModelKey.test.ts). The web app reads the MODEL_KEY code. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };
const PROVIDER = { provider: "openrouter" } as const;
// Fakes, split so the secret scan doesn't read them as real keys.
const BOB_KEY = "sk-or-" + "test-bob-0001";
const SHARED_KEY = "sk-or-" + "test-shared";

const KEY_TURNED_DOWN = { code: "MODEL_KEY", message: expect.stringContaining("OpenRouter turned down your saved key") };

type T = ReturnType<typeof setup>;
const setup = () => convexTest(schema, modules);

const refusal = (code: number, message: string) => Response.json({ error: { code, message } }, { status: code });

/** OpenRouter refuses the revoked keys, vouches for the rest, and answers
 *  every clip with `answer`. */
function fakeOpenRouter(answer = Response.json({ text: "the walk-in is warm" })) {
  const revoked = new Set<string>();
  const clips: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = (new Headers(init?.headers).get("authorization") ?? "").replace("Bearer ", "");
    const clip = String(input).endsWith("/audio/transcriptions");
    if (clip) clips.push(key);
    if (revoked.has(key)) return refusal(401, "User not found.");
    return clip ? answer.clone() : Response.json({ data: { label: "test" } });
  });
  return { revoked, clips };
}

const saveKey = (t: T) =>
  t.withIdentity(BOB).action(api.modelKeys.manage.save, { ...PROVIDER, apiKey: BOB_KEY });

const savedStatus = async (t: T) =>
  (await t.withIdentity(BOB).query(api.modelKeys.manage.settings, PROVIDER))?.key?.status;

/** Records a clip the way the composer does. Gives back the words, or what
 *  the composer is told went wrong. */
async function dictate(t: T) {
  const bob = t.withIdentity(BOB);
  const { pathname, search } = new URL(await bob.mutation(api.messages.generateAttachmentUploadUrl, {}));
  const upload = await t.fetch(pathname + search, {
    method: "POST",
    headers: { "Content-Type": "audio/webm" },
    body: "a clip",
  });
  const { storageId: clip } = (await upload.json()) as { storageId: Id<"_storage"> };
  const heard = await bob
    .action(api.transcription.transcribe, { clip, mimeType: "audio/webm" })
    .then(({ text }) => text, (error: { data?: unknown }) => error.data);
  const kept = await t.run(async (ctx) => (await ctx.db.system.get(clip)) !== null);
  return { heard, kept };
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

describe("OpenRouter refuses the person's saved key", () => {
  test("they are told to replace it, and it reads invalid in Settings", async () => {
    const t = setup();
    const openRouter = fakeOpenRouter();
    await saveKey(t);
    openRouter.revoked.add(BOB_KEY);

    expect(await dictate(t)).toEqual({ heard: KEY_TURNED_DOWN, kept: false });
    expect(await savedStatus(t)).toBe("invalid");
  });

  test("the next clip runs on the shared key", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", SHARED_KEY);
    const t = setup();
    const openRouter = fakeOpenRouter();
    await saveKey(t);
    openRouter.revoked.add(BOB_KEY);
    await dictate(t);

    expect(await dictate(t)).toEqual({ heard: "the walk-in is warm", kept: false });
    expect(openRouter.clips).toEqual([BOB_KEY, SHARED_KEY]);
  });

  test("already known to be bad: the clip is deleted and never sent", async () => {
    const t = setup();
    const openRouter = fakeOpenRouter();
    await saveKey(t);
    openRouter.revoked.add(BOB_KEY);
    await dictate(t);
    openRouter.clips.length = 0;

    expect(await dictate(t)).toEqual({ heard: KEY_TURNED_DOWN, kept: false });
    expect(openRouter.clips).toEqual([]);
  });
});

test("no key anywhere: they are told to add one", async () => {
  const t = setup();
  fakeOpenRouter();
  expect(await dictate(t)).toEqual({
    heard: { code: "MODEL_KEY", message: expect.stringContaining("Add your OpenRouter key") },
    kept: false,
  });
});

test.each([
  { name: "no credits", code: 402 },
  { name: "a spent limit", code: 403 },
])("$name ($code) on their own key: their account to check, and the key is left alone", async ({ code }) => {
  const t = setup();
  fakeOpenRouter(refusal(code, "Not this one."));
  await saveKey(t);

  expect((await dictate(t)).heard).toContain("credits and limits");
  expect(await savedStatus(t)).toBe("valid");
});

test("the shared key refused: that one is ours", async () => {
  vi.stubEnv("OPENROUTER_API_KEY", SHARED_KEY);
  const t = setup();
  fakeOpenRouter().revoked.add(SHARED_KEY);

  expect((await dictate(t)).heard).toContain("This one's on us");
});
