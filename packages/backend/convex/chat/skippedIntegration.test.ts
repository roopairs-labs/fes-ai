/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import { encryptSecret } from "../inference/crypto";
import schema from "../schema";

/* An integration whose sign-in can't be renewed sits a reply out. It is still
   connected, so chat has to hear that, and whether the person should sign in
   again or only ask later. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };
const TRACKER = "https://tracker.example.com";

// Waits use real time, and a busy CI machine can take seconds to load the backend.
vi.setConfig({ testTimeout: 30_000 });

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

/** Bob has one integration, Tracker, and its access token has just run out. */
async function connectTracker(t: T) {
  const now = Date.now();
  const oauth = {
    clientId: "client",
    authorizationEndpoint: `${TRACKER}/authorize`,
    tokenEndpoint: `${TRACKER}/token`,
    accessTokenCipher: await encryptSecret("access"),
    refreshTokenCipher: await encryptSecret("refresh"),
    expiresAt: now,
    connected: true,
  };
  await t.run((ctx) =>
    ctx.db.insert("mcpServers", {
      userId: "bob",
      name: "Tracker",
      url: `${TRACKER}/mcp`,
      enabled: true,
      authMode: "oauth",
      oauth,
      createdAt: now,
      updatedAt: now,
    }),
  );
}

/** One step of the model's reply: a tool call, or the closing words. */
function modelStep(call?: { name: string; arguments: string }) {
  const delta = call
    ? { role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: call }] }
    : { role: "assistant", content: "That's all I know." };
  const events = [
    { index: 0, delta },
    { index: 0, delta: {}, finish_reason: call ? "tool_calls" : "stop" },
  ].map((choice) => {
    const chunk = { id: "gen-1", object: "chat.completion.chunk", created: 1, model: "test/model", choices: [choice] };
    return `data: ${JSON.stringify(chunk)}\n\n`;
  });
  return new Response(`${events.join("")}data: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
}

/** Bob asks something, and the model calls `tool` on `integration`. Gives back
 *  what the model was told. */
async function told(t: T, tool: string, integration: string, renewal: Response) {
  let answer: string | undefined;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === `${TRACKER}/token`) return renewal.clone();
    if (url.startsWith(TRACKER)) throw new Error("Tracker was asked without a sign-in.");
    const { stream, messages } = JSON.parse(String(init?.body ?? "{}"));
    // The other model requests (a title for the chat) are not what is tested.
    if (!stream) return Response.json({}, { status: 400 });
    const last = messages.at(-1);
    if (last.role !== "tool") {
      return modelStep({ name: tool, arguments: JSON.stringify({ integration, tool: "list_tickets" }) });
    }
    answer = last.content;
    return modelStep();
  });
  await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content: "which tickets are open?" });
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(20));
  return JSON.parse(answer!).error;
}

// Load the turn's module graph once, outside any timer pump (see
// membership/deferredAccess.test.ts: a cold load can outlast the pump cap).
beforeAll(async () => {
  const entries = ["/convex/messages.ts", "/convex/inference.ts", "/convex/membership/turnAccess.ts"];
  await Promise.all(entries.map((path) => modules[path]!()));
}, 120_000);

beforeEach(() => {
  vi.useFakeTimers();
  // Fakes, split so the secret scan doesn't read them as real keys.
  vi.stubEnv("OPENROUTER_API_KEY", "sk-or-" + "test-shared");
  vi.stubEnv("MCP_ENCRYPTION_KEY", btoa("k".repeat(32)));
  vi.stubEnv("FES_ACCESS_MODE", "public");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const DOWN = new Response("down for maintenance", { status: 503 });
const REFUSED = Response.json({ error: "invalid_grant" }, { status: 400 });

describe.each(["mcp_list_tools", "mcp_call_tool"])("%s", (tool) => {
  test("a sign-in that couldn't be renewed just now: connected, and worth asking again later", async () => {
    const t = setup();
    await connectTracker(t);

    expect(await told(t, tool, "Tracker", DOWN)).toMatchObject({
      integration: "Tracker",
      code: "SIGN_IN_NOT_RENEWED",
      reason: "Tracker is connected, but its sign-in couldn't be renewed just now.",
      retry: { safe: false, guidance: expect.stringMatching(/asking again in a few minutes.*don't need to reconnect/) },
    });
  });

  test("a sign-in that has expired: connected, and needs a reconnect", async () => {
    const t = setup();
    await connectTracker(t);

    expect(await told(t, tool, "Tracker", REFUSED)).toMatchObject({
      integration: "Tracker",
      code: "SIGN_IN_EXPIRED",
      reason: "Tracker is connected, but its sign-in has expired.",
      retry: { safe: false, guidance: expect.stringContaining("reconnect Tracker on the Integrations page") },
    });
  });

  test("an integration nobody connected: not connected, and the one left out still counts", async () => {
    const t = setup();
    await connectTracker(t);

    expect(await told(t, tool, "Payroll", DOWN)).toMatchObject({
      integration: "Payroll",
      code: "INTEGRATION_NOT_CONNECTED",
      reason: 'No integration named "Payroll". Connected integrations: "Tracker".',
    });
  });
});
