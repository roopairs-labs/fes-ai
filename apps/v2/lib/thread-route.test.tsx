// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { getFunctionName } from "convex/server";

/* /thread/<id> against a fake Convex client. The server's own answers for
   these ids (null summary, exists true/false) are proven in the backend
   tests (membership/pagination.test.ts); here the client turns them into
   the pane's state without throwing, and never sends a malformed id. */

type Answers = { summary: unknown; exists: boolean | Error | undefined };
let answers: Answers = { summary: undefined, exists: undefined };
const issued: Array<{ name: string; args: unknown }> = [];

const ask = (query: unknown, args: unknown = {}) => {
  if (args === "skip") return undefined;
  const name = getFunctionName(query as never);
  issued.push({ name, args });
  if (name === "threads:getForCurrentUser") return answers.summary;
  if (name === "threads:existsForCurrentUser") return answers.exists;
  if (name === "threads:listPinnedForCurrentUser") return [];
  return undefined;
};

const realConvexReact = await import("convex/react");
mock.module("convex/react", () => ({
  ...realConvexReact,
  useConvexAuth: () => ({ isLoading: false, isAuthenticated: true }),
  useQuery: (query: unknown, args: unknown) => {
    const answer = ask(query, args);
    if (answer instanceof Error) throw answer;
    return answer;
  },
  /* Optional reads (lib/use-optional-query.ts) come through here. */
  useQueries: (queries: Record<string, { query: unknown; args: unknown }>) =>
    Object.fromEntries(
      Object.entries(queries).map(([key, { query, args }]) => [key, ask(query, args)]),
    ),
  usePaginatedQuery: (query: unknown, args: unknown) => {
    if (args !== "skip") issued.push({ name: getFunctionName(query as never), args });
    return { results: [], status: "Exhausted", isLoading: false, loadMore: () => {} };
  },
}));

const { useThreadExists, useThreadSummary } = await import("./threads");
const { chatSubmitBlock, looksLikeConvexId, showComposerFor, threadRouteState } = await import(
  "./thread-route"
);
const { ThreadNotFound } = await import("@/components/thread/thread-view");

/* The decision ChatView makes for the main pane, beside a stand-in sidebar
   that must keep rendering whatever the pane says. */
function Harness({ threadId }: { threadId: string }) {
  const summary = useThreadSummary(threadId, true);
  const exists = useThreadExists(threadId, true);
  const state = threadRouteState(threadId, exists);
  return (
    <div>
      <nav>SIDEBAR</nav>
      <main>
        {state === "missing" ? (
          <ThreadNotFound onBackHome={() => {}} />
        ) : (
          `PANE ${state} ${summary === null ? "unlisted" : "listed"}`
        )}
      </main>
      {showComposerFor(state) && <footer>COMPOSER send={chatSubmitBlock(state) ?? "ok"}</footer>}
    </div>
  );
}

const VALID = "j57c4w0x1n8sd2z9q0r1m3k5v7b9h2fe";
const render = (threadId: string, next: Answers) => {
  answers = next;
  issued.length = 0;
  return renderToStaticMarkup(<Harness threadId={threadId} />);
};
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("opening /thread/<id>", () => {
  test("a malformed id: not found, sidebar present, no query sent with it", () => {
    const html = render("typo", { summary: undefined, exists: undefined });
    expect(text(html)).toContain("SIDEBAR");
    expect(text(html)).toContain("Chat not found");
    expect(issued.filter((q) => JSON.stringify(q.args).includes("typo"))).toEqual([]);
  });

  test("a truncated valid-looking id: the server says no, so not found", () => {
    const html = render(VALID.slice(0, 20), { summary: null, exists: false });
    expect(text(html)).toContain("SIDEBAR");
    expect(text(html)).toContain("Chat not found");
  });

  test("a valid id whose row is gone: not found", () => {
    const html = render(VALID, { summary: null, exists: false });
    expect(text(html)).toContain("Chat not found");
    expect(text(html)).toContain("SIDEBAR");
  });

  test("another user's thread: not found", () => {
    const html = render(VALID, { summary: null, exists: false });
    expect(text(html)).toContain("Chat not found");
  });

  test("an owned incognito thread (no summary, but it exists) renders normally", () => {
    const html = render(VALID, { summary: null, exists: true });
    expect(text(html)).not.toContain("Chat not found");
    expect(text(html)).toContain("PANE found unlisted");
  });

  test("when the check itself fails the chat still opens, and its messages say what's wrong", () => {
    const html = render(VALID, { summary: undefined, exists: new Error("Server Error") });
    expect(text(html)).toContain("PANE found");
  });

  test("while the answer is pending the pane is loading, not not-found", () => {
    const html = render(VALID, { summary: undefined, exists: undefined });
    expect(text(html)).toContain("PANE loading");
  });

  test("the shape check passes real-looking ids and rejects obvious non-ids", () => {
    expect(looksLikeConvexId(VALID)).toBe(true);
    for (const bad of ["typo", "", "J57C4W0X1N8SD2Z9Q0R1M3K5V7B9H2FE", "abc-123/../x", "a".repeat(80)]) {
      expect(looksLikeConvexId(bad)).toBe(false);
    }
  });
});

describe("the composer on /thread/<id>", () => {
  test("a missing chat has no composer and no way to send", () => {
    for (const [id, next] of [
      ["typo", { summary: undefined, exists: undefined }],
      [VALID, { summary: null, exists: false }],
    ] as const) {
      const out = text(render(id, next));
      expect(out).toContain("Chat not found");
      expect(out).not.toContain("COMPOSER");
    }
    expect(chatSubmitBlock("missing")).toBe("missing");
  });

  test("a valid chat still being looked up shows the composer but holds the send", () => {
    const out = text(render(VALID, { summary: undefined, exists: undefined }));
    expect(out).toContain("COMPOSER send=loading");
  });

  test("an owned incognito chat opened by URL can send", () => {
    const out = text(render(VALID, { summary: null, exists: true }));
    expect(out).toContain("COMPOSER send=ok");
  });

  test("home and incognito mode (no routed id) send as before", () => {
    expect(chatSubmitBlock(threadRouteState(null, undefined))).toBeNull();
    expect(showComposerFor("none")).toBe(true);
  });
});
