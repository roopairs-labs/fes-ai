// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { getFunctionName } from "convex/server";

/* What a tab saves of a locked reply that failed: the reason, sealed with the
   chat's key. The hook runs for real; the server's two ends stand in. */

const REASON = "The model is overloaded.";
const threadId = "j57lockedfailedreply00000000000a";

let active = false;
let save!: (args: Record<string, unknown>) => void;
const saved = new Promise<Record<string, unknown>>((resolve) => (save = resolve));

const convexReact = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...convexReact,
  useMutation: (ref: never) => {
    if (!active) return convexReact.useMutation(ref);
    return async (args: Record<string, unknown>) => {
      if (getFunctionName(ref) === "lockedThreads:finishLockedTurn") save(args);
      return { userMessageId: "p1", assistantId: "r1", attemptId: "attempt-1" };
    };
  },
  useQueries: (requests: Record<string, { query: never }>) =>
    active
      ? Object.fromEntries(Object.keys(requests).map((key) => [key, { tiers: ["Fast"], slugs: [], known: true }]))
      : convexReact.useQueries(requests as never),
}));
const clerk = { ...(await import("@clerk/nextjs")) };
mock.module("@clerk/nextjs", () => ({
  ...clerk,
  useAuth: () => (active ? { getToken: async () => "token" } : clerk.useAuth()),
}));

const { useLockedMessageActions } = await import("./use-locked-thread");
const { holdKey, forgetKey } = await import("./keyring");
const { open } = await import("./crypto");

process.env.NEXT_PUBLIC_CONVEX_SITE_URL = "https://example.convex.site";
const realFetch = globalThis.fetch;
let key: CryptoKey;

beforeAll(async () => {
  active = true;
  key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  holdKey(threadId, key, "lock-1");
});
afterAll(() => {
  active = false;
  globalThis.fetch = realFetch;
  forgetKey(threadId);
});

test("the reason a reply failed is sealed before it is saved", async () => {
  globalThis.fetch = (async () =>
    new Response(`${JSON.stringify({ t: "error", message: REASON })}\n`)) as unknown as typeof fetch;
  let actions!: ReturnType<typeof useLockedMessageActions>;
  const Capture = () => {
    actions = useLockedMessageActions();
    return null;
  };
  renderToStaticMarkup(<Capture />);
  await actions.send({ threadId, text: "why is the walk-in warm", model: "Fast", thinking: false, history: [] });

  const args = await saved;
  expect(args.status).toBe("error");
  expect(JSON.stringify(args)).not.toContain(REASON);
  expect(await open(key, String(args.content))).toBe(REASON);
});
