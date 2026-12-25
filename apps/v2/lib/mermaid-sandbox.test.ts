// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { readRenderRequest } from "./mermaid-frame";
import { renderMermaidInFrame } from "./mermaid-sandbox";

/* A fake page and frames on a virtual clock. Each frame behaves like the
   real one: it says ready once loaded and draws one request at a time, each
   taking `renderMs`. A frame sent a request while `frameAnswers` is off hangs
   for good, like a wedged Mermaid render. */
type Timer = { at: number; seq: number; run: () => void };
type FakeFrame = { busyUntil: number; hung: boolean; win: { postMessage(data: unknown): void } };
let now = 0;
let seq = 0;
let timers: Timer[] = [];
let listener: ((event: { source: unknown; data: unknown }) => void) | null = null;
let renderMs = 10_000;
let frameAnswers = true;
const frames: FakeFrame[] = [];
const sent: number[] = [];

function makeFrame(): FakeFrame {
  const frame: FakeFrame = {
    busyUntil: 0,
    hung: false,
    win: {
      postMessage(data: unknown) {
        const request = readRenderRequest(data);
        if (!request) return;
        sent.push(request.id);
        if (!frameAnswers) frame.hung = true;
        if (frame.hung) return;
        frame.busyUntil = Math.max(now, frame.busyUntil) + renderMs;
        later(frame.busyUntil - now, () =>
          deliver(frame, { type: "whirl-mermaid-result", id: request.id, svg: `<svg id="r${request.id}"></svg>` }),
        );
      },
    },
  };
  frames.push(frame);
  return frame;
}

function later(ms: number, run: () => void): number {
  const timer = { at: now + ms, seq: ++seq, run };
  timers.push(timer);
  return timer.seq;
}

function deliver(frame: FakeFrame, data: unknown) {
  listener?.({ source: frame.win, data });
}

async function flush() {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

async function advance(ms: number) {
  const end = now + ms;
  await flush();
  for (;;) {
    timers.sort((a, b) => a.at - b.at || a.seq - b.seq);
    const next = timers[0];
    if (!next || next.at > end) break;
    timers.shift();
    now = next.at;
    next.run();
    await flush();
  }
  now = end;
  await flush();
}

const saved = { window: (globalThis as Record<string, unknown>).window, document: (globalThis as Record<string, unknown>).document };

beforeAll(() => {
  (globalThis as Record<string, unknown>).window = {
    setTimeout: (run: () => void, ms: number) => later(ms, run),
    clearTimeout: (id: number) => {
      timers = timers.filter((timer) => timer.seq !== id);
    },
    addEventListener: (_type: string, fn: typeof listener) => {
      listener = fn;
    },
    removeEventListener: () => {
      listener = null;
    },
  };
  (globalThis as Record<string, unknown>).document = {
    createElement: () => {
      const fake = makeFrame();
      return { style: {}, setAttribute() {}, remove() {}, contentWindow: fake.win, fake };
    },
    body: {
      appendChild(element: { fake: FakeFrame }) {
        later(50, () => deliver(element.fake, { type: "whirl-mermaid-ready" }));
      },
    },
  };
});

afterAll(() => {
  Object.assign(globalThis, saved);
});

describe("renderMermaidInFrame", () => {
  test("five diagrams queued at once, 10 s each, all draw", async () => {
    renderMs = 10_000;
    const results = Promise.all([0, 1, 2, 3, 4].map(() => renderMermaidInFrame("flowchart LR\nA-->B", false)));
    await advance(60_000);
    const svgs = await results;
    expect(svgs.every((svg) => typeof svg === "string")).toBe(true);
  });

  test("a render that never answers gives up after 15 s and the next one still draws", async () => {
    frameAnswers = false;
    const stuck = renderMermaidInFrame("flowchart LR\nA-->B", false);
    await advance(15_001);
    expect(await stuck).toBeNull();
    frameAnswers = true;
    const next = renderMermaidInFrame("flowchart LR\nC-->D", false);
    await advance(10_100);
    expect(await next).toBe(`<svg id="r${sent.at(-1)}"></svg>`);
  });

  test("a hung render replaces the frame, so the next queued diagram draws in a fresh one", async () => {
    // Opus review of 84e56d3: a wedged frame gave null at 15.2 s, then again
    // at 30.4 s for the diagram queued behind it.
    renderMs = 10_000;
    const framesBefore = frames.length;
    frameAnswers = false;
    const hung = renderMermaidInFrame("flowchart LR\nA-->B", false);
    const behind = renderMermaidInFrame("flowchart LR\nC-->D", false);
    await flush();
    frameAnswers = true;
    await advance(15_001);
    expect(await hung).toBeNull();
    await advance(10_100);
    expect(await behind).toBe(`<svg id="r${sent.at(-1)}"></svg>`);
    expect(frames.length).toBe(framesBefore + 1);
  });

  test("a request still waiting after about 60 s in total gives up", async () => {
    renderMs = 14_000;
    const queued = Array.from({ length: 6 }, () => renderMermaidInFrame("flowchart LR\nA-->B", false));
    await advance(100_000);
    const svgs = await Promise.all(queued);
    // 14 s each: the first four finish within 60 s, the later ones hit the cap.
    expect(svgs.slice(0, 4).every((svg) => typeof svg === "string")).toBe(true);
    expect(svgs.slice(4)).toEqual([null, null]);
  });

  test("a request that hits the 60 s cap while in flight also replaces the frame", async () => {
    // Grok review of the sandbox on main: the cap answered null but left the
    // hung frame in place, so the next diagram waited out its own 15 s there.
    renderMs = 14_000;
    frameAnswers = true;
    const start = now;
    const queued = Array.from({ length: 5 }, () => renderMermaidInFrame("flowchart LR\nA-->B", false));
    await advance(50_000);
    // The fifth is sent at about 56 s, to a frame that then hangs.
    frameAnswers = false;
    await advance(start + 57_000 - now);
    frameAnswers = true;
    await advance(start + 59_000 - now);
    const framesBefore = frames.length;
    const next = renderMermaidInFrame("flowchart LR\nC-->D", false);
    await advance(start + 60_001 - now);
    expect((await Promise.all(queued)).at(-1)).toBeNull();
    // Past its own 15 s limit, so the old behaviour answers null instead.
    await advance(15_500);
    expect(await next).toBe(`<svg id="r${sent.at(-1)}"></svg>`);
    expect(frames.length).toBe(framesBefore + 1);
  });
});
