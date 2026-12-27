// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import type { CaptureLogOptions, CaptureResult, PostHogConfig } from "posthog-js";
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
let loaded = false;
const captured: { event: string; properties: Record<string, unknown> }[] = [];

mock.module("posthog-js", () => ({
  default: {
    get __loaded() {
      return loaded;
    },
    init: (_token: string, given: Partial<PostHogConfig>) => {
      config = given;
      loaded = true;
    },
    capture: (event: string, properties: Record<string, unknown>) => {
      captured.push({ event, properties });
    },
  },
}));

const storage = new Map<string, string>();
const BROWSER_GLOBALS = ["document", "location", "sessionStorage"] as const;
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
  document: { referrer: "" },
  location: { href: "" },
  sessionStorage: {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
  },
});
process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN = "phc_test";

/* Fresh module instances: another test file may already have loaded these
   without a project token, which `lib/posthog` reads once at load. */
const posthogModule: string = "./posthog?with-token";
const funnelModule: string = "./funnel?with-token";
const { initializePostHog } = (await import(posthogModule)) as typeof import("./posthog");
const { captureVisitorLanded } = (await import(funnelModule)) as typeof import("./funnel");
const { TopicEvents, useTopicEvent } = await import("./topic-events");

initializePostHog();
const beforeSend = config?.before_send as (e: CaptureResult | null) => CaptureResult | null;

function send(event: string, properties: Record<string, unknown>, extra: Partial<CaptureResult> = {}) {
  return beforeSend({ uuid: "u", event, properties, ...extra } as CaptureResult);
}

beforeEach(() => {
  captured.length = 0;
  storage.clear();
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
