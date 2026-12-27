/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import {
  FREE_MAX_FILE_BYTES,
  GATE_SENTINEL_PREFIX,
  PAID_PRODUCT_IDS,
  UPLOAD_GATE,
} from "../inference/billing";
import schema from "../schema";

/* The free plan's per-file cap goes by the stored file, not by the size or
   type sent with the message. The whole path runs: upload, send, reply. Only
   the billing and model hosts are stood in for. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const ANN = { subject: "ann", issuer: ISSUER, tokenIdentifier: `${ISSUER}|ann` };
const OVER_CAP = FREE_MAX_FILE_BYTES + 1;
const REFUSED = `${GATE_SENTINEL_PREFIX}${UPLOAD_GATE.sentinel}`;

/** What the billing host answers for Ann, with room left on her meter. */
const CUSTOMER = {
  free: { id: "ann", products: [], features: { messages: { balance: 5 } } },
  paid: { id: "ann", products: [{ id: PAID_PRODUCT_IDS[0], status: "active" }], features: { usage: { balance: 5 } } },
};

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

async function seatAnn(t: T) {
  await t.run(async (ctx) => {
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme HVAC",
      ownerUserId: "ann",
      createdAt: 1,
      kind: "company",
    });
    await ctx.db.insert("memberships", {
      workspaceId,
      userId: "ann",
      email: "ann@acme.test",
      role: "owner",
      status: "active",
      createdAt: 1,
      updatedAt: 1,
    });
  });
}

/** Uploads `bytes` the way a tab does: get a URL, POST the file. */
async function upload(t: T, bytes: number, type: string): Promise<Id<"_storage">> {
  const url = new URL(await t.withIdentity(ANN).mutation(api.messages.generateAttachmentUploadUrl, {}));
  const response = await t.fetch(`${url.pathname}${url.search}`, {
    method: "POST",
    headers: { "Content-Type": type },
    body: "x".repeat(bytes),
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { storageId: Id<"_storage"> }).storageId;
}

type Sent = { name: string; size: number; type: string; storageId?: Id<"_storage"> };

/** Ann sends one file and its reply runs to the end. */
async function sendAndReply(t: T, file: Sent) {
  await t.withIdentity(ANN).mutation(api.messages.sendUserMessage, {
    content: "what does this say?",
    attachments: [{ id: "a1", ...file }],
  });
  // A step at a time: a job due now can sit a fraction of a millisecond ahead.
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(1));
  const rows = await t.run((ctx) => ctx.db.query("messages").collect());
  return rows.find((row) => row.role === "assistant");
}

/** Model requests the reply streamed; the title job doesn't stream. */
let modelRequests = 0;
let plan: keyof typeof CUSTOMER = "free";

beforeAll(async () => {
  const entries = ["/convex/messages.ts", "/convex/inference.ts", "/convex/membership/turnAccess.ts"];
  await Promise.all(entries.map((path) => modules[path]!()));
}, 120_000);

beforeEach(() => {
  modelRequests = 0;
  plan = "free";
  vi.useFakeTimers();
  // Fake, split so the secret scan doesn't read it as a real key.
  vi.stubEnv("OPENROUTER_API_KEY", "sk-or-" + "test-deployment");
  vi.stubEnv("AUTUMN_SECRET_KEY", "test-only-placeholder");
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith("https://api.useautumn.com/")) {
      return Response.json(CUSTOMER[plan]);
    }
    const body = JSON.parse(String(init?.body ?? "{}")) as { stream?: boolean };
    if (body.stream === true) modelRequests += 1;
    return new Response("not expected", { status: 400 });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("a free plan reply to a file over the cap", () => {
  test.each([
    ["the size the tab sent is honest", { size: OVER_CAP, type: "application/pdf" }],
    ["the tab sent a smaller size", { size: 10, type: "application/pdf" }],
    ["the tab called the file an image", { size: OVER_CAP, type: "image/png" }],
  ])("is refused before any model request when %s", async (_case, claimed) => {
    const t = setup();
    await seatAnn(t);
    const storageId = await upload(t, OVER_CAP, "application/pdf");
    const reply = await sendAndReply(t, { name: "manual.pdf", storageId, ...claimed });
    expect(reply).toMatchObject({ status: "error", content: REFUSED });
    expect(modelRequests).toBe(0);
  });
});

describe("a reply the cap doesn't stop reaches the model", () => {
  test("a file at the cap, even when the tab sent a bigger size", async () => {
    const t = setup();
    await seatAnn(t);
    const storageId = await upload(t, FREE_MAX_FILE_BYTES, "application/pdf");
    const reply = await sendAndReply(t, { name: "manual.pdf", storageId, size: OVER_CAP, type: "application/pdf" });
    expect(reply?.content).not.toBe(REFUSED);
    expect(modelRequests).toBeGreaterThan(0);
  });

  test("an image over the cap: images are compressed before upload instead", async () => {
    const t = setup();
    await seatAnn(t);
    const storageId = await upload(t, OVER_CAP, "image/png");
    const reply = await sendAndReply(t, { name: "plate.png", storageId, size: OVER_CAP, type: "image/png" });
    expect(reply?.content).not.toBe(REFUSED);
    expect(modelRequests).toBeGreaterThan(0);
  });

  test("a big file on a paid plan", async () => {
    plan = "paid";
    const t = setup();
    await seatAnn(t);
    const storageId = await upload(t, OVER_CAP, "application/pdf");
    const reply = await sendAndReply(t, { name: "manual.pdf", storageId, size: OVER_CAP, type: "application/pdf" });
    expect(reply?.content).not.toBe(REFUSED);
    expect(modelRequests).toBeGreaterThan(0);
  });
});

test("a file with no stored copy is judged by the size on its message", async () => {
  const t = setup();
  await seatAnn(t);
  const oversized = async (size: number) => {
    const streamId = `stream-${size}`;
    await t.run(async (ctx) => {
      const threadId = await ctx.db.insert("threads", { userId: "ann", title: "Old chat", createdAt: 1, updatedAt: 1 });
      const attachments = [{ id: "a1", name: "old.pdf", size, type: "application/pdf", data: "data:application/pdf;base64,eA==" }];
      await ctx.db.insert("messages", { threadId, userId: "ann", role: "user", content: "read", attachments, createdAt: 1, updatedAt: 1 });
      await ctx.db.insert("messages", { threadId, userId: "ann", role: "assistant", content: "", status: "streaming", streamId, createdAt: 2, updatedAt: 2 });
    });
    return (await t.query(internal.inference.getRequestForStream, { streamId, userId: "ann" })).hasOversizedAttachment;
  };
  expect(await oversized(OVER_CAP)).toBe(true);
  expect(await oversized(FREE_MAX_FILE_BYTES)).toBe(false);
});
