// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, mock, test } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { unstable_doesMiddlewareMatch as runsOn } from "next/experimental/testing/server";
import { NextRequest, type NextFetchEvent } from "next/server";

/* What Axiom receives when an invitee opens /invite/<token>. The real proxy,
   the real @axiomhq SDKs and the real server logger run end to end; only the
   network client at the very edge (@axiomhq/js) is a stand-in that keeps the
   batches it was asked to ingest. */

const TOKEN = "sample_invite_".padEnd(43, "x");
const TICKET = "sample-ticket.".padEnd(60, "y");
const ingested: unknown[] = [];

class FakeAxiom {
  ingest(_dataset: string, events: unknown[]) {
    ingested.push(...events);
  }
  async flush() {}
  appendAxiomClient() {}
}

mock.module("server-only", () => ({}));
mock.module("@axiomhq/js", () => ({
  Axiom: FakeAxiom,
  AxiomWithoutBatching: class {},
}));
/* The rest stays as it is: a name left out here is missing for every test file
   that runs after this one. */
const clerkServer = { ...(await import("@clerk/nextjs/server")) };
mock.module("@clerk/nextjs/server", () => ({
  ...clerkServer,
  clerkMiddleware:
    (
      handler: (
        auth: () => Promise<{ userId: string | null }>,
        request: NextRequest,
        event: { waitUntil(p: Promise<unknown>): void },
      ) => Promise<Response>,
    ) =>
    (request: NextRequest, event: { waitUntil(p: Promise<unknown>): void }) =>
      handler(async () => ({ userId: null }), request, event),
}));

// Next's runtime provides this global; @axiomhq/nextjs reads it at import.
Object.assign(globalThis, { AsyncLocalStorage });
process.env.AXIOM_TOKEN = "test-token";
process.env.AXIOM_DATASET = "test-dataset";

const { config, default: proxy } = await import("./proxy");
const { POST: axiomRoute } = await import("./app/api/axiom/route");
const { onRequestError } = await import("./instrumentation");

const pending: Promise<unknown>[] = [];
const event = {
  waitUntil: (p: Promise<unknown>) => void pending.push(p),
} as unknown as NextFetchEvent;

async function drain() {
  await Promise.all(pending.splice(0));
  const out = JSON.stringify(ingested);
  ingested.length = 0;
  return out;
}

describe("invitation links never reach Axiom", () => {
  test("the proxy's request log carries the route, not the token", async () => {
    const response = await proxy(
      new NextRequest(`https://fes.ai/invite/${TOKEN}`, {
        headers: {
          accept: "text/html",
          referer: `https://fes.ai/invite/${TOKEN}`,
        },
      }),
      event,
    );
    const logged = await drain();

    expect(logged).not.toContain(TOKEN);
    expect(logged).toContain("GET /invite/[token]");
    // The request itself goes through untouched.
    expect(response?.headers.get("x-middleware-next")).toBe("1");
  });

  test("a later page's referer is scrubbed too, including encoded redirects", async () => {
    await proxy(
      new NextRequest("https://fes.ai/sign-in?x=1", {
        headers: {
          referer: `https://fes.ai/sign-in?redirect_url=https%3A%2F%2Ffes.ai%2Finvite%2F${TOKEN}`,
        },
      }),
      event,
    );
    const logged = await drain();

    expect(logged).not.toContain(TOKEN);
    expect(logged).toContain("%2Finvite%2F[token]");
  });

  test("browser logs relayed through /api/axiom are scrubbed", async () => {
    // The shape @axiomhq/react's WebVitals posts, sent with logger.raw.
    const webVital = {
      level: "info",
      message: "LCP",
      fields: { path: `/invite/${TOKEN}`, href: `https://fes.ai/orders#url=https%3A%2F%2Fhd.com&qty=2` },
      source: "web-vital",
    };
    const response = await axiomRoute(
      new Request("https://fes.ai/api/axiom", {
        method: "POST",
        headers: { origin: "https://fes.ai" },
        body: JSON.stringify([webVital]),
      }),
    );
    const logged = await drain();

    expect(response.status).toBe(200);
    expect(logged).not.toContain(TOKEN);
    expect(logged).not.toContain("qty=2");
    expect(logged).toContain("/invite/[token]");
    expect(logged).toContain("https://fes.ai/orders");
  });

  test("a render error on the invite page is logged without its path", async () => {
    await onRequestError(
      new Error("boom"),
      {
        path: `/invite/${TOKEN}`,
        method: "GET",
        headers: { referer: `https://fes.ai/invite/${TOKEN}` },
      },
      {
        routerKind: "App Router",
        routePath: "/invite/[token]",
        routeType: "render",
        renderSource: "react-server-components",
        revalidateReason: undefined,
      },
    );
    const logged = await drain();

    expect(logged).toContain("boom");
    expect(logged).not.toContain(TOKEN);
  });

  test("a render error where Clerk sent someone back is logged without the ticket", async () => {
    await onRequestError(
      new Error("boom"),
      {
        path: `/join?__clerk_ticket=${TICKET}&__clerk_status=sign_up`,
        method: "GET",
        headers: { referer: `https://fes.ai/join?__clerk_ticket=${TICKET}` },
      },
      {
        routerKind: "App Router",
        routePath: "/join",
        routeType: "render",
        renderSource: "react-server-components",
        revalidateReason: undefined,
      },
    );
    const logged = await drain();

    expect(logged).toContain("/join?__clerk_ticket=[token]");
    expect(logged).not.toContain(TICKET);
  });
});

test("a post from a host app with a sign-in pass reaches neither the log nor Clerk", () => {
  const runs = (path: string) => runsOn({ config, nextConfig: {}, url: `https://fes.ai${path}` });
  expect(runs("/host-sign-in")).toBe(false);
  expect(["/host-sign-in/open", "/host-sign-in/ticket", "/host-sign-in-other", "/", "/orders"].map(runs)).toEqual(
    Array(5).fill(true),
  );
});

describe("error logs", () => {
  test("keep where a request came from, never the session cookie or a ticket in another header", async () => {
    await onRequestError(
      new Error("boom"),
      {
        path: "/join",
        method: "GET",
        headers: {
          host: "fes.ai",
          referer: `https://fes.ai/join?__clerk_ticket=${TICKET}`,
          "user-agent": "Safari",
          cookie: "__session=sample-session",
          authorization: "Bearer sample-bearer",
          "next-router-state-tree": encodeURIComponent(`__PAGE__?{"__clerk_ticket":"${TICKET}"}`),
        },
      },
      {
        routerKind: "App Router",
        routePath: "/join",
        routeType: "render",
        renderSource: "react-server-components",
        revalidateReason: undefined,
      },
    );
    const logged = await drain();

    expect(logged).toContain("boom");
    expect(logged).toContain(
      '"headers":{"host":"fes.ai","referer":"https://fes.ai/join?__clerk_ticket=[token]","user-agent":"Safari"}',
    );
    expect(logged).not.toContain("sample-session");
    expect(logged).not.toContain("sample-bearer");
    expect(logged).not.toContain(TICKET);
  });
});
