/* Runs INSIDE /mermaid-frame (see lib/mermaid-frame.ts), after the prebuilt
   Mermaid bundle has set `globalThis.mermaid`. Bundled with that file into
   public/mermaid-runtime.js by scripts/build-mermaid-runtime.mjs. */

import {
  createFrameRenderer,
  MERMAID_FRAME_LOCK,
  readRenderRequest,
  type MermaidWithDiagrams,
} from "../lib/mermaid-frame";
import { MERMAID_SANITIZE, MERMAID_SECURE_KEYS } from "../lib/mermaid-safety";
import { describeDrawing, flowchartSteps, type Flowchart } from "../lib/mermaid-text";

// Before any diagram arrives. Browsers only honor it in the <head>.
const lock = document.createElement("meta");
lock.httpEquiv = "Content-Security-Policy";
lock.content = MERMAID_FRAME_LOCK;
document.head.append(lock);

const host = window.parent;
const mermaid = (globalThis as unknown as { mermaid?: MermaidWithDiagrams }).mermaid;

const plain = (html: string) =>
  new DOMParser().parseFromString(html, "text/html").body.textContent ?? "";

/** A flowchart's steps. Any other diagram has none, and one that can't be
 *  read this way is still shown. */
async function stepsOf({ mermaidAPI }: MermaidWithDiagrams, code: string): Promise<string[]> {
  try {
    const { type, db } = await mermaidAPI.getDiagramFromText(code);
    return type.startsWith("flowchart") ? flowchartSteps(db as Flowchart, plain) : [];
  } catch {
    return [];
  }
}

if (mermaid && host !== window) {
  const render = createFrameRenderer(mermaid, {
    sanitize: MERMAID_SANITIZE,
    secure: MERMAID_SECURE_KEYS,
    cleanup: (id) => document.getElementById(`d${id}`)?.remove(),
  });
  window.addEventListener("message", (event: MessageEvent) => {
    if (event.source !== host) return;
    const request = readRenderRequest(event.data);
    if (!request) return;
    void render(request).then(async (drawn) => {
      const svg = drawn && describeDrawing(drawn, await stepsOf(mermaid, request.code));
      host.postMessage({ type: "whirl-mermaid-result", id: request.id, svg }, "*");
    });
  });
  host.postMessage({ type: "whirl-mermaid-ready" }, "*");
}
