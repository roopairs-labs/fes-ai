// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";

/* posthog-js is a browser module, so the guard is tested against a stand-in
   that records what it was asked to do. What matters is the sequencing —
   when recording stops, when it resumes, and the cases where it must not
   resume at all — and none of that needs a real recorder. In one process Bun
   keeps a stand-in for the files that come after, so this one is only here
   for its own tests. */

let active = false;
let running = false;
let allowed = true;
let loaded = true;
let waiting: (() => void)[] = [];
const calls: string[] = [];

/* Like the real one: stopping and starting switch whether it may record. */
const recorder = {
  config: {
    get disable_session_recording() {
      return !allowed;
    },
  },
  sessionRecordingStarted: () => running,
  stopSessionRecording: () => {
    calls.push("stop");
    allowed = running = false;
  },
  startSessionRecording: () => {
    calls.push("start");
    allowed = running = true;
  },
};
const posthog = { ...(await import("./posthog")) };
mock.module("./posthog", () => ({
  ...posthog,
  withPostHog: (report: (posthog: typeof recorder) => void) => {
    if (!active) posthog.withPostHog(report as never);
    else if (loaded) report(recorder);
    else waiting.push(() => report(recorder));
  },
}));

/** PostHog arrives. It fetches its recorder first, so it hears what waited
 *  for it before it starts recording. */
function arrive() {
  loaded = true;
  for (const report of waiting.splice(0)) report();
  running = allowed;
}

const { suppressReplay, MASK_TEXT, NO_CAPTURE } = await import(
  "./replay-guard",
);

beforeAll(() => {
  active = true;
});
afterAll(() => {
  active = false;
});
beforeEach(() => {
  running = true;
  allowed = true;
  loaded = true;
  waiting = [];
  calls.length = 0;
});

describe("suppressReplay", () => {
  test("stops recording, and resumes it on release", () => {
    const release = suppressReplay();
    expect(calls).toEqual(["stop"]);
    expect(running).toBe(false);

    release();
    expect(calls).toEqual(["stop", "start"]);
    expect(running).toBe(true);
  });

  test("the last hold to leave is the one that resumes", () => {
    const first = suppressReplay();
    const second = suppressReplay();
    expect(calls).toEqual(["stop"]);

    first();
    expect(calls).toEqual(["stop"]);
    expect(running).toBe(false);

    second();
    expect(calls).toEqual(["stop", "start"]);
  });

  test("releasing twice does not resume early", () => {
    const first = suppressReplay();
    const second = suppressReplay();
    first();
    first();
    expect(running).toBe(false);

    second();
    expect(running).toBe(true);
  });

  test("never turns recording on for someone who had it off", () => {
    allowed = running = false;
    const release = suppressReplay();
    release();
    expect(calls).toEqual([]);
    expect(running).toBe(false);
  });

  test("does nothing when PostHog never loaded", () => {
    loaded = false;
    const release = suppressReplay();
    release();
    expect(calls).toEqual([]);
  });

  test("PostHog arriving while something is held doesn't get to record it", () => {
    loaded = running = false;
    const gone = suppressReplay();
    gone();
    const release = suppressReplay();
    arrive();
    expect(calls).toEqual(["stop"]);
    expect(running).toBe(false);

    release();
    expect(running).toBe(true);
  });

  test("PostHog arriving after the last hold has left records as usual", () => {
    loaded = running = false;
    suppressReplay()();
    arrive();
    expect(calls).toEqual([]);
    expect(running).toBe(true);
  });

  test("a hold taken while already suppressed keeps it suppressed", () => {
    const first = suppressReplay();
    expect(running).toBe(false);
    const second = suppressReplay();
    expect(calls).toEqual(["stop"]);
    second();
    expect(running).toBe(false);
    first();
    expect(running).toBe(true);
  });
});

describe("the masking classes", () => {
  test("MASK_TEXT carries both halves of the job", () => {
    /* rrweb's default maskTextClass censors the words in a replay;
       autocapture reads ph-sensitive before it ships the text of a clicked
       element. Neither one covers the other, so a chat needs both. */
    expect(MASK_TEXT.split(" ")).toEqual(["ph-mask", "ph-sensitive"]);
  });

  test("NO_CAPTURE is the block class, and is not the mask", () => {
    // PostHog's blockClass default. Blunter on purpose — it removes the
    // element rather than censoring it — so it must stay distinct.
    expect(NO_CAPTURE).toBe("ph-no-capture");
    expect(MASK_TEXT).not.toContain(NO_CAPTURE);
  });
});
