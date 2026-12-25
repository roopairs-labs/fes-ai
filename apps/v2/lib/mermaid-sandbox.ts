/* The page half of the Mermaid frame (lib/mermaid-frame.ts): one hidden
   frame per page, requests numbered and answered by message. The frame draws
   one diagram at a time, so the page sends one at a time too: each render's
   15 s limit starts when it is sent, not while it waits behind others, and a
   request gives up after 60 s in total. A render that hits its 15 s limit,
   or the 60 s cap while it is in flight, takes the frame with it, so a hung Mermaid can't hold up the diagrams
   queued behind it. Anything that goes wrong (the frame
   doesn't load, a render takes too long) answers null, and the diagram shows
   as source. */

import {
  MERMAID_FRAME_PATH,
  MERMAID_FRAME_SANDBOX,
  readFrameMessage,
  type MermaidRenderRequest,
} from "./mermaid-frame";

const READY_TIMEOUT_MS = 20_000;
const RENDER_TIMEOUT_MS = 15_000;
const TOTAL_TIMEOUT_MS = 60_000;

/* Laid out (Mermaid measures text and the gantt chart reads its width) but
   invisible, untouchable and out of the tab order. */
const HIDDEN_FRAME_STYLE =
  "position:fixed;left:0;top:0;width:1024px;height:768px;border:0;opacity:0;pointer-events:none;z-index:-1;";

let frame: HTMLIFrameElement | null = null;
let ready: Promise<Window> | null = null;
let markReady: (() => void) | null = null;
let nextRequestId = 0;

type Job = {
  request: MermaidRenderRequest;
  resolve: (svg: string | null) => void;
  totalTimer: number;
  renderTimer?: number;
};
const waiting: Job[] = [];
let active: Job | null = null;

function finish(job: Job, svg: string | null) {
  window.clearTimeout(job.totalTimer);
  if (job.renderTimer !== undefined) window.clearTimeout(job.renderTimer);
  const index = waiting.indexOf(job);
  if (index >= 0) waiting.splice(index, 1);
  job.resolve(svg);
  if (active === job) {
    active = null;
    void sendNext();
  }
}

async function sendNext() {
  if (active || waiting.length === 0) return;
  const job = waiting[0];
  active = job;
  let target: Window;
  try {
    target = await frameWindow();
  } catch {
    // teardown() has already answered every job.
    return;
  }
  if (active !== job) return;
  waiting.shift();
  job.renderTimer = window.setTimeout(() => {
    // A render that hangs would wedge the frame for every diagram behind it,
    // so the frame is replaced and the next one is sent to a fresh frame.
    dropFrame();
    finish(job, null);
  }, RENDER_TIMEOUT_MS);
  // The frame is an opaque origin, so there is no origin to name; it holds
  // nothing, and only its answer through `onMessage` is trusted.
  target.postMessage(job.request, "*");
}

function onMessage(event: MessageEvent) {
  if (!frame || event.source !== frame.contentWindow) return;
  const message = readFrameMessage(event.data);
  if (!message) return;
  if (message.type === "whirl-mermaid-ready") markReady?.();
  else if (active?.request.id === message.id) finish(active, message.svg);
}

/** Removes the frame; the next request builds a fresh one. */
function dropFrame() {
  window.removeEventListener("message", onMessage);
  frame?.remove();
  frame = null;
  ready = null;
  markReady = null;
}

/** The frame didn't load: drop it and answer everything null. */
function teardown() {
  dropFrame();
  const jobs = [...waiting, ...(active ? [active] : [])];
  waiting.length = 0;
  active = null;
  for (const job of jobs) finish(job, null);
}

function frameWindow(): Promise<Window> {
  if (ready) return ready;
  ready = new Promise<Window>((resolve, reject) => {
    const element = document.createElement("iframe");
    element.setAttribute("sandbox", MERMAID_FRAME_SANDBOX);
    element.setAttribute("aria-hidden", "true");
    element.setAttribute("tabindex", "-1");
    element.setAttribute("referrerpolicy", "no-referrer");
    element.title = "Diagram renderer";
    element.style.cssText = HIDDEN_FRAME_STYLE;
    element.src = MERMAID_FRAME_PATH;
    const timer = window.setTimeout(() => {
      teardown();
      reject(new Error("diagram frame did not load"));
    }, READY_TIMEOUT_MS);
    markReady = () => {
      window.clearTimeout(timer);
      markReady = null;
      if (element.contentWindow) resolve(element.contentWindow);
    };
    frame = element;
    window.addEventListener("message", onMessage);
    document.body.appendChild(element);
  });
  return ready;
}

/** Mermaid's SVG for `code`, drawn in the frame, or null. Not sanitized:
 *  the caller still runs `sanitizeMermaidSvg`. */
export function renderMermaidInFrame(code: string, dark: boolean): Promise<string | null> {
  return new Promise((resolve) => {
    const request: MermaidRenderRequest = { type: "whirl-mermaid-render", id: nextRequestId++, code, dark };
    const job: Job = { request, resolve, totalTimer: 0 };
    job.totalTimer = window.setTimeout(() => {
      // Sent and still unanswered: the frame may be hung, so it goes too,
      // as on the 15 s render limit.
      if (active === job && job.renderTimer !== undefined) dropFrame();
      finish(job, null);
    }, TOTAL_TIMEOUT_MS);
    waiting.push(job);
    void sendNext();
  });
}
