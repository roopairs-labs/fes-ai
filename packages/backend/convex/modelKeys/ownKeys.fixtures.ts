import { convexTest } from "convex-test";
import { vi } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";
import type { ModelKeyProvider } from "./tables";

/* People, made-up keys and made-up providers for the tests of OpenAI and
   Anthropic keys. */

/* The glob stays inside: the authz suite loads every file in convex/, under
   bun, which has no glob. */
export const setup = () => convexTest(schema, import.meta.glob("/convex/**/*.ts"));
export type T = ReturnType<typeof setup>;

export const DIRECT = ["openai", "anthropic"] as const;
export type Direct = (typeof DIRECT)[number];

// Fakes, split so the secret scan doesn't read them as real keys.
export const KEYS: Record<ModelKeyProvider, string> = {
  openrouter: "sk-or-" + "test-alice-0001",
  openai: "sk-proj-" + "test-alice-0002",
  anthropic: "sk-ant-" + "test-alice-0003",
};

export const as = (t: T, subject: string) =>
  t.withIdentity({ subject, issuer: "https://test.fes.ai", tokenIdentifier: `https://test.fes.ai|${subject}` });

/** One person's dealings with one provider's key. */
export function keysOf(t: T, who: string, provider: ModelKeyProvider) {
  const person = as(t, who);
  return {
    save: (apiKey = KEYS[provider]) => person.action(api.modelKeys.manage.save, { provider, apiKey }),
    recheck: () => person.action(api.modelKeys.manage.recheck, { provider }),
    remove: () => person.mutation(api.modelKeys.manage.remove, { provider }),
    settings: () => person.query(api.modelKeys.manage.settings, { provider }),
  };
}

export const storedKeys = (t: T) => t.run((ctx) => ctx.db.query("userModelKeys").collect());

export type Answer =
  | "valid"
  | "unknown_key"
  | "cannot_list"
  | "needs_workspace"
  | "bad_request"
  | "rate_limited"
  | "broken"
  | "overloaded"
  | "blocked_on_the_way"
  | "page"
  | "no_list"
  | "endless"
  | "down";

/* Each repeats the key back, as a careless provider or proxy might. None of it
   may reach the person or a log. */
function respond(answer: Exclude<Answer, "down">, url: string, key: string): Response {
  const refuse = (status: number, message: string) =>
    Response.json({ error: { type: "error", message: `${message} (${key})` } }, { status });
  switch (answer) {
    /* OpenRouter tells about the key itself, the others list their models. */
    case "valid":
      return Response.json({ data: url.endsWith("/api/v1/key") ? { label: "a-key" } : [{ id: "a-model" }] });
    case "unknown_key":
      return refuse(401, "Incorrect API key provided");
    case "cannot_list":
      return refuse(403, "Missing scopes: api.model.read");
    case "needs_workspace":
      return refuse(400, "This API key is not scoped to a workspace");
    case "bad_request":
      return refuse(400, "Something else was wrong with the request");
    case "rate_limited":
      return refuse(429, "Rate limit reached");
    case "broken":
      return refuse(500, "The server had an error");
    case "overloaded":
      return refuse(529, "Overloaded");
    case "blocked_on_the_way":
      return new Response(`<html>Access denied for ${key}</html>`, { status: 403 });
    /* A 200 that isn't the list, as when something in between answers. */
    case "page":
      return new Response(`<html>Back soon (${key})</html>`, { headers: { "content-type": "text/html" } });
    case "no_list":
      return Response.json({ status: "ok", message: key });
    case "endless":
      return new Response(
        new ReadableStream({ pull: (controller) => controller.enqueue(new Uint8Array(1024 * 1024)) }),
      );
  }
}

export type Sent = { url: string; method: string; headers: Record<string, string> };

/** Every provider answering one way. Returns what was asked of them. */
export function providersSay(answer: Answer): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = Object.fromEntries(new Headers(init?.headers));
    sent.push({ url: String(input), method: init?.method ?? "GET", headers });
    if (answer === "down") throw new TypeError("network down");
    return respond(answer, String(input), (headers.authorization ?? "").replace("Bearer ", ""));
  });
  return sent;
}

export function stubKeyEnv() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  vi.stubEnv("MODEL_KEY_ENCRYPTION_KEY", btoa(String.fromCharCode(...bytes)));
  vi.stubEnv("FES_OWN_KEYS", "openai,anthropic");
  vi.stubEnv("OPENROUTER_API_KEY", "");
  vi.stubEnv("AUTUMN_SECRET_KEY", "");
}
