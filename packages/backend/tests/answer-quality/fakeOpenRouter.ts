import { appendFileSync } from "node:fs";

import { streamed } from "./chat";

/* Loaded before score.ts in a test. It stands where OpenRouter is, writes down
   the key it was sent and repeats it in its answer, which nothing real does. */

const { FAKE_LOG = "", FAKE_REFUSES } = process.env;

globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
  const key = new Headers(init?.headers).get("authorization");
  appendFileSync(FAKE_LOG, `${JSON.stringify({ url: String(url), key })}\n`);
  if (FAKE_REFUSES) return Response.json({ error: { code: 401, message: `No user has ${key}` } }, { status: 401 });
  const { body, type } = streamed(`What's your ZIP code? You sent ${key}.`, 0.0004);
  return new Response(body, { headers: { "content-type": type } });
}) as typeof fetch;
