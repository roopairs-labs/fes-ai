/* Runs INSIDE /mermaid-frame (see lib/mermaid-frame.ts), after the prebuilt
   Mermaid bundle has set `globalThis.mermaid`. Bundled with that file into
   public/mermaid-runtime.js by scripts/build-mermaid-runtime.mjs. */

import {
  createFrameRenderer,
  MERMAID_FRAME_LOCK,
  readRenderRequest,
  type MermaidLike,
} from "../lib/mermaid-frame";
import { MERMAID_SANITIZE, MERMAID_SECURE_KEYS } from "../lib/mermaid-safety";

// Before any diagram arrives. Browsers only honor it in the <head>.
const lock = document.createElement("meta");
lock.httpEquiv = "Content-Security-Policy";
lock.content = MERMAID_FRAME_LOCK;
document.head.append(lock);

const host = window.parent;
const mermaid = (globalThis as unknown as { mermaid?: MermaidLike }).mermaid;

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
    void render(request).then((svg) => {
      host.postMessage({ type: "whirl-mermaid-result", id: request.id, svg }, "*");
    });
  });
  host.postMessage({ type: "whirl-mermaid-ready" }, "*");
}
