/* The page half of the Mermaid frame (lib/mermaid-frame.ts): one hidden
   frame per page, requests numbered and answered by message. Anything that
   goes wrong (the frame doesn't load, a render takes too long) answers null,
   and the diagram shows as source. */

import {
  MERMAID_FRAME_PATH,
  MERMAID_FRAME_SANDBOX,
  readFrameMessage,
  type MermaidRenderRequest,
} from "./mermaid-frame";

const READY_TIMEOUT_MS = 20_000;
const RENDER_TIMEOUT_MS = 15_000;

/* Laid out (Mermaid measures text and the gantt chart reads its width) but
   invisible, untouchable and out of the tab order. */
const HIDDEN_FRAME_STYLE =
  "position:fixed;left:0;top:0;width:1024px;height:768px;border:0;opacity:0;pointer-events:none;z-index:-1;";

let frame: HTMLIFrameElement | null = null;
let ready: Promise<Window> | null = null;
let markReady: (() => void) | null = null;
let nextRequestId = 0;
const pending = new Map<number, (svg: string | null) => void>();

function onMessage(event: MessageEvent) {
  if (!frame || event.source !== frame.contentWindow) return;
  const message = readFrameMessage(event.data);
  if (!message) return;
  if (message.type === "whirl-mermaid-ready") markReady?.();
  else pending.get(message.id)?.(message.svg);
}

function teardown() {
  window.removeEventListener("message", onMessage);
  frame?.remove();
  frame = null;
  ready = null;
  markReady = null;
  for (const answer of [...pending.values()]) answer(null);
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
export async function renderMermaidInFrame(code: string, dark: boolean): Promise<string | null> {
  let target: Window;
  try {
    target = await frameWindow();
  } catch {
    return null;
  }
  const id = nextRequestId++;
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => answer(null), RENDER_TIMEOUT_MS);
    function answer(svg: string | null) {
      window.clearTimeout(timer);
      pending.delete(id);
      resolve(svg);
    }
    pending.set(id, answer);
    const request: MermaidRenderRequest = { type: "whirl-mermaid-render", id, code, dark };
    // The frame is an opaque origin, so there is no origin to name; it holds
    // nothing, and only its answer through `onMessage` is trusted.
    target.postMessage(request, "*");
  });
}
