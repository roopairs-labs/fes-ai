/* The document Mermaid draws in, and the messages in and out of it.

   The source check (lib/mermaid-safety.ts) has to mirror what Mermaid does to
   the text before it lexes it, and every miss so far was a transform the
   mirror lacked. So Mermaid no longer runs in the app page at all. It runs in
   /mermaid-frame: embedded with `sandbox="allow-scripts"` and NO
   `allow-same-origin` (an opaque origin with no cookies, storage or access to
   the page), and served with a CSP that only allows its own script and data:
   images. Whatever Mermaid tries to load while it draws (an image shape's
   `new Image()`, an `<image href>`, a CSS `url()`) is refused by the browser
   instead of reaching the network.

   The code goes in by postMessage, the SVG comes back the same way, and the
   page still runs `sanitizeMermaidSvg` on it before showing it. The source
   check stays the first layer: a diagram it refuses never reaches the frame.

   Nothing here imports from the app: the frame half is bundled into
   public/mermaid-runtime.js by scripts/build-mermaid-runtime.mjs. */

export const MERMAID_FRAME_PATH = "/mermaid-frame";
export const MERMAID_RUNTIME_PATH = "/mermaid-runtime.js";
export const MERMAID_FRAME_SANDBOX = "allow-scripts";

/** Longest diagram source sent to the frame, and longest SVG accepted back. */
export const MAX_MERMAID_SOURCE = 50_000;
export const MAX_MERMAID_SVG = 4_000_000;

/** The frame's CSP. The runtime is allowed by `nonce`, one per response, not
 *  by origin: WebKit resolves `'self'` against the sandbox's opaque origin
 *  and would refuse it, and naming the app's origin only works on the hosts
 *  the server knows. */
export const mermaidFrameCsp = (nonce: string) => [
  "default-src 'none'",
  // Only the bundled runtime, which then adds MERMAID_FRAME_LOCK; and no eval.
  `script-src 'nonce-${nonce}'`,
  // Mermaid writes a <style> into every SVG and measures labels in styled
  // elements.
  "style-src 'unsafe-inline'",
  // C4's person picture is a data: URI. Nothing else may load.
  "img-src data:",
  "font-src data:",
  "connect-src 'none'",
  "media-src 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "manifest-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  // Only the app embeds it, and opened on its own it is still sandboxed.
  "frame-ancestors 'self'",
  "sandbox allow-scripts",
].join("; ");

/** The policy the runtime adds once it is running: it is the only script the
 *  frame needs, so none can load after it, with the nonce or without. */
export const MERMAID_FRAME_LOCK = "script-src 'none'";

export const mermaidFrameShell = (nonce: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="robots" content="noindex">
<style>
  html, body { margin: 0; padding: 0; background: transparent; }
  body { font-family: ui-sans-serif, system-ui, sans-serif; width: 1024px; }
</style>
</head>
<body>
<script nonce="${nonce}" src="${MERMAID_RUNTIME_PATH}"></script>
</body>
</html>`;

export type MermaidRenderRequest = {
  type: "whirl-mermaid-render";
  id: number;
  code: string;
  dark: boolean;
};

export type MermaidFrameMessage =
  | { type: "whirl-mermaid-ready" }
  | { type: "whirl-mermaid-result"; id: number; svg: string | null };

function record(data: unknown): Record<string, unknown> | null {
  return typeof data === "object" && data !== null && !Array.isArray(data)
    ? (data as Record<string, unknown>)
    : null;
}

function isRequestId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** A render request as the frame accepts it, or null. */
export function readRenderRequest(data: unknown): MermaidRenderRequest | null {
  const message = record(data);
  if (message?.type !== "whirl-mermaid-render") return null;
  const { id, code, dark } = message;
  if (!isRequestId(id) || typeof code !== "string" || typeof dark !== "boolean") return null;
  if (!code.trim() || code.length > MAX_MERMAID_SOURCE) return null;
  return { type: "whirl-mermaid-render", id, code, dark };
}

/** A message from the frame as the page accepts it, or null. */
export function readFrameMessage(data: unknown): MermaidFrameMessage | null {
  const message = record(data);
  if (message?.type === "whirl-mermaid-ready") return { type: "whirl-mermaid-ready" };
  if (message?.type !== "whirl-mermaid-result" || !isRequestId(message.id)) return null;
  const { svg } = message;
  if (svg === null) return { type: "whirl-mermaid-result", id: message.id, svg: null };
  if (typeof svg !== "string" || svg.length > MAX_MERMAID_SVG) return null;
  if (!/^\s*<svg[\s>]/i.test(svg)) return null;
  return { type: "whirl-mermaid-result", id: message.id, svg };
}

/** The id Mermaid gives the SVG; the page numbers requests, so two diagrams
 *  never share one, even if the frame is replaced. */
export function mermaidSvgId(requestId: number): string {
  return `whirl-v2-mermaid-${requestId}`;
}

/** The part of Mermaid's API the frame uses. */
export type MermaidLike = {
  initialize(config: Record<string, unknown>): void;
  parse(code: string, options: { suppressErrors: true }): Promise<unknown>;
  render(id: string, code: string): Promise<{ svg: string }>;
};

/** The parsed diagram, which only mermaid-runtime/frame.ts reads. */
export type MermaidWithDiagrams = MermaidLike & {
  mermaidAPI: { getDiagramFromText(code: string): Promise<{ type: string; db: unknown }> };
};

/** Draws one request at a time (Mermaid keeps global state while it renders)
 *  and answers null for anything that doesn't parse or throws. `describe`
 *  parses the code again, so it takes its turn too. */
export function createFrameRenderer(
  mermaid: MermaidLike,
  config: {
    sanitize: Record<string, unknown>;
    secure: readonly string[];
    cleanup?: (id: string) => void;
    describe?: (svg: string, code: string) => Promise<string>;
  },
): (request: MermaidRenderRequest) => Promise<string | null> {
  let queue: Promise<unknown> = Promise.resolve();
  return (request) => {
    const run = queue.then(async () => {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        dompurifyConfig: config.sanitize,
        secure: [...config.secure],
        theme: request.dark ? "dark" : "neutral",
        fontFamily: "ui-sans-serif, system-ui, sans-serif",
      });
      const valid = await mermaid.parse(request.code, { suppressErrors: true }).catch(() => false);
      if (!valid) return null;
      const id = mermaidSvgId(request.id);
      try {
        const { svg } = await mermaid.render(id, request.code);
        return config.describe ? await config.describe(svg, request.code) : svg;
      } catch {
        config.cleanup?.(id);
        return null;
      }
    });
    queue = run.catch(() => null);
    return run;
  };
}
