// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import type { CaptureLogOptions, CaptureOptions, CaptureResult, PostHogConfig } from "posthog-js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

/* What PostHog would receive. posthog-js needs a browser, so a stand-in
   records the config `init` was given and every explicit capture. Its
   `before_send` is the hook the real SDK runs on every outgoing event
   (posthog-core.js `_runBeforeSend`, 1.407.2), so feeding it the shapes the
   SDK builds for automatic events is what the vendor would see. */

const TOKEN = "sample_invite_".padEnd(43, "x");
const TICKET = "sample-ticket.".padEnd(60, "y");
const ORDER_HASH = "#url=https%3A%2F%2Fwww.homedepot.com%2Fp%2F123&qty=2&title=Filter";

let config: Partial<PostHogConfig> | undefined;
let online = true;
const captured: { event: string; properties: Record<string, unknown>; timestamp?: Date }[] = [];
const errors: { error: unknown; properties: Record<string, unknown> }[] = [];

mock.module("posthog-js", () => ({
  default: {
    init: (_token: string, given: Partial<PostHogConfig>) => {
      if (!online) throw new Error("offline");
      config = given;
    },
    capture: (event: string, properties: Record<string, unknown>, options?: CaptureOptions) => {
      captured.push({ event, properties, ...options });
    },
    captureException: (error: unknown, properties: Record<string, unknown>) => void errors.push({ error, properties }),
  },
}));

const storage = new Map<string, string>();
const listeners = new Map<string, (event?: object) => void>();
const BROWSER_GLOBALS = ["document", "location", "sessionStorage", "window"] as const;
const saved = BROWSER_GLOBALS.map((key) => Object.getOwnPropertyDescriptor(globalThis, key));
afterAll(() => {
  // Other test files share this process, so put things back as they were.
  BROWSER_GLOBALS.forEach((key, i) => {
    const descriptor = saved[i];
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as Record<string, unknown>)[key];
  });
});
Object.assign(globalThis, {
  document: { referrer: "", readyState: "complete" },
  location: new URL("https://fes.ai/"),
  sessionStorage: {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
  },
  window: {
    addEventListener: (kind: string, listener: () => void) => void listeners.set(kind, listener),
    removeEventListener: (kind: string) => void listeners.delete(kind),
  },
});
process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN = "phc_test";

/* A fresh module instance: another test file may already have loaded this one
   without a project token, which it reads once at load. */
type PostHogModule = typeof import("./posthog");
const freshPostHog = (name: string): Promise<PostHogModule> => import(`./posthog?${name}`);
/** Resolves once PostHog has loaded and been given what waited for it. */
const arrival = ({ withPostHog }: PostHogModule) =>
  new Promise<void>((arrived) => withPostHog(() => arrived()));

const posthog = await freshPostHog("with-token");
mock.module("./posthog", () => ({ ...posthog }));
const { captureVisitorLanded } = await import("./funnel");
const { TopicEvents, useTopicEvent } = await import("./topic-events");

posthog.initializePostHog();
await arrival(posthog);
const beforeSend = config?.before_send as (e: CaptureResult | null) => CaptureResult | null;

function send(event: string, properties: Record<string, unknown>, extra: Partial<CaptureResult> = {}) {
  return beforeSend({ uuid: "u", event, properties, ...extra } as CaptureResult);
}

beforeEach(() => {
  captured.length = 0;
  errors.length = 0;
  storage.clear();
  Object.assign(document, { referrer: "", readyState: "complete" });
});

describe("before PostHog is in", () => {
  const go = (address: string) => void (location.href = new URL(address, location.href).href);

  test("what happens is kept with its own page and time, and sent in order once the page is up", async () => {
    Object.assign(document, { readyState: "loading" });
    const before = Date.now();
    go("/about?utm_source=trade-show#prices");
    const late = await freshPostHog("page-still-loading");
    late.initializePostHog();
    late.captureEvent("visitor_landed", { path: "/about" });
    go("/pricing");
    late.captureEvent("paywall_viewed", { source: "pricing_page" });
    await new Promise((done) => setTimeout(done, 5));
    expect(captured).toEqual([]);

    const landing = { $current_url: "https://fes.ai/about?utm_source=trade-show", $host: "fes.ai", $pathname: "/about" };
    const next = { $current_url: "https://fes.ai/pricing", $host: "fes.ai", $pathname: "/pricing" };
    const up = Date.now();
    listeners.get("load")!();
    await arrival(late);
    expect(captured.map(({ event, properties }) => [event, properties])).toEqual([
      ["$pageview", landing],
      ["visitor_landed", { ...landing, path: "/about" }],
      ["paywall_viewed", { ...next, source: "pricing_page" }],
    ]);
    for (const { timestamp } of captured) {
      expect(timestamp!.getTime()).toBeGreaterThanOrEqual(before);
      expect(timestamp!.getTime()).toBeLessThanOrEqual(up);
    }
  });

  test("someone still on the page they landed on is counted by PostHog itself, once", async () => {
    const same = await freshPostHog("still-there");
    same.initializePostHog();
    await arrival(same);
    expect(captured).toEqual([]);
  });

  test("an error waits for it too, with the page it happened on, and only the first few", async () => {
    Object.assign(document, { readyState: "loading" });
    go("/about");
    const late = await freshPostHog("fails-early");
    late.initializePostHog();
    const crash = new Error("This page couldn't start.");
    listeners.get("error")!({ error: crash });
    for (let i = 0; i < 50; i++) listeners.get("unhandledrejection")!({ reason: i });
    go("/pricing");
    expect(errors).toEqual([]);

    listeners.get("load")!();
    await arrival(late);
    expect(errors).toHaveLength(10);
    expect(errors[0]).toMatchObject({ error: crash, properties: { $pathname: "/about" } });
    /* From here on PostHog watches for them itself. */
    expect([...listeners.keys()]).not.toContain("error");
    expect([...listeners.keys()]).not.toContain("unhandledrejection");
  });

  test("a load that fails is tried again by the next event", async () => {
    online = false;
    const retried = await freshPostHog("offline-at-first");
    retried.captureEvent("thread_renamed");
    await new Promise((done) => setTimeout(done, 5));
    online = true;
    retried.captureEvent("thread_deleted");
    await arrival(retried);
    expect(captured.map(({ event }) => event)).toEqual(["thread_deleted"]);
  });
});

describe("PostHog setup", () => {
  test("installs the scrubber, drops URL hashes, and turns replay off", () => {
    expect(typeof config?.before_send).toBe("function");
    expect(config?.disable_capture_url_hashes).toBe(true);
    expect(config?.disable_session_recording).toBe(true);
  });

  test("asks for no feature flags, because that request skips the scrubber", () => {
    expect(config?.advanced_disable_feature_flags).toBe(true);
  });

  test("sends the events the app names, and nothing about what was clicked", () => {
    expect(config?.autocapture).toBe(false);
    expect(config?.capture_dead_clicks).toBe(false);
  });
});

describe("automatic capture never carries an invitation token or order hash", () => {
  test("pageview, session and initial person properties", () => {
    const out = JSON.stringify(
      send(
        "$pageview",
        {
          $current_url: `https://fes.ai/invite/${TOKEN}`,
          $pathname: `/invite/${TOKEN}`,
          $referrer: `https://fes.ai/invite/${TOKEN}`,
          $session_entry_url: `https://fes.ai/invite/${TOKEN}?utm=x`,
          $prev_pageview_pathname: `/invite/${TOKEN}`,
          token: "phc_test",
        },
        {
          $set_once: { $initial_current_url: `https://fes.ai/invite/${TOKEN}` },
          $set: { $current_url: `https://fes.ai/orders${ORDER_HASH}` },
        },
      ),
    );

    expect(out).not.toContain(TOKEN);
    expect(out).not.toContain("homedepot");
    expect(out).toContain('"$pathname":"/invite/[token]"');
    expect(out).toContain('"$current_url":"https://fes.ai/orders"');
    expect(out).toContain('"token":"phc_test"');
  });

  test("autocaptured hrefs, heatmap keys, and Clerk's encoded redirect", () => {
    const out = JSON.stringify([
      send("$autocapture", {
        $elements_chain: `a:attr__href="/invite/${TOKEN}"nth-child="1"`,
        $elements: [{ attr__href: `/orders${ORDER_HASH}` }],
      }),
      send("$$heatmap", {
        $heatmap_data: { [`https://fes.ai/invite/${TOKEN}`]: [{ x: 1, y: 2 }] },
      }),
      send("$pageview", {
        $current_url: `https://fes.ai/sign-in?redirect_url=https%3A%2F%2Ffes.ai%2Finvite%2F${TOKEN}`,
      }),
      send("$pageview", {
        $current_url: `https://fes.ai/sign-in?redirect_url=https%3A%2F%2Ffes.ai%2Forders%23url%3Dhttps%253A%252F%252Fwww.homedepot.com&x=1`,
      }),
    ]);

    expect(out).not.toContain(TOKEN);
    expect(out).not.toContain("homedepot");
    expect(out).toContain("https://fes.ai/invite/[token]");
    expect(out).toContain("%2Finvite%2F[token]");
    expect(out).toContain("%2Forders&x=1");
  });

  test("one-time sign-in tickets, on the page they land on and inside a redirect", () => {
    const out = JSON.stringify([
      send("$pageview", {
        $current_url: `https://fes.ai/join?__clerk_ticket=${TICKET}&__clerk_status=sign_up&x=1`,
        $referrer: `https://fes.ai/try/accept?ticket=${TICKET}`,
      }),
      send("$pageview", {
        $current_url: `https://fes.ai/sign-in?redirect_url=https%3A%2F%2Ffes.ai%2Fjoin%3F__clerk_ticket%3D${TICKET}&x=1`,
      }),
    ]);

    expect(out).not.toContain(TICKET);
    expect(out).toContain("https://fes.ai/join?__clerk_ticket=[token]&");
    expect(out).toContain("https://fes.ai/try/accept?ticket=[token]");
    expect(out).toContain("%2Fjoin%3F__clerk_ticket%3D[token]&x=1");
  });

  test("a page view goes without the tab's title", () => {
    const out = send("$pageview", { $current_url: "https://fes.ai/thread/t1", title: "Walk-in at Elm Street" });
    expect(out?.properties).toEqual({ $current_url: "https://fes.ai/thread/t1" });
  });

  test("replay never leaves, whatever started it", () => {
    expect(send("$snapshot", { $snapshot_data: [{ type: 2, cv: "2024-10", data: "\u001f\u008b" }] })).toBeNull();
  });

  test("ordinary events pass through", () => {
    const out = send("message_sent", { thread: "t1", $current_url: "https://fes.ai/c/abc" });
    expect(out?.properties).toEqual({ thread: "t1", $current_url: "https://fes.ai/c/abc" });
  });
});

describe("a recording of the browser's console, which skips before_send", () => {
  const record = config?.logs?.beforeSend as (log: CaptureLogOptions) => CaptureLogOptions;

  test("the message, its details and the page's address are scrubbed", () => {
    location.href = `https://fes.ai/invite/${TOKEN}${ORDER_HASH}`;
    const out = record({
      level: "error",
      body: `Failed to load https://fes.ai/join?__clerk_ticket=${TICKET}&x=1`,
      attributes: { "log.source": "console.error", "arg.0": { from: `/invite/${TOKEN}` } },
    });

    expect(out).toEqual({
      level: "error",
      body: "Failed to load https://fes.ai/join?__clerk_ticket=[token]&x=1",
      attributes: {
        "url.full": "https://fes.ai/invite/[token]",
        "log.source": "console.error",
        "arg.0": { from: "/invite/[token]" },
      },
    });
  });
});

describe("the explicit landing event", () => {
  test("reports the invitation route, never the link", () => {
    (globalThis as unknown as { document: { referrer: string } }).document.referrer =
      `https://fes.ai/invite/${TOKEN}`;
    captureVisitorLanded(`/invite/${TOKEN}`, false);

    expect(captured).toEqual([
      {
        event: "visitor_landed",
        properties: {
          path: "/invite/[token]",
          signed_in: false,
          referrer: "https://fes.ai/invite/[token]",
        },
      },
    ]);
  });
});

describe("which integration came up in a chat", () => {
  function Card() {
    const captureTopic = useTopicEvent();
    captureTopic("integration_suggestion_shown", { integrations: ["QuickBooks"], query: "compressor invoices" });
    captureTopic("integration_suggestion_clicked", { integration: "QuickBooks" });
    return null;
  }
  const card = createElement(Card);
  const inChat = (ordinary: boolean) => createElement(TopicEvents.Provider, { value: ordinary }, card);
  function reported(page: ReturnType<typeof createElement>) {
    captured.length = 0;
    renderToStaticMarkup(page);
    return captured.map(({ event }) => event);
  }

  test("is reported from an ordinary chat", () => {
    expect(reported(inChat(true))).toEqual(["integration_suggestion_shown", "integration_suggestion_clicked"]);
  });

  test("isn't reported from an incognito chat, or from one that doesn't say what it is", () => {
    expect(reported(inChat(false))).toEqual([]);
    expect(reported(card)).toEqual([]);
  });
});
